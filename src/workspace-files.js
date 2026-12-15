// Workspace files: the definition of a workspace stored as plain text inside
// the folder it is linked to (usually a git repo), so `git pull` on another
// computer reproduces it. One agent per file, a root marker (workspace.yml),
// relative paths only — nothing machine-specific goes in. This module only
// ever asks git questions; it never runs a git command that writes.
//
//   <root>/.termivin/workspace.yml     version, id, name
//   <root>/.termivin/agents/<id>.yml   one agent; the file name is its id
//   <root>/.termivin/kb/, roles/, …    created once by scaffold(), not parsed

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const YAML = require('yaml');

const DIR = '.termivin';
const VERSION = 1;
const ID_RE = /^[a-z0-9][a-z0-9-]{1,60}$/;
const ROLES = ['manager', 'worker'];
const NAME_MAX = 28; // same limit as the rename box in the renderer
const WS_NAME_MAX = 80;
const SLUG_MAX = 40; // leaves room for the "-xxxx" suffix inside ID_RE
const GIT_TIMEOUT_MS = 4000;
const WATCH_DEBOUNCE_MS = 400;
const WATCH_POLL_MS = 3000;
const WATCH_ALIVE_MS = 50; // how often a busy watcher is checked against its folder
const WATCH_STORM_EVENTS = 2000; // more than this in one burst is not real file activity
const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

const workspaceFile = (root) => path.join(root, DIR, 'workspace.yml');
const agentsDir = (root) => path.join(root, DIR, 'agents');

// --- paths --------------------------------------------------------------

// `p` is the path flavour (path.win32 / path.posix); only tests pass it, to
// check the other platform's rules without running there.
function toRel(root, abs, p = path) {
  // On another Windows drive (or a UNC share) there is no relative form:
  // relative() then hands back the absolute target, which is kept as is.
  const rel = p.relative(p.resolve(root), p.resolve(abs));
  return rel ? rel.split(p.sep).join('/') : '.';
}

function toAbs(root, rel, p = path) {
  // resolve() already returns an absolute `rel` on its own, normalised.
  return p.resolve(root, String(rel || '.'));
}

function isDir(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

// --- validation ---------------------------------------------------------

// YAML scalars arrive typed (`name: 123` is a number) and these files are
// meant to be edited by hand, so any scalar is accepted as text.
function text(value, field) {
  if (value === undefined || value === null) return '';
  if (['string', 'number', 'boolean', 'bigint'].includes(typeof value)) return String(value).trim();
  throw new Error(`${field} must be text`);
}

// Cut on a character boundary: slicing through an emoji would leave half a
// surrogate pair, which YAML can only write as an escape.
function clamp(value, max) {
  let out = '';
  for (const ch of value.replace(/\s+/g, ' ')) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out.trim();
}

function cleanFolder(value) {
  // The format is POSIX-style, so a backslash can only be a Windows habit.
  let folder = text(value, 'folder').replace(/\\/g, '/');
  if (!folder) return '.';
  const absolute = folder.startsWith('/') || /^[a-zA-Z]:/.test(folder);
  if (!absolute) folder = path.posix.normalize(folder);
  if (folder.length > 1 && !/^[a-zA-Z]:\/$/.test(folder)) folder = folder.replace(/\/+$/, '');
  return folder || '.';
}

// The one place that decides what an agent file may hold — used for reading
// and for writing, so a file this app wrote always reads back the same.
function cleanAgent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('expected a mapping of fields');
  const id = text(raw.id, 'id');
  if (!ID_RE.test(id)) throw new Error('id must be 2-61 characters of a-z, 0-9 and "-", not starting with "-"');
  const role = text(raw.role, 'role');
  if (!ROLES.includes(role)) throw new Error('role must be "manager" or "worker"');
  return {
    id,
    name: clamp(text(raw.name, 'name'), NAME_MAX) || id,
    role,
    type: text(raw.type, 'type') || 'claude',
    folder: cleanFolder(raw.folder),
    remote: stripCredentials(text(raw.remote, 'remote')),
    mode: text(raw.mode, 'mode'),
  };
}

