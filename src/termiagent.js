// TermiAgents, main-process half: what a workspace's manager agent may ask
// Termivin to do for it, served over the agent bus (the `termivin` CLI inside
// the manager's terminal talks to these routes).
//
//   context / workers   who am I, who is my manager, who are the workers
//   spawn / spawn-extra open a worker for a repo or folder — one per folder
//   wake                start a worker that is not running
//   approvals / approve a worker's on-screen question, answered from the manager
//   allow               the owner's word typed into a worker
//
// The agents talk to each other with Claude Code's own cross-session messages;
// nothing here carries tasks or results. What is here is what only the app can
// do: create and start terminals, and move a worker's question to the one
// session the owner is looking at.
//
// Who decides: `spawn-extra`, `approve` and `allow` are behind an `ask` rule in
// the agents' Claude Code settings (termiagent-templates.js), so Claude Code
// stops and asks the human before the command runs. That prompt is the
// approval — these routes only carry it out. It is a guard against an agent
// running away, not a security boundary: the agent and this CLI run as the
// same OS user. See docs/TERMIAGENT.md.

'use strict';

const fs = require('fs');
const path = require('path');
const templates = require('./termiagent-templates');

const FREE_SPAWNS = 3; // new workers a manager may open per conversation unasked
// A worker on the owner's phone (Remote Control) that is still at the same
// question after this long: the phone may be off, or Remote Control may not
// have connected — the manager is told after all.
const PHONE_GRACE_MS = 3 * 60 * 1000;
const START_GRACE_MS = 8000; // a just-started agent looks idle before its prompt is up
const ENTER_DELAY_MS = 150;
const QUEUE_TTL_MS = 30 * 60 * 1000;
const MAX_NAME = 28;

