// A workspace kept in a folder: <root>/.termivin/ holds the workspace's name
// and one file per agent (its name, role and the folder it owns, as a path
// relative to <root>), next to the knowledge base the agents share. Commit the
// folder and `git pull` on another computer brings the same workspace back —
// the way Bruno keeps an API collection in a repository.
//
// This module keeps the two sides equal: the app's workspace (state.js) and
// the files. It is a three-way merge against what both agreed on at the last
// sync (`ws.syncBase`), so a change made here is written out and a change that
// arrived in the files is applied here; when both changed the same thing, the
// folder wins. Termivin never runs git — the owner or the manager agent does.
//
// What stays on each computer: window layout, running state, session ids, and
// where the folder itself is (`ws.root`).

import * as S from './state.js';
import * as TM from './term-manager.js';
import * as Sleep from './sleep.js';
import { TYPES, typeInfo, withPermissionMode, readPermissionMode, supportsPermissionMode } from './presets.js';
import { reconcile } from '../shared/ws-reconcile.js';

const DEBOUNCE_MS = 300;
const WATCH_LOCAL_MS = 5000; // how often local edits (rename, close, role…) are noticed
const RETRY_EVERY = 12; // × WATCH_LOCAL_MS: look again for a folder that was missing
const MAX_NAME = 28;

// Routed through one object so test/ws-sync.mjs can drive the logic without a
// DOM or a main process (same pattern as sleep.js).
const deps = {
  getState: () => S.getState(),
  read: (root) => window.termivin.wsFilesRead(root),
  link: (root, opts) => window.termivin.wsFilesLink(root, opts),
  apply: (root, changes) => window.termivin.wsFilesApply(root, changes),
  localInfo: (root, cwds) => window.termivin.wsFilesLocalInfo(root, cwds),
  newId: (kind, name) => window.termivin.wsFilesNewId(kind, name),
  watch: (roots) => window.termivin.wsFilesWatch(roots),
  onChanged: (cb) => window.termivin.onWsFilesChanged(cb),
  isRunning: (id) => TM.isRunning(id),
  dispose: (id, meta) => TM.disposeTerminal(id, meta),
  addTerminal: (wsId, meta) => S.addTerminal(wsId, meta),
  removeTerminal: (id) => S.removeTerminal(id),
  addWorkspace: (name) => S.addWorkspace(name),
  save: () => S.scheduleSave(),
  startManagers: () => Sleep.startManagers(),
  render: () => {},
  confirm: async () => false,
};

export function __setDepsForTests(overrides) {
  Object.assign(deps, overrides);
}

export function __resetForTests() {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  inFlight.clear();
  again.clear();
  asking.clear();
  status.clear();
  lastSig.clear();
}

const timers = new Map(); // wsId -> debounce timer
const inFlight = new Map(); // wsId -> promise of the running sync
const again = new Set(); // wsId: something changed while its sync ran
const asking = new Set(); // "wsId:agentId" with a removal question on screen
const status = new Map(); // wsId -> { state: 'ok' | 'missing' | 'error', errors, at }
const lastSig = new Map(); // wsId -> signature of the local side at the last sync

function unwrap(res) {
  if (!res || res.ok === false) throw new Error((res && res.error) || 'no answer from the app');
  return res.data;
}

function workspace(wsId) {
  return deps.getState().workspaces.find((w) => w.id === wsId) || null;
}

const agentsOf = (ws) => ws.terminals.filter((t) => t.role && !t.external);
const modeOf = (t) => (supportsPermissionMode(t.type) ? readPermissionMode(t.command) : '');

// Everything about the local side that the files record. When it changes, the
// workspace is synced again — no hook needed at every place that edits state.
function signature(ws) {
  return JSON.stringify([ws.root, ws.name, agentsOf(ws).map((t) => [t.agentId, t.name, t.role, t.type, t.cwd, modeOf(t)])]);
}

export function isLinked(ws) {
  return !!(ws && ws.root);
}

export function getStatus(wsId) {
  return status.get(wsId) || null;
}

// --- one sync ---------------------------------------------------------------

function setCommands(t, mode) {
  const info = typeInfo(t.type);
  t.command = withPermissionMode(t.command || info.command, mode || '');
  t.restoreCommand = withPermissionMode(t.restoreCommand || info.restoreCommand, mode || '');
}

// One manager per workspace. The folder's manager wins over this computer's;
// any other one carries on as a worker.
function oneManager(ws, files) {
  const managers = ws.terminals.filter((t) => t.role === 'manager' && !t.external);
  if (managers.length <= 1) return false;
  const onDisk = files.filter((f) => f.role === 'manager').map((f) => f.id);
  const keep = managers.find((t) => onDisk.includes(t.agentId)) || managers[0];
  for (const t of managers) if (t !== keep) t.role = 'worker';
  return true;
}