function cleanWorkspace(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('expected a mapping of fields');
  // A newer layout must not be read (and later rewritten) as if it were ours.
  if (raw.version !== undefined && raw.version !== null && raw.version !== VERSION) {
    throw new Error(`unsupported version ${JSON.stringify(raw.version)} (this app reads version ${VERSION})`);
  }
  const id = text(raw.id, 'id');
  if (!id) throw new Error('id is missing');
  return { id, name: clamp(text(raw.name, 'name'), WS_NAME_MAX) || id };
}

// --- reading ------------------------------------------------------------

function parseFile(file) {
  const content = fs.readFileSync(file, 'utf8');
  if (/^(<{7}|={7}|>{7})(\s|$)/m.test(content)) throw new Error('unresolved git merge conflict');
  try {
    return YAML.parse(content, { logLevel: 'error' });
  } catch (err) {
    throw new Error('invalid YAML: ' + String(err.message).split('\n')[0].replace(/:$/, ''));
  }
}

// One bad file never fails the whole read: it is left out and described in
// `errors`. `skipped` names the agents left out, so a caller can tell "this
// agent's file is unreadable right now" (a merge conflict, a half-written
// checkout) from "this agent was deleted" — only the second may remove it.
function read(root) {
  const errors = [];
  let workspace = null;
  try {
    workspace = cleanWorkspace(parseFile(workspaceFile(root)));
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    errors.push('workspace.yml: ' + err.message);
  }

  const agents = [];
  const skipped = [];
  let names = [];
  try {
    names = fs.readdirSync(agentsDir(root));
  } catch {}
  for (const file of names.sort()) {
    if (!file.endsWith('.yml')) continue;
    try {
      const agent = cleanAgent(parseFile(path.join(agentsDir(root), file)));
      // The file name is the identity git merges by; an id that disagrees
      // with it would make two computers see two different agents.
      if (agent.id + '.yml' !== file) throw new Error(`id "${agent.id}" does not match the file name`);
      const abs = toAbs(root, agent.folder);
      agents.push({ ...agent, abs, exists: isDir(abs) });
    } catch (err) {
      errors.push(`agents/${file}: ${err.message}`);
      skipped.push(file.slice(0, -4));
    }
  }
  agents.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { workspace, agents, errors, skipped };
}

// --- writing ------------------------------------------------------------

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Write-to-temp + fsync + rename (see writeJsonAtomic in main.js), but only
// when the bytes differ: rewriting an identical file would wake the watcher
// for nothing and show up as noise in `git status`.
function writeText(file, content) {
  const next = Buffer.from(content, 'utf8');
  try {
    if (fs.readFileSync(file).equals(next)) return false;
  } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  try {
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, next);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, file);
        return true;
      } catch (err) {
        // Windows: an antivirus or indexer briefly holding the target.
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
        if (attempt >= 4) {
          fs.copyFileSync(tmp, file);
          return true;
        }
        sleepSync(25 * (attempt + 1));
      }
    }
  } finally {
    // Gone already after a rename; left behind it would sit in the repo.
    try { fs.unlinkSync(tmp); } catch {}
  }
}

// lineWidth 0: never fold a long value over two lines — one field, one line
// keeps git diffs and merges per field.
const dump = (fields) => YAML.stringify(fields, { lineWidth: 0 });

function writeWorkspace(root, workspace) {
  const { id, name } = cleanWorkspace({ id: workspace && workspace.id, name: workspace && workspace.name });
  return writeText(workspaceFile(root), dump({ version: VERSION, id, name }));
}

function writeAgent(root, agent) {
  const a = cleanAgent(agent);
  // Key order is fixed and empty optional fields are left out, so the same
  // agent always serialises to the same bytes on every computer.
  const fields = { id: a.id, name: a.name, role: a.role, type: a.type, folder: a.folder };
  if (a.remote) fields.remote = a.remote;
  if (a.mode) fields.mode = a.mode;
  return writeText(path.join(agentsDir(root), a.id + '.yml'), dump(fields));
}