function createTermiAgent({
  userData, hub, ptys, invokeRenderer, wsFiles,
  // Is an agent CLI really running in this terminal? Text typed into a pane
  // whose agent has exited would run as a shell command.
  isAgentAlive = async () => true,
  // An agent sent another a cross-session message (reported by its hook).
  onNativeMessage = () => {},
  now = () => Date.now(),
  startGraceMs = START_GRACE_MS,
  phoneGraceMs = PHONE_GRACE_MS,
}) {
  const dir = path.join(userData, 'termiagent');
  let appState = null;
  let launch = null; // src/shared/agent-launch.js (ESM)
  const ready = import('./shared/agent-launch.js').then((m) => { launch = m; });

  // --- model ----------------------------------------------------------------

  function workspaces() {
    return (appState && appState.workspaces) || [];
  }

  function find(termId) {
    for (const ws of workspaces()) {
      const t = ws.terminals.find((x) => x.id === termId);
      if (t) return { ws, t };
    }
    return null;
  }

  function managerOf(ws) {
    return ws.terminals.find((t) => t.role === 'manager' && !t.external) || null;
  }

  function workersOf(ws) {
    return ws.terminals.filter((t) => t.role === 'worker' && !t.external);
  }

  // not running: 'saved' (never started this run, or asleep) or 'exited'
  function status(t) {
    const s = hub.get(t.id);
    if (!s) return 'saved';
    return s.running ? s.status : 'exited';
  }

  function isRunning(t) {
    const s = hub.get(t.id);
    return !!(s && s.running);
  }

  // The name an agent's Claude Code session answers to: the one it was started
  // with while it runs (a rename only reaches it at its next start).
  function session(ws, t) {
    return (isRunning(t) && t.agentSession) || launch.sessionName(ws.name, t.name, t.role);
  }

  // Is this agent on the owner's phone right now (Remote Control)? What it was
  // started with while it runs; what the workspace's setting gives it otherwise.
  function onPhone(ws, t) {
    if (isRunning(t) && typeof t.agentRemote === 'boolean') return t.agentRemote;
    return launch.hasRemoteControl(t.role, ws);
  }

  function describe(ws, t) {
    const s = hub.get(t.id);
    return {
      name: t.name,
      role: t.role || null,
      session: session(ws, t),
      folder: t.cwd || '',
      status: status(t),
      remote: onPhone(ws, t),
      waiting: s && s.running && s.approval ? (s.approval.question || s.approval.excerpt || 'a question on screen') : null,
    };
  }

  // Letters and digits only: "[Ocean Park] Api", "ocean park api" and the
  // "Ocean-Park-Api" of earlier versions (still in older notes) are one name.
  const bare = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  // Claude Code lists a session as "name [ref]"; an agent may pass that on.
  const withoutRef = (s) => String(s || '').trim().replace(/\s+\[[0-9a-f]{4,}\]$/i, '');

  function findWorker(ws, needle) {
    const raw = withoutRef(needle);
    const n = raw.toLowerCase();
    if (!n) return null;
    const workers = workersOf(ws);
    const exact = workers.find((t) =>
      t.id === needle || t.name.toLowerCase() === n || session(ws, t).toLowerCase() === n);
    if (exact) return exact;
    const b = bare(raw);
    if (!b) return null;
    const loose = workers.filter((t) => bare(t.name) === b || bare(session(ws, t)) === b);
    return loose.length === 1 ? loose[0] : null;
  }

  // A TermiAgent anywhere in the app by the name its session answers to —
  // session names are one address space for the whole computer.
  function findBySession(needle) {
    const n = withoutRef(needle).toLowerCase();
    if (!n) return null;
    for (const ws of workspaces()) {
      for (const t of ws.terminals) {
        if (t.role && !t.external && session(ws, t).toLowerCase() === n) return { ws, t };
      }
    }
    return null;
  }

  // --- files ----------------------------------------------------------------

  // The app's own copies of the role prompts and permission rules, for
  // workspaces that are not linked to a folder. Rewritten on every start so an
  // updated app brings updated defaults.
  function ensureDefaults() {
    const files = {
      'roles/manager.md': templates.MANAGER_ROLE,
      'roles/worker.md': templates.WORKER_ROLE,
      'claude-settings.json': templates.settingsJson(),
    };
    for (const [rel, content] of Object.entries(files)) {
      const file = path.join(dir, rel);
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        let current = null;
        try { current = fs.readFileSync(file, 'utf8'); } catch {}
        if (current !== content) fs.writeFileSync(file, content, 'utf8');
      } catch (err) {
        console.error('[termiagent] could not write', file, err.message);
      }
    }
  }

  function linkedDir(ws) {
    if (!ws || !ws.root) return null;
    const d = path.join(ws.root, wsFiles.DIR);
    try {
      return fs.statSync(d).isDirectory() ? d : null;
    } catch {
      return null;
    }
  }

  function firstExisting(...files) {
    return files.find((f) => f && fs.existsSync(f)) || files[files.length - 1];
  }

  // The knowledge base: in the linked folder (and so in its repo), else in the
  // app's data — a workspace always has one.
  function kbDir(ws) {
    const linked = linkedDir(ws);
    const kb = linked ? path.join(linked, 'kb') : path.join(dir, 'kb', String(ws.id));
    if (!fs.existsSync(path.join(kb, 'INDEX.md'))) {
      try {
        fs.mkdirSync(kb, { recursive: true });
        for (const [rel, content] of Object.entries(templates.workspaceFiles())) {
          if (!rel.startsWith('kb/')) continue;
          const file = path.join(kb, rel.slice(3));
          if (!fs.existsSync(file)) fs.writeFileSync(file, content, 'utf8');
        }
      } catch (err) {
        console.error('[termiagent] could not prepare the knowledge base:', err.message);
      }
    }
    return kb;
  }

  // The knowledge base a workspace built up in the app's data before it was
  // linked to a folder, as { 'kb/<path>': text } — it moves into the folder
  // with the link (only where the folder has no such file yet).
  function appKbFiles(wsId) {
    const out = {};
    const top = path.join(dir, 'kb', String(wsId || ''));
    const walk = (d, rel) => {
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const file = path.join(d, e.name);
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) walk(file, r);
        else if (e.isFile() && /\.(md|txt|ya?ml|json)$/i.test(e.name)) {
          try {
            if (fs.statSync(file).size <= 1024 * 1024) out['kb/' + r] = fs.readFileSync(file, 'utf8');
          } catch {}
        }
      }
    };
    if (wsId) walk(top, '');
    return out;
  }

  // What the renderer needs to start a terminal in a role (see withRoleFlags).
  // `root` comes from the renderer: its model is ahead of the last saved state
  // (a workspace created or linked a moment ago).
  function launchInfo({ spaceId, role, root }) {
    const known = workspaces().find((w) => w.id === spaceId) || null;
    const ws = spaceId ? { id: spaceId, root: root !== undefined ? root : known && known.root } : null;
    const linked = linkedDir(ws);
    const kb = ws ? kbDir(ws) : null;
    return {
      roleFile: firstExisting(linked && path.join(linked, 'roles', role + '.md'), path.join(dir, 'roles', role + '.md')),
      settingsFile: firstExisting(linked && path.join(linked, 'claude-settings.json'), path.join(dir, 'claude-settings.json')),
      kbDir: kb,
      addDirs: kb ? [kb] : [],
    };
  }

  // --- typing into a terminal -------------------------------------------------

  const queues = new Map(); // termId -> [{ text, at }]
  const flushing = new Set();

  function settled(termId) {
    const s = hub.get(termId);
    return !!(s && s.running && s.status === 'idle' && !s.approval && now() - s.startedAt >= startGraceMs);
  }

  function typeLine(termId, text) {
    const p = ptys.get(termId);
    if (!p) return false;
    p.write(text);
    setTimeout(() => {
      if (ptys.get(termId) === p) p.write('\r');
    }, ENTER_DELAY_MS);
    return true;
  }

  // One line for an agent, delivered when its terminal is idle at its prompt —
  // typing earlier would land in its work, or answer a question on its screen.
  function say(termId, text) {
    const line = String(text).replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!line) return 'empty';
    const q = queues.get(termId) || [];
    q.push({ text: line, at: now() });
    queues.set(termId, q);
    flush(termId);
    return settled(termId) ? 'delivered' : 'queued';
  }

  async function flush(termId) {
    if (flushing.has(termId)) return;
    const q = queues.get(termId);
    if (!q || !q.length) return;
    while (q.length && now() - q[0].at > QUEUE_TTL_MS) q.shift();
    if (!q.length) return void queues.delete(termId);
    if (!settled(termId)) {
      // Idle but just started: come back when the grace period is over.
      const s = hub.get(termId);
      const young = s && s.running ? startGraceMs - (now() - s.startedAt) : 0;
      if (young > 0) setTimeout(() => flush(termId), young + 50).unref?.();
      return;
    }
    flushing.add(termId);
    try {
      if (!(await isAgentAlive(termId))) return; // a bare shell: keep it queued
      if (!settled(termId)) return;
      const next = q.shift();
      if (!q.length) queues.delete(termId);
      typeLine(termId, next.text);
    } catch {
      // probe failed: try again on the next status change
    } finally {
      flushing.delete(termId);
    }
  }

  const onStatus = (termId) => { flush(termId); };
  hub.on('status', onStatus);

  // Claude Code asks "do you trust this folder?" before a session exists, so
  // before Remote Control can show anything on a phone.
  function beforeRemoteControl(approval) {
    const text = [approval.question, approval.excerpt, ...(approval.options || []).map((o) => o.label)].join(' ');
    return /\btrust\b/i.test(text);
  }

  // A worker stopped at a question: tell its manager once. Plain words only —
  // if the manager's agent has exited, this line reaches a shell.
  // A worker that runs with Remote Control is different: Claude Code shows the
  // owner that question on the phone, in the worker's own session, and the
  // manager would only ask the owner the same thing a second time. So the
  // manager hears of it only when the question is still there after a while.
  // `termivin workers` and `termivin approvals` list it all along.
  const noticed = new Set();
  const pendingLate = new Map(); // approval id -> timer
  const notice = (approval) => {
    noticed.add(approval.id);
    if (noticed.size > 500) noticed.delete(noticed.values().next().value);
  };
  const onApproval = (termId, approval) => {
    const f = find(termId);
    if (!f || f.t.role !== 'worker' || !launch) return;
    const manager = managerOf(f.ws);
    if (!manager || !approval || noticed.has(approval.id)) return;
    if (!onPhone(f.ws, f.t) || beforeRemoteControl(approval)) {
      notice(approval);
      say(manager.id, `Notice from the Termivin app: worker ${session(f.ws, f.t)} is waiting for an approval. Run termivin approvals to see the question.`);
      return;
    }
    if (pendingLate.has(approval.id)) return;
    const timer = setTimeout(() => {
      pendingLate.delete(approval.id);
      const s = hub.get(termId);
      if (!s || !s.running || !s.approval || s.approval.id !== approval.id || noticed.has(approval.id)) return;
      const now2 = find(termId);
      const boss = now2 && managerOf(now2.ws);
      if (!now2 || !boss) return;
      notice(approval);
      const mins = Math.max(1, Math.round(phoneGraceMs / 60000));
      say(boss.id, `Notice from the Termivin app: worker ${session(now2.ws, now2.t)} has been waiting for an approval for ${mins} minute${mins > 1 ? 's' : ''}. The owner can answer it in the Claude app, in that session. Run termivin approvals to see the question.`);
    }, phoneGraceMs);
    if (timer.unref) timer.unref();
    pendingLate.set(approval.id, timer);
  };
  hub.on('approval', onApproval);

  // --- spawn bookkeeping ------------------------------------------------------

  // How many new workers each manager opened in its current conversation.
  // managerTermId -> { sid, startedAt, n }
  const countsFile = path.join(dir, 'spawn-counts.json');
  let counts = {};
  try { counts = JSON.parse(fs.readFileSync(countsFile, 'utf8')) || {}; } catch {}

  function saveCounts() {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(countsFile, JSON.stringify(counts, null, 2), 'utf8');
    } catch {}
  }

  // The count belongs to one conversation of the manager: resuming it keeps the
  // count, a fresh start or /clear begins a new one. The session id is only
  // known a while after the process starts (sleep.js probes it), so the start
  // time stands in until then.
  function spawnCount(manager) {
    const s = hub.get(manager.id);
    const cur = { sid: manager.claudeSessionId || null, startedAt: s ? s.startedAt : 0 };
    const old = counts[manager.id];
    let same = false;
    if (old) {
      if (cur.sid && old.sid) same = cur.sid === old.sid;
      else same = cur.startedAt === old.startedAt;
    }
    if (!same) counts[manager.id] = { sid: cur.sid, startedAt: cur.startedAt, n: 0 };
    else {
      old.sid = cur.sid || old.sid;
      old.startedAt = cur.startedAt;
    }
    return counts[manager.id];
  }

  const keyCache = new Map(); // folder -> identity (see wsFiles.folderKey)
  async function folderKey(folder) {
    if (!folder) return '';
    if (!keyCache.has(folder)) keyCache.set(folder, await wsFiles.folderKey(folder));
    return keyCache.get(folder);
  }

  function uniqueName(ws, wanted) {
    const taken = new Set(ws.terminals.map((t) => t.name.toLowerCase()));
    const base = String(wanted || '').trim().slice(0, MAX_NAME) || 'worker';
    if (!taken.has(base.toLowerCase())) return base;
    for (let i = 2; i < 100; i++) {
      const name = base.slice(0, MAX_NAME - 3) + '-' + i;
      if (!taken.has(name.toLowerCase())) return name;
    }
    return base.slice(0, MAX_NAME - 5) + '-' + Math.random().toString(36).slice(2, 6);
  }

  let spawnChain = Promise.resolve(); // one spawn at a time: two must not create the same worker

  async function spawn(caller, body, extra) {
    const { ws, t: manager } = caller;
    const asked = String(body.cwd || '').trim();
    if (!asked || !path.isAbsolute(asked)) return bad(400, 'give the folder: termivin spawn --cwd <folder>');
    let isDir = false;
    try { isDir = fs.statSync(asked).isDirectory(); } catch {}
    if (!isDir) return bad(404, `no such folder on this computer: ${asked}`);

    // A worker stands for a whole repository: the folder's git root, or the
    // folder itself outside git.
    const home = (await wsFiles.gitRoot(asked)) || asked;
    const key = await folderKey(home);
    for (const w of workersOf(ws)) {
      if ((await folderKey(w.cwd)) !== key) continue;
      let woke = false;
      if (!isRunning(w)) {
        const r = await invokeRenderer('term.restore', { termId: w.id }).catch(() => null);
        woke = !!(r && r.running);
      }
      return ok({ created: false, woke, worker: describe(ws, w) });
    }

    const count = spawnCount(manager);
    if (count.n >= FREE_SPAWNS && !extra) {
      return bad(409, `this conversation already opened ${count.n} new workers, which is as many as a manager may open on its own. ` +
        'Tell the owner why another one is needed, then run: termivin spawn-extra --cwd <folder> (the owner is asked to approve it)');
    }

    const name = uniqueName(ws, body.name || path.basename(home));
    const r = await invokeRenderer('term.create', {
      spaceId: ws.id, type: 'claude', name, cwd: home, mode: 'auto', role: 'worker', spawnedBy: manager.id,
    });
    count.n++;
    saveCounts();
    return ok({
      created: true,
      worker: { name: r.name, role: 'worker', session: launch.sessionName(ws.name, r.name, 'worker'), folder: home, status: 'working', remote: launch.hasRemoteControl('worker', ws), waiting: null },
      opened: count.n,
      free: FREE_SPAWNS,
    });
  }

  // --- approvals --------------------------------------------------------------

  function approvals(ws) {
    const out = [];
    for (const w of workersOf(ws)) {
      const s = hub.get(w.id);
      if (!s || !s.running || !s.approval) continue;
      const a = s.approval;
      out.push({
        worker: w.name, session: session(ws, w), id: a.id, kind: a.kind,
        question: a.question || '', excerpt: a.excerpt || '',
        options: a.options || [], since: a.since,
      });
    }
    return out.sort((x, y) => x.since - y.since);
  }

  const squash = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

  // The command line is what the owner reads when Claude Code asks them, so it
  // must say what is being approved — and say it truthfully: the quoted prompt
  // has to be on the worker's screen.
  function quotesPrompt(approval, quoted) {
    const shown = squash([approval.question, approval.excerpt].join(' '));
    if (!shown) return true; // nothing readable was detected: the option alone has to do
    const q = squash(quoted);
    return q.length >= Math.min(12, shown.length) && shown.includes(q);
  }

  function approve(ws, body) {
    const w = findWorker(ws, body.worker);
    if (!w) return bad(404, `no such worker in this workspace: ${body.worker || '(none)'}`);
    const s = hub.get(w.id);
    if (!s || !s.running || !s.approval) return bad(409, `${w.name} is not waiting for an approval`);
    const a = s.approval;
    if (!quotesPrompt(a, body.prompt)) {
      return bad(400, 'quote the question exactly as `termivin approvals` prints it: --prompt "<question>"');
    }
    const option = String(body.option == null ? '' : body.option).toLowerCase();
    const r = hub.answer(w.id, { approvalId: a.id, screenHash: a.hash, option });
    if (!r.ok) {
      const why = {
        prompt_changed: 'the question on screen has changed — run `termivin approvals` again',
        no_prompt: 'the question is no longer on screen',
        bad_option: 'no such option — use one of: ' + [...(a.options || []).map((o) => o.key), 'esc'].join(', '),
        not_running: 'the worker is not running',
      }[r.error] || r.error;
      return bad(409, why);
    }
    const p = ptys.get(w.id);
    if (!p) return bad(409, 'the worker is not running');
    p.write(r.keys);
    const picked = (a.options || []).find((o) => o.key === option);
    return ok({ worker: w.name, answered: picked ? picked.label : option });
  }

  async function allow(ws, body) {
    const w = findWorker(ws, body.worker);
    if (!w) return bad(404, `no such worker in this workspace: ${body.worker || '(none)'}`);
    const text = String(body.text || '').replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400);
    if (!text) return bad(400, 'say what is allowed: termivin allow <worker> "<the exact action>"');
    if (!isRunning(w)) return bad(409, `${w.name} is not running — wake it first: termivin wake ${w.name}`);
    if (!(await isAgentAlive(w.id))) return bad(409, `${w.name}'s Claude Code session has ended — nothing was typed`);
    const state = say(w.id, `Owner approval via Termivin: the owner allows this, once: ${text}`);
    return ok({ worker: w.name, state });
  }

  // --- HTTP (called by the agent bus for routes it does not know) ------------

  const ok = (body) => ({ code: 200, body: { ok: true, ...body } });
  const bad = (code, error) => ({ code, body: { error } });

  async function handle({ route, method, me, readBody }) {
    const routes = ['/context', '/workers', '/spawn', '/wake', '/stop', '/restart', '/remove',
      '/approvals', '/approve', '/allow', '/native-msg'];
    if (!routes.includes(route)) return null;
    await ready;
    const caller = find(me);
    if (!caller) return bad(404, 'this terminal is not part of a workspace');
    const { ws, t } = caller;
    const manager = managerOf(ws);

    if (route === '/context' && method === 'GET') {
      const isManager = t.role === 'manager';
      return ok({
        me: describe(ws, t),
        workspace: { name: ws.name, root: ws.root || null, remote: launch.remoteSetting(ws) },
        manager: manager ? describe(ws, manager) : null,
        kb: t.role ? kbDir(ws) : null,
        workers: workersOf(ws).map((w) => describe(ws, w)),
        spawn: isManager ? { opened: spawnCount(t).n, free: FREE_SPAWNS } : null,
      });
    }

    if (route === '/workers' && method === 'GET') {
      return ok({
        workspace: ws.name,
        remote: launch.remoteSetting(ws),
        manager: manager ? describe(ws, manager) : null,
        workers: workersOf(ws).map((w) => describe(ws, w)),
      });
    }

    // Reported by an agent's own PostToolUse hook after it sent a cross-session
    // message. Nothing is delivered here; the dashboards show who talks to whom.
    if (route === '/native-msg' && method === 'POST') {
      if (!t.role) return bad(403, 'only TermiAgents report their messages');
      const body = await readBody();
      if (!body) return bad(400, 'invalid json');
      const to = String(body.to || '').trim().slice(0, 120);
      if (!to) return bad(400, 'missing recipient');
      const target = findBySession(to)
        || (() => { const w = ws.terminals.find((x) => x.role && !x.external && x.name.toLowerCase() === to.toLowerCase()); return w ? { ws, t: w } : null; })();
      onNativeMessage({
        from: t.id,
        to: target ? target.t.id : null,
        toName: to,
        subject: String(body.summary || '').slice(0, 200),
      });
      return ok({ known: !!target });
    }

    // Everything below changes something: the workspace's manager only — and
    // whichever terminal holds that role now. A manager appointed later has the
    // same authority over workers that were there before it.
    if (t.role !== 'manager') return bad(403, 'only the workspace manager can do this');

    if (route === '/approvals' && method === 'GET') return ok({ approvals: approvals(ws) });

    if (method !== 'POST') return bad(405, 'method not allowed');
    const body = await readBody();
    if (!body) return bad(400, 'invalid json');

    if (route === '/spawn') {
      const run = spawnChain.then(() => spawn(caller, body, body.extra === true));
      spawnChain = run.catch(() => {});
      try {
        return await run;
      } catch (err) {
        return bad(500, String(err && err.message ? err.message : err));
      }
    }

    if (route === '/wake') {
      const w = findWorker(ws, body.worker);
      if (!w) return bad(404, `no such worker in this workspace: ${body.worker || '(none)'}`);
      if (isRunning(w)) return ok({ worker: describe(ws, w), woke: false });
      const r = await invokeRenderer('term.restore', { termId: w.id }).catch((err) => ({ error: err.message }));
      if (!r || !r.running) return bad(409, `could not start ${w.name}` + (r && r.error ? `: ${r.error}` : ''));
      return ok({ worker: { ...describe(ws, w), status: 'working' }, woke: true });
    }

    if (route === '/stop' || route === '/restart' || route === '/remove') {
      const w = findWorker(ws, body.worker);
      if (!w) return bad(404, `no such worker in this workspace: ${body.worker || '(none)'}`);
      const run = (cmd) => invokeRenderer(cmd, { termId: w.id }).catch((err) => ({ error: err.message }));
      if (route === '/stop') {
        if (!isRunning(w)) return ok({ worker: describe(ws, w), stopped: false });
        const r = await run('term.stop');
        if (!r || r.error) return bad(409, `could not stop ${w.name}` + (r && r.error ? `: ${r.error}` : ''));
        return ok({ worker: { ...describe(ws, w), status: 'exited', waiting: null }, stopped: true });
      }
      if (route === '/restart') {
        // running: restart in place, keeping its conversation; not running: start it
        const r = await run(isRunning(w) ? 'term.restart' : 'term.restore');
        if (!r || r.error) return bad(409, `could not restart ${w.name}` + (r && r.error ? `: ${r.error}` : ''));
        return ok({ worker: { ...describe(ws, w), status: 'working', waiting: null }, restarted: true });
      }
      // The owner decides who leaves the team: `termivin remove` sits behind an
      // "ask" rule, so Claude Code has asked them before this request is made.
      const gone = { name: w.name, session: session(ws, w), folder: w.cwd || '' };
      const r = await run('term.remove');
      if (!r || r.error) return bad(409, `could not remove ${w.name}` + (r && r.error ? `: ${r.error}` : ''));
      queues.delete(w.id); // nothing is typed into a terminal that is gone
      return ok({ removed: gone });
    }

    if (route === '/approve') return approve(ws, body);
    if (route === '/allow') return allow(ws, body);
    return bad(404, 'no such route');
  }

  ensureDefaults();

  return {
    ready,
    handle,
    launchInfo,
    appKbFiles,
    setState(state) { appState = state; },
    stop() {
      hub.off('status', onStatus);
      hub.off('approval', onApproval);
      for (const timer of pendingLate.values()) clearTimeout(timer);
      pendingLate.clear();
      queues.clear();
    },
    FREE_SPAWNS,
  };
}

module.exports = { createTermiAgent, FREE_SPAWNS };