async function syncOne(ws) {
  const disk = unwrap(await deps.read(ws.root));
  if (!disk) {
    // The folder (or its .termivin) is not on this computer right now — an
    // unplugged drive, a repo not cloned yet. Nothing is lost: try again later.
    status.set(ws.id, { state: 'missing', errors: [], at: Date.now() });
    return { changed: false };
  }
  if (!disk.workspace) {
    // workspace.yml is there but unreadable (a merge conflict, a newer
    // layout): touch nothing until it reads again.
    status.set(ws.id, { state: 'error', errors: disk.errors || ['workspace.yml could not be read'], at: Date.now() });
    return { changed: false };
  }
  const base = ws.syncBase && typeof ws.syncBase === 'object' ? ws.syncBase : {};
  const agents = agentsOf(ws);
  for (const t of agents) {
    if (!t.agentId) t.agentId = await deps.newId('agent', t.name);
  }
  const where = unwrap(await deps.localInfo(ws.root, agents.map((t) => t.cwd)));
  const onDisk = new Map(disk.agents.map((a) => [a.id, a]));
  const local = agents.map((t, i) => {
    const known = onDisk.get(t.agentId) || base[t.agentId];
    return {
      id: t.agentId,
      name: t.name,
      role: t.role,
      type: t.type,
      folder: where[i].folder,
      // For people to read, and spelled differently on each computer (ssh or
      // https): keep what is recorded instead of rewriting it back and forth.
      remote: (known && known.remote) || where[i].remote || '',
      mode: modeOf(t),
      running: deps.isRunning(t.id),
    };
  });
  const files = disk.agents.map(({ abs, exists, ...a }) => a);
  // An agent whose file cannot be read right now is left exactly as it is.
  const plan = reconcile({ local, files, base, skip: disk.skipped || [] });
  let changed = false;

  for (const { id, patch } of plan.updateLocal) {
    const t = agents.find((a) => a.agentId === id);
    if (!t) continue;
    if (patch.name) t.name = String(patch.name).slice(0, MAX_NAME);
    if (patch.role === 'manager' || patch.role === 'worker') t.role = patch.role;
    if (patch.type && TYPES[patch.type] && patch.type !== t.type) {
      t.type = patch.type;
      t.command = '';
      t.restoreCommand = '';
      setCommands(t, modeOf(t));
    }
    if ('folder' in patch && onDisk.get(id)) t.cwd = onDisk.get(id).abs;
    if ('mode' in patch && supportsPermissionMode(t.type)) setCommands(t, patch.mode);
    changed = true;
  }

  let addedManager = false;
  for (const a of plan.addLocal) {
    const type = TYPES[a.type] && a.type !== 'custom' ? a.type : 'claude';
    const info = typeInfo(type);
    const mode = supportsPermissionMode(type) ? a.mode || '' : '';
    // Added, not started: it shows its Start button like any terminal after a
    // restart. A manager is the exception (see Sleep.startManagers).
    deps.addTerminal(ws.id, {
      name: String(a.name || a.id).slice(0, MAX_NAME),
      type,
      shell: info.shell || null,
      cwd: onDisk.get(a.id).abs,
      command: withPermissionMode(info.command, mode),
      restoreCommand: withPermissionMode(info.restoreCommand, mode),
      autoRestore: true,
      role: a.role,
      agentId: a.id,
    });
    if (a.role === 'manager') addedManager = true;
    changed = true;
  }

  // Removed in the folder (a pull, another computer). Closing a terminal is
  // the owner's call: ask, and leave it as it was until they answer.
  for (const { id } of plan.removeLocal) {
    if (base[id]) plan.base[id] = base[id];
    askRemoval(ws.id, id);
  }

  const demoted = oneManager(ws, files);

  // The workspace's name, the same way: the folder's change wins.
  let writeWorkspace = null;
  if (ws.syncName !== undefined && disk.workspace.name !== ws.syncName) {
    if (ws.name !== disk.workspace.name) changed = true;
    ws.name = disk.workspace.name;
  } else if (ws.name !== disk.workspace.name) {
    writeWorkspace = { id: disk.workspace.id, name: ws.name };
  }
  ws.syncName = ws.name;

  if (writeWorkspace || plan.writeFiles.length || plan.removeFiles.length) {
    unwrap(await deps.apply(ws.root, { workspace: writeWorkspace, write: plan.writeFiles, remove: plan.removeFiles }));
  }

  ws.syncBase = plan.base;
  ws.repoId = disk.workspace.id;
  status.set(ws.id, {
    state: 'ok',
    errors: disk.errors || [],
    missing: disk.agents.filter((a) => !a.exists).map((a) => a.name),
    at: Date.now(),
  });
  deps.save();
  if (changed || demoted) deps.render();
  if (addedManager) Promise.resolve(deps.startManagers()).then((ids) => { if (ids && ids.length) deps.render(); }).catch(() => {});
  // A demoted manager now differs from its file: one more pass writes it.
  return { changed, rerun: demoted };
}