function removeAgent(root, id) {
  // The pattern also keeps an id like "../x" from reaching outside agents/.
  if (!ID_RE.test(String(id))) return false;
  try {
    fs.unlinkSync(path.join(agentsDir(root), id + '.yml'));
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

function scaffoldPath(key) {
  const raw = String(key).replace(/\\/g, '/');
  const rel = path.posix.normalize(raw);
  const bad = !raw || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)
    || rel === '.' || rel === '..' || rel.startsWith('../') || rel.endsWith('/');
  if (bad) throw new Error(`scaffold: "${key}" must be a relative file path inside ${DIR}/`);
  return rel;
}

// First-time setup of a linked folder. Only ever adds: whatever is already
// there may have been edited by the team and is left alone.
function scaffold(root, { id, name, files } = {}) {
  // Check everything before touching the disk: a rejected call must not
  // leave a half-made folder behind.
  const entries = Object.entries(files || {}).map(([key, content]) => {
    if (typeof content !== 'string') throw new Error(`scaffold: content of "${key}" must be a string`);
    return [scaffoldPath(key), content];
  });
  const workspace = fs.existsSync(workspaceFile(root)) ? null : cleanWorkspace({ id, name });

  const dir = path.join(root, DIR);
  for (const sub of ['', 'agents', 'kb']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  const created = [];
  if (workspace && writeWorkspace(root, workspace)) created.push('workspace.yml');
  for (const [rel, content] of entries) {
    const file = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      // 'wx' refuses an existing file in the same step, with no gap between
      // checking and writing. LF only, like everything else in here.
      fs.writeFileSync(file, content.replace(/\r\n/g, '\n'), { flag: 'wx' });
      created.push(rel);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  return created;
}

// --- git (read-only) ----------------------------------------------------

// execFile, never a shell: the folder comes from a file anyone can commit.
function git(folder, args) {
  return new Promise((resolve) => {
    try {
      execFile('git', ['-C', String(folder), ...args],
        { timeout: GIT_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' },
        (err, stdout) => resolve(err ? null : String(stdout).split('\n')[0].trim() || null));
    } catch {
      resolve(null);
    }
  });
}

async function gitRoot(folder) {
  const out = await git(folder, ['rev-parse', '--show-toplevel']);
  if (!out) return null;
  const dir = path.resolve(out);
  // A Cygwin/MSYS git answers "/c/…", which is not a path Node can use.
  return isDir(dir) ? dir : null;
}

// https://user:token@host/… → https://host/…, so a token saved in a clone URL
// never reaches the repo. ssh's "git@host:…" is not a secret and stays.
function stripCredentials(url) {
  return String(url || '').trim().replace(/^(https?:\/\/)[^/?#]*@/i, '$1');
}

async function gitRemote(folder) {
  const out = await git(folder, ['config', '--get', 'remote.origin.url']);
  return (out && stripCredentials(out)) || null;
}

// The identity of "the place an agent works in": two agents with the same key
// share a repo (or a plain folder), however their paths are spelled.
async function folderKey(folder) {
  let dir = (await gitRoot(folder)) || String(folder);
  try {
    dir = fs.realpathSync.native(dir);
  } catch {
    dir = path.resolve(dir); // not there (yet): the spelling is all we have
  }
  let key = dir.split(path.sep).join('/');
  // A drive or file-system root keeps its slash — "" would read as "no key".
  if (key.length > 1 && !/^[a-zA-Z]:\/$/.test(key)) key = key.replace(/\/+$/, '');
  return CASE_INSENSITIVE ? key.toLowerCase() : key;
}

// --- ids ----------------------------------------------------------------

function slug(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // the combining marks NFD split off: "Thợ" → "Tho"
    .replace(/[đĐ]/g, 'd') // has no decomposition, unlike the other Vietnamese letters
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
}

// The random tail keeps two people who both add an agent called "API" on the
// same day from creating the same file name.
const newId = (name, fallback) => `${slug(name) || fallback}-${crypto.randomInt(36 ** 4).toString(36).padStart(4, '0')}`;
const newWorkspaceId = (name) => newId(name, 'ws');
const newAgentId = (name) => newId(name, 'agent');

// --- watching -----------------------------------------------------------

// Cheap fingerprint of what read() would parse, for the polling fallback.
function signature(dir) {
  const out = [];
  const add = (rel) => {
    try {
      const st = fs.statSync(path.join(dir, rel));
      if (st.isFile()) out.push(`${rel}:${st.mtimeMs}:${st.size}`);
    } catch {}
  };
  add('workspace.yml');
  let names = [];
  try {
    names = fs.readdirSync(path.join(dir, 'agents'));
  } catch {}
  for (const name of names) if (name.endsWith('.yml')) add('agents/' + name);
  return out.sort().join('\n');
}

// Which directory is at this path right now ('' when none). An inode alone is
// not enough: some file systems hand a deleted folder's number straight to
// its replacement.
function dirId(dir) {
  try {
    const st = fs.statSync(dir, { bigint: true });
    return st.isDirectory() ? `${st.dev}:${st.ino}:${st.birthtimeNs}` : '';
  } catch {
    return '';
  }
}

// Calls onChange() once per burst of changes under <root>/.termivin. `opts`
// ({ debounceMs, pollMs, usePolling }) exists for tests and odd file systems.
//
// The OS watcher does the work while it can, and a timer every pollMs keeps
// an eye on it. The moment fs.watch cannot be trusted is when the watched
// folder itself is deleted (git switching to a branch without it): Windows
// reports no error and instead fires rename events for the dead folder in a
// tight loop, for ever; other platforms may just go quiet. So the watcher is
// dropped as soon as the folder it is bound to is gone or replaced, and until
// a new one can start the timer compares signatures instead.
function watch(root, onChange, opts = {}) {
  const dir = path.join(root, DIR);
  const debounceMs = opts.debounceMs || WATCH_DEBOUNCE_MS;
  const pollMs = opts.pollMs || WATCH_POLL_MS;
  let closed = false;
  let native = null; // the OS watcher, while it works
  let nativeId = ''; // the directory it is bound to
  let burst = 0; // events since the last onChange
  let checkedAt = 0;
  let timer = null;
  let deadline = 0;
  let sig = signature(dir);

  const bump = () => {
    if (closed) return;
    const now = Date.now();
    // Quiet for debounceMs, but never held back longer than five of them: a
    // tool that keeps writing must not postpone the callback for ever.
    if (!timer) deadline = now + debounceMs * 5;
    clearTimeout(timer);
    timer = setTimeout(flush, Math.max(0, Math.min(debounceMs, deadline - now)));
  };

  const stopNative = () => {
    if (!native) return;
    try { native.close(); } catch {}
    native = null;
  };

  // Is the watcher still bound to the directory that is at this path now?
  const bound = () => dirId(dir) === nativeId;

  // Only ever called at the start and from the timer — never straight from an
  // event — so a watcher that breaks again at once cannot spin.
  const startNative = () => {
    if (closed || opts.usePolling) return false;
    const id = dirId(dir);
    if (!id) return false;
    try {
      const w = fs.watch(dir, { recursive: true }, (event, filename) => {
        if (native !== w) return;
        // Our own atomic writes pass through a .tmp file; only the rename
        // that follows is a change.
        if (filename && String(filename).endsWith('.tmp')) return;
        bump();
        const now = Date.now();
        if (++burst <= WATCH_STORM_EVENTS && now - checkedAt < WATCH_ALIVE_MS) return;
        checkedAt = now;
        // Bound to a dead folder, or running wild for a reason we cannot
        // see: drop it, the timer takes over and starts a new one.
        if (burst > WATCH_STORM_EVENTS || !bound()) stopNative();
      });
      w.on('error', () => {
        if (native !== w) return;
        stopNative();
        bump(); // whatever broke the watcher was a change too
      });
      native = w;
      nativeId = id;
      burst = 0;
      return true;
    } catch {
      return false; // no recursive watching on this platform, or out of watchers
    }
  };

  const tick = () => {
    if (native) {
      if (bound()) return; // one stat: the OS watcher is doing the work
      stopNative();
      bump();
    }
    const next = signature(dir);
    if (next !== sig) {
      sig = next;
      bump();
    }
    // Nothing may slip through between that comparison and the new watcher.
    if (startNative() && signature(dir) !== sig) bump();
  };

  function flush() {
    timer = null;
    burst = 0;
    if (closed) return;
    if (native && !bound()) stopNative();
    sig = signature(dir);
    try {
      onChange();
    } catch (err) {
      console.error('workspace-files: onChange failed:', err);
    }
  }

  startNative();
  const pollTimer = setInterval(tick, pollMs);

  return {
    close() {
      closed = true;
      clearTimeout(timer);
      clearInterval(pollTimer);
      timer = null;
      stopNative();
    },
  };
}

module.exports = {
  DIR,
  read,
  writeWorkspace,
  writeAgent,
  removeAgent,
  scaffold,
  toRel,
  toAbs,
  gitRoot,
  gitRemote,
  stripCredentials,
  folderKey,
  newWorkspaceId,
  newAgentId,
  watch,
};
