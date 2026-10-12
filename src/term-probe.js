// What a terminal is doing underneath its screen — used to put minimized,
// finished terminals to sleep and to wake them into the right conversation.
//
//   busy     a command is running in the terminal's shell (a dev server, a
//            build, ssh, a REPL…): Windows — the shell has a child process;
//            macOS/Linux — the terminal's foreground process group is not the
//            shell, or the shell has a child. null when it could not be told,
//            which callers must treat as busy.
//   session  the Claude Code session the terminal runs. Claude Code keeps a
//            registry of its live processes in ~/.claude/sessions/<pid>.json
//            ({ pid, sessionId, cwd, status }); finding that pid in the
//            terminal's process tree names the exact session to resume.
//            `--continue` would take the newest session in the folder — another
//            terminal's, when several share it. Undocumented and best effort:
//            anything unexpected gives null and callers fall back to
//            `--continue`.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Console hosts belong to the console, not to a command the user started.
const WIN_HELPERS = /^(conhost|openconsole)\.exe$/i;
// powerlevel10k keeps gitstatusd running under zsh for the prompt.
const UNIX_HELPERS = /^gitstatusd/;
const RETRY_FIRST_MS = 30 * 1000;
const RETRY_MAX_MS = 15 * 60 * 1000;

function sessionsDir() {
  return path.join(os.homedir(), '.claude', 'sessions');
}

function readSessionFile(dir, pid) {
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(dir, `${pid}.json`), 'utf8'));
    if (!rec || Number(rec.pid) !== Number(pid)) return null;
    // It ends up on a command line: only a well-formed UUID gets through.
    if (typeof rec.sessionId !== 'string' || !SESSION_ID.test(rec.sessionId)) return null;
    return { pid: Number(pid), id: rec.sessionId, status: typeof rec.status === 'string' ? rec.status : null };
  } catch {
    return null;
  }
}

function childrenIndex(table) {
  const idx = new Map();
  for (const [pid, p] of table) {
    if (!idx.has(p.ppid)) idx.set(p.ppid, []);
    idx.get(p.ppid).push(pid);
  }
  return idx;
}

// Breadth-first, root first: the claude process sits a level or two below the shell.
function subtree(idx, root) {
  const out = [];
  const seen = new Set();
  const queue = [root];
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    out.push(pid);
    for (const c of idx.get(pid) || []) queue.push(c);
  }
  return out;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// macOS/Linux: pid -> foreground process group of its controlling terminal.
function unixForeground(pids) {
  return new Promise((resolve) => {
    if (!pids.length) return resolve(new Map());
    execFile('ps', ['-o', 'pid=,tpgid=', '-p', pids.join(',')], { encoding: 'utf8', timeout: 5000 }, (err, stdout) => {
      const map = new Map();
      for (const line of String(stdout || '').split('\n')) {
        const m = line.trim().match(/^(\d+)\s+(-?\d+)/);
        if (m) map.set(+m[1], +m[2]);
      }
      resolve(map);
    });
  });
}

class TermProbe {
  // getTable: async () => Map(pid -> { ppid, name }) — see proc-stats.js.
  constructor({ getTable, platform = process.platform, dir = sessionsDir(), alive = isAlive, foreground = unixForeground, now = Date.now } = {}) {
    this.getTable = getTable;
    this.platform = platform;
    this.dir = dir;
    this.alive = alive;
    this.foreground = foreground;
    this.now = now;
    this.known = new Map(); // termId -> { root, pid } — the claude process found last time
    this.misses = new Map(); // termId -> { root, next, delay } — back off when there is none
  }

  // entries: [{ termId, pid (the terminal's shell), shell: bool, claude: bool }]
  // → { termId: { busy?: bool|null, session?: { id, status }|null } }
  async probe(entries) {
    const out = {};
    // Sessions first from the claude pids found before — no process table needed.
    const search = [];
    for (const e of entries) {
      out[e.termId] = {};
      if (!e.claude) continue;
      const k = this.known.get(e.termId);
      if (k && k.root === e.pid && this.alive(k.pid)) {
        const rec = readSessionFile(this.dir, k.pid);
        if (rec) {
          out[e.termId].session = { id: rec.id, status: rec.status };
          continue;
        }
      }
      this.known.delete(e.termId);
      const miss = this.misses.get(e.termId);
      if (miss && miss.root === e.pid && this.now() < miss.next) {
        out[e.termId].session = null;
        continue;
      }
      search.push(e);
    }

    const shells = entries.filter((e) => e.shell);
    if (!search.length && !shells.length) return out;

    let table = null;
    try {
      table = await this.getTable();
    } catch {}
    const idx = table && table.size ? childrenIndex(table) : null;

    for (const e of search) {
      let rec = null;
      if (idx) {
        for (const pid of subtree(idx, e.pid)) {
          rec = readSessionFile(this.dir, pid);
          if (rec) break;
        }
      }
      if (rec) {
        this.known.set(e.termId, { root: e.pid, pid: rec.pid });
        this.misses.delete(e.termId);
        out[e.termId].session = { id: rec.id, status: rec.status };
      } else {
        const prev = this.misses.get(e.termId);
        const delay = prev && prev.root === e.pid ? Math.min(prev.delay * 2, RETRY_MAX_MS) : RETRY_FIRST_MS;
        this.misses.set(e.termId, { root: e.pid, next: this.now() + delay, delay });
        out[e.termId].session = null;
      }
    }

    if (shells.length) {
      const helpers = this.platform === 'win32' ? WIN_HELPERS : UNIX_HELPERS;
      const hasChild = (e) => (idx.get(e.pid) || []).some((c) => !helpers.test((table.get(c) || {}).name || ''));
      let fg = null;
      if (this.platform !== 'win32') {
        try {
          fg = await this.foreground(shells.map((e) => e.pid));
        } catch {}
      }
      for (const e of shells) {
        if (!idx || !table.has(e.pid)) {
          out[e.termId].busy = null;
          continue;
        }
        let busy = hasChild(e);
        if (!busy && this.platform !== 'win32') {
          const pgrp = fg && fg.get(e.pid);
          if (pgrp == null) busy = null;
          else if (pgrp > 0 && pgrp !== e.pid) busy = true;
        }
        out[e.termId].busy = busy;
      }
    }
    return out;
  }

  // The terminal's process is gone (entries are also keyed by the shell's pid,
  // so a leftover one is never used for a new process).
  forget(termId) {
    this.known.delete(termId);
    this.misses.delete(termId);
  }
}

// Does Claude Code have a transcript for this session in the folder's project?
// (`--resume <id>` fails without one.)
function sessionTranscriptExists(projectDir, sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return false;
  try {
    return fs.statSync(path.join(projectDir, sessionId + '.jsonl')).isFile();
  } catch {
    return false;
  }
}

module.exports = { TermProbe, readSessionFile, sessionTranscriptExists, SESSION_ID };