function askRemoval(wsId, agentId) {
  const key = wsId + ':' + agentId;
  if (asking.has(key)) return;
  const ws = workspace(wsId);
  const t = ws && agentsOf(ws).find((a) => a.agentId === agentId);
  if (!t) return;
  asking.add(key);
  const running = deps.isRunning(t.id);
  Promise.resolve(deps.confirm(
    `"${t.name}" was removed from the workspace folder of "${ws.name}" — by a git pull, or on another computer.\n\n` +
    'Remove its terminal here too?' + (running ? ' It is running: its process will be stopped.' : '') +
    '\n\n"Keep it" puts it back into the folder.',
    { title: 'Agent removed from the workspace folder', okLabel: 'Remove here too', cancelLabel: 'Keep it', danger: true }
  )).then((remove) => {
    asking.delete(key);
    const now = workspace(wsId);
    if (!now) return;
    if (now.syncBase) delete now.syncBase[agentId]; // either way, both sides start afresh on it
    const still = agentsOf(now).find((a) => a.agentId === agentId);
    if (remove && still) {
      deps.dispose(still.id, still);
      deps.removeTerminal(still.id);
    }
    deps.save();
    deps.render();
    syncSoon(wsId);
  }).catch(() => asking.delete(key));
}

// --- scheduling ---------------------------------------------------------------

export function syncNow(wsId) {
  if (inFlight.has(wsId)) {
    again.add(wsId);
    return inFlight.get(wsId);
  }
  const run = (async () => {
    let result = { changed: false };
    try {
      for (let pass = 0; pass < 4; pass++) {
        again.delete(wsId);
        const ws = workspace(wsId);
        if (!ws || !ws.root) break;
        result = await syncOne(ws);
        lastSig.set(wsId, signature(ws));
        if (!result.rerun && !again.has(wsId)) break;
      }
    } catch (err) {
      status.set(wsId, { state: 'error', errors: [String(err && err.message ? err.message : err)], at: Date.now() });
      console.error('[ws-sync]', wsId, err);
    } finally {
      inFlight.delete(wsId);
    }
    return result;
  })();
  inFlight.set(wsId, run);
  return run;
}

export function syncSoon(wsId) {
  const ws = workspace(wsId);
  if (!ws || !ws.root) return;
  clearTimeout(timers.get(wsId));
  timers.set(wsId, setTimeout(() => {
    timers.delete(wsId);
    syncNow(wsId);
  }, DEBOUNCE_MS));
}

function linked() {
  return deps.getState().workspaces.filter((w) => w.root);
}

function refreshWatch() {
  deps.watch([...new Set(linked().map((w) => w.root))]);
}

// --- linking ------------------------------------------------------------------

// What a folder holds, before linking to it: null, or { name, agents }.
export async function peek(root) {
  const disk = unwrap(await deps.read(root));
  if (!disk) return null;
  if (!disk.workspace) throw new Error('The workspace file in that folder cannot be read: ' + (disk.errors || []).join('; '));
  return { id: disk.workspace.id, name: disk.workspace.name, agents: disk.agents.length };
}

// Keep this workspace in `root`. A folder that already holds a workspace keeps
// its name and its agents: they are added here, and this workspace's agents are
// added to the folder.
export async function link(wsId, root) {
  const ws = workspace(wsId);
  if (!ws) throw new Error('no such workspace');
  const disk = unwrap(await deps.link(root, { name: ws.name, wsId: ws.id }));
  ws.root = root;
  ws.repoId = disk.workspace.id;
  ws.syncBase = {};
  ws.syncName = disk.workspace.name;
  ws.name = disk.workspace.name;
  deps.save();
  refreshWatch();
  await syncNow(wsId);
  deps.render();
  return ws;
}

// Stop syncing. The files stay in the folder.
export function unlink(wsId) {
  const ws = workspace(wsId);
  if (!ws) return;
  ws.root = null;
  ws.repoId = null;
  ws.syncBase = {};
  delete ws.syncName;
  status.delete(wsId);
  lastSig.delete(wsId);
  deps.save();
  refreshWatch();
  deps.render();
}

// "Open workspace from folder": the workspace already linked to it, or a new
// one built from its files (created empty when the folder has none yet).
export async function openFolder(root, fallbackName) {
  const same = (a, b) => String(a).replace(/[\\/]+$/, '').toLowerCase() === String(b).replace(/[\\/]+$/, '').toLowerCase();
  const existing = linked().find((w) => same(w.root, root));
  if (existing) {
    await syncNow(existing.id);
    return { ws: existing, created: false };
  }
  const found = await peek(root);
  const ws = deps.addWorkspace((found && found.name) || fallbackName || 'Workspace');
  await link(ws.id, root);
  return { ws, created: true };
}

// --- start ----------------------------------------------------------------------

let started = false;

export function start({ render, confirm } = {}) {
  if (started) return;
  started = true;
  if (render) deps.render = render;
  if (confirm) deps.confirm = confirm;
  deps.onChanged((root) => {
    for (const ws of linked()) if (ws.root === root) syncSoon(ws.id);
  });
  refreshWatch();
  for (const ws of linked()) syncNow(ws.id);

  let ticks = 0;
  setInterval(() => {
    ticks++;
    const retry = ticks % RETRY_EVERY === 0;
    if (retry) refreshWatch(); // a folder that was missing may be back
    for (const ws of linked()) {
      const st = status.get(ws.id);
      if (signature(ws) !== lastSig.get(ws.id) || (retry && st && st.state !== 'ok')) syncSoon(ws.id);
    }
  }, WATCH_LOCAL_MS);
}
