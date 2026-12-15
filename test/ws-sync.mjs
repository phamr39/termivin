// A workspace kept in a folder: src/renderer/ws-sync.js against the real file
// layer (src/workspace-files.js) in a temp folder, with a fake app around it —
// no Electron, no DOM. Covers what a `git pull` on another computer does.
//
// Run with: node test/ws-sync.mjs

import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import os from 'os';
import path from 'path';
import fs from 'fs';

// presets.js (imported through ws-sync.js) reads window.termivin at load.
globalThis.window = globalThis.window || {
  termivin: { platform: process.platform, homedir: os.homedir(), saveState: () => true, ptyWrite: () => {} },
};

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const wsFiles = require(path.join(ROOT, 'src', 'workspace-files.js'));
const templates = require(path.join(ROOT, 'src', 'termiagent-templates.js'));
const WsSync = await import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'ws-sync.js')).href);

let fails = 0;
const check = (name, cond, detail) => {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (cond ? '' : '  → ' + JSON.stringify(detail)));
  if (!cond) fails++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wssync-')));
const mk = (...p) => {
  const d = path.join(tmp, ...p);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const repo = mk('main-repo');
const other = mk('other-repo');
const third = mk('third-repo');
const agentFile = (root, id) => path.join(root, '.termivin', 'agents', id + '.yml');
const agentIds = (root) => fs.readdirSync(path.join(root, '.termivin', 'agents')).map((f) => f.replace(/\.yml$/, '')).sort();

// --- a fake app -----------------------------------------------------------------

let state;
let running;
let disposed;
let renders;
let applies;
let managersStarted;
let confirmAnswer;
let confirms;
let seq = 0;

const wrap = (fn) => async (...args) => {
  try {
    return { ok: true, data: await fn(...args) };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
};

function reset() {
  state = { workspaces: [] };
  running = new Set();
  disposed = [];
  renders = 0;
  applies = [];
  managersStarted = 0;
  confirmAnswer = false;
  confirms = [];
  WsSync.__resetForTests();
  WsSync.__setDepsForTests({
    getState: () => state,
    read: wrap((root) => wsFiles.read(root)),
    // what main's 'wsfiles:link' does
    link: wrap((root, { name }) => {
      const existing = wsFiles.read(root);
      wsFiles.scaffold(root, {
        id: (existing && existing.workspace.id) || wsFiles.newWorkspaceId(name),
        name: (existing && existing.workspace.name) || name,
        files: templates.workspaceFiles(),
      });
      return wsFiles.read(root);
    }),
    apply: wrap((root, { workspace, write = [], remove = [] }) => {
      applies.push({ workspace, write: write.map((a) => a.id), remove });
      if (workspace) wsFiles.writeWorkspace(root, workspace);
      for (const a of write) wsFiles.writeAgent(root, a);
      for (const id of remove) wsFiles.removeAgent(root, id);
      return {};
    }),
    localInfo: wrap((root, cwds) => cwds.map((cwd) => ({ cwd, folder: wsFiles.toRel(root, cwd), remote: '' }))),
    newId: async (kind, name) => (kind === 'workspace' ? wsFiles.newWorkspaceId(name) : wsFiles.newAgentId(name)),
    watch: () => {},
    onChanged: () => {},
    isRunning: (id) => running.has(id),
    dispose: (id) => disposed.push(id),
    addTerminal: (wsId, meta) => {
      const ws = state.workspaces.find((w) => w.id === wsId);
      const t = { id: 't' + ++seq, external: null, ...meta };
      ws.terminals.push(t);
      return t;
    },
    removeTerminal: (id) => {
      for (const ws of state.workspaces) ws.terminals = ws.terminals.filter((t) => t.id !== id);
    },
    addWorkspace: (name) => {
      const ws = { id: 'ws' + ++seq, name, terminals: [] };
      state.workspaces.push(ws);
      return ws;
    },
    save: () => {},
    startManagers: async () => { managersStarted++; return []; },
    render: () => { renders++; },
    confirm: async (message, opts) => { confirms.push({ message, opts }); return confirmAnswer; },
  });
}

const term = (name, role, cwd, extra = {}) => ({
  id: 't' + ++seq, name, type: 'claude', role, cwd, external: null,
  command: 'claude --model opus --permission-mode auto', restoreCommand: 'claude --model opus --continue --permission-mode auto', ...extra,
});

// --- link: the workspace goes into the folder ---------------------------------------

reset();
const boss = term('Boss', 'manager', repo);
const api = term('Api', 'worker', other);
const scratch = term('Scratch', null, repo, { type: 'shell', command: '' });
const ws = { id: 'wsA', name: 'Ocean Park', terminals: [boss, api, scratch] };
state.workspaces.push(ws);

check('a folder without .termivin holds no workspace', (await WsSync.peek(repo)) === null);
await WsSync.link('wsA', repo);
const onDisk = wsFiles.read(repo);
check('linking writes workspace.yml with the workspace\'s name', onDisk.workspace.name === 'Ocean Park' && ws.repoId === onDisk.workspace.id, onDisk.workspace);
check('one file per agent — terminals without a role stay out',
  onDisk.agents.length === 2 && onDisk.agents.map((a) => a.name).sort().join() === 'Api,Boss', onDisk.agents);
check('each agent got a stable id, kept on the terminal', !!boss.agentId && !!api.agentId && !scratch.agentId &&
  agentIds(repo).join() === [boss.agentId, api.agentId].sort().join(), agentIds(repo));
const bossFile = fs.readFileSync(agentFile(repo, boss.agentId), 'utf8');
const apiFile = fs.readFileSync(agentFile(repo, api.agentId), 'utf8');
check('folders are written relative to the workspace folder', /^folder: "?\.\"?$/m.test(bossFile) && /^folder: \.\.\/other-repo$/m.test(apiFile), [bossFile, apiFile]);
check('no absolute path of this computer lands in the files', !bossFile.includes(tmp) && !apiFile.includes(tmp) &&
  !fs.readFileSync(path.join(repo, '.termivin', 'workspace.yml'), 'utf8').includes(tmp));
check('role and permission mode are recorded', /^role: manager$/m.test(bossFile) && /^mode: auto$/m.test(bossFile) && /^role: worker$/m.test(apiFile), bossFile);
check('the folder gets roles, rules and a knowledge base',
  ['roles/manager.md', 'roles/worker.md', 'claude-settings.json', 'kb/INDEX.md', 'README.md'].every((f) => fs.existsSync(path.join(repo, '.termivin', f))));
check('both sides agree afterwards', Object.keys(ws.syncBase).length === 2 && WsSync.getStatus('wsA').state === 'ok', WsSync.getStatus('wsA'));

applies = [];
const before = fs.statSync(agentFile(repo, api.agentId)).mtimeMs;
await WsSync.syncNow('wsA');
check('syncing again with nothing changed writes nothing', applies.length === 0 && fs.statSync(agentFile(repo, api.agentId)).mtimeMs === before, applies);

// --- changes here go to the folder -----------------------------------------------------

api.name = 'Api Server';
await WsSync.syncNow('wsA');
check('a rename here reaches the file', /^name: Api Server$/m.test(fs.readFileSync(agentFile(repo, api.agentId), 'utf8')));
ws.name = 'Ocean Park 2';
await WsSync.syncNow('wsA');
check('renaming the workspace here reaches workspace.yml', wsFiles.read(repo).workspace.name === 'Ocean Park 2');
const extra = term('Docs', 'worker', third);
ws.terminals.push(extra);
await WsSync.syncNow('wsA');
check('an agent added here gets a file', !!extra.agentId && fs.existsSync(agentFile(repo, extra.agentId)), agentIds(repo));
ws.terminals = ws.terminals.filter((t) => t !== extra);
await WsSync.syncNow('wsA');
check('an agent closed here loses its file', !fs.existsSync(agentFile(repo, extra.agentId)) && confirms.length === 0, agentIds(repo));
const temp = term('Temp', 'worker', third);
ws.terminals.push(temp);
await WsSync.syncNow('wsA');
temp.role = null;
await WsSync.syncNow('wsA');
check('taking a terminal\'s role away removes its file, not the terminal',
  !fs.existsSync(agentFile(repo, temp.agentId)) && ws.terminals.includes(temp), agentIds(repo));
ws.terminals = ws.terminals.filter((t) => t !== temp);

// --- changes in the folder (a git pull) come here ----------------------------------------

const edit = (file, fn) => fs.writeFileSync(file, fn(fs.readFileSync(file, 'utf8')));
edit(agentFile(repo, api.agentId), (s) => s.replace('name: Api Server', 'name: Backend').replace('mode: auto', 'mode: acceptEdits'));
applies = [];
renders = 0;
await WsSync.syncNow('wsA');
check('a rename in the folder renames the terminal', api.name === 'Backend', api.name);
check('a mode changed in the folder rewrites the terminal\'s commands',
  /--permission-mode acceptEdits$/.test(api.command) && /--continue --permission-mode acceptEdits$/.test(api.restoreCommand), [api.command, api.restoreCommand]);
check('…without writing anything back, and the screen is refreshed', applies.length === 0 && renders > 0, [applies, renders]);

edit(path.join(repo, '.termivin', 'workspace.yml'), (s) => s.replace('Ocean Park 2', 'Ocean Park'));
await WsSync.syncNow('wsA');
check('a workspace renamed in the folder is renamed here', ws.name === 'Ocean Park', ws.name);

wsFiles.writeAgent(repo, { id: 'web-ab12', name: 'Web', role: 'worker', type: 'claude', folder: '../third-repo', mode: 'auto' });
await WsSync.syncNow('wsA');
const web = ws.terminals.find((t) => t.agentId === 'web-ab12');
check('an agent added in the folder appears as a terminal',
  web && web.name === 'Web' && web.role === 'worker' && web.cwd === third && web.type === 'claude', web);
check('…with the type\'s commands and the recorded mode', web && web.command === 'claude --model opus --permission-mode auto' &&
  /--continue --permission-mode auto$/.test(web.restoreCommand), web && [web.command, web.restoreCommand]);
check('…and it is not started: a worker waits for its Start button or its manager', web && !running.has(web.id) && managersStarted === 0);

wsFiles.writeAgent(repo, { id: 'gone-zz99', name: 'Gone', role: 'worker', type: 'claude', folder: '../nowhere' });
await WsSync.syncNow('wsA');
const gone = ws.terminals.find((t) => t.agentId === 'gone-zz99');
check('an agent whose folder is not on this computer still appears, and is reported',
  gone && gone.cwd === path.join(tmp, 'nowhere') && WsSync.getStatus('wsA').missing.includes('Gone'), WsSync.getStatus('wsA'));

// removed in the folder: the owner decides
running.add(web.id);
fs.rmSync(agentFile(repo, 'web-ab12'));
confirmAnswer = true;
await WsSync.syncNow('wsA');
await sleep(20);
check('an agent removed in the folder asks before closing its terminal', confirms.length === 1 && /Web/.test(confirms[0].message) &&
  /running/.test(confirms[0].message), confirms);
check('"Remove here too" closes it', disposed.includes(web.id) && !ws.terminals.some((t) => t.agentId === 'web-ab12') && !ws.syncBase['web-ab12']);
await sleep(400);
check('…and nothing puts the file back', !fs.existsSync(agentFile(repo, 'web-ab12')));

fs.rmSync(agentFile(repo, 'gone-zz99'));
confirmAnswer = false;
confirms = [];
await WsSync.syncNow('wsA');
await sleep(20);
check('"Keep it" keeps the terminal', confirms.length === 1 && ws.terminals.some((t) => t.agentId === 'gone-zz99'));
await sleep(450);
check('…and puts it back into the folder', fs.existsSync(agentFile(repo, 'gone-zz99')), agentIds(repo));

// a file git left in conflict says nothing about its agent
confirms = [];
const good = fs.readFileSync(agentFile(repo, api.agentId), 'utf8');
fs.writeFileSync(agentFile(repo, api.agentId), '<<<<<<< HEAD\n' + good + '=======\n' + good.replace('Backend', 'Server') + '>>>>>>> theirs\n');
await WsSync.syncNow('wsA');
await sleep(20);
check('an agent file in a merge conflict is left alone: no question, no removal, no overwrite',
  confirms.length === 0 && ws.terminals.includes(api) && api.name === 'Backend' &&
  fs.readFileSync(agentFile(repo, api.agentId), 'utf8').startsWith('<<<<<<<'), confirms);
check('…and the problem is reported', WsSync.getStatus('wsA').errors.some((e) => /merge conflict/.test(e)), WsSync.getStatus('wsA'));
fs.writeFileSync(agentFile(repo, api.agentId), good.replace('Backend', 'Server'));
await WsSync.syncNow('wsA');
check('once resolved, the resolution is applied', api.name === 'Server' && WsSync.getStatus('wsA').errors.length === 0, api.name);

// both changed the same thing: the folder wins
api.name = 'Mine';
edit(agentFile(repo, api.agentId), (s) => s.replace('name: Server', 'name: Theirs'));
await WsSync.syncNow('wsA');
check('changed on both sides: the folder wins', api.name === 'Theirs' && /name: Theirs/.test(fs.readFileSync(agentFile(repo, api.agentId), 'utf8')), api.name);

// --- the other computer: open the folder ------------------------------------------------

const filesBefore = agentIds(repo);
reset();
const opened = await WsSync.openFolder(repo, 'fallback');
const ws2 = opened.ws;
check('opening the folder elsewhere builds the workspace from its files',
  opened.created && ws2.name === 'Ocean Park' && ws2.root === repo && ws2.terminals.length === filesBefore.length, ws2);
check('…with the same agents, ids and roles',
  ws2.terminals.map((t) => t.agentId).sort().join() === filesBefore.join() && ws2.terminals.filter((t) => t.role === 'manager').length === 1, ws2.terminals);
check('…the manager is started, the workers are not', managersStarted === 1 && running.size === 0, managersStarted);
check('…and nothing is rewritten in the folder', applies.length === 0, applies);
const again = await WsSync.openFolder(repo + path.sep, 'fallback');
check('opening the same folder twice returns the workspace already linked', !again.created && again.ws === ws2 && state.workspaces.length === 1);

// a workspace with its own manager joins a folder that already has one
reset();
const localBoss = term('Local Boss', 'manager', repo);
const wsB = { id: 'wsB', name: 'Mine', terminals: [localBoss] };
state.workspaces.push(wsB);
const found = await WsSync.peek(repo);
check('peek says what the folder holds before linking', found && found.name === 'Ocean Park' && found.agents === filesBefore.length, found);
await WsSync.link('wsB', repo);
await sleep(50);
const managers = wsB.terminals.filter((t) => t.role === 'manager');
check('linking takes the folder\'s name', wsB.name === 'Ocean Park', wsB.name);
check('one manager per workspace: the folder\'s wins, this computer\'s carries on as a worker',
  managers.length === 1 && managers[0] !== localBoss && localBoss.role === 'worker', wsB.terminals.map((t) => [t.name, t.role]));
check('…and is written to the folder as a worker', /^role: worker$/m.test(fs.readFileSync(agentFile(repo, localBoss.agentId), 'utf8')));

// --- trouble -----------------------------------------------------------------------------

WsSync.unlink('wsB');
check('unlinking keeps the terminals and the files', wsB.root === null && wsB.terminals.length > 1 && fs.existsSync(path.join(repo, '.termivin', 'workspace.yml')));
check('…and stops syncing', WsSync.getStatus('wsB') === null);

reset();
const lost = { id: 'wsC', name: 'Lost', root: path.join(tmp, 'unplugged'), syncBase: { 'x-1': {} }, terminals: [term('Keep', 'worker', repo, { agentId: 'x-1' })] };
state.workspaces.push(lost);
await WsSync.syncNow('wsC');
await sleep(20);
check('a folder that is not there right now changes nothing', WsSync.getStatus('wsC').state === 'missing' && lost.terminals.length === 1 && confirms.length === 0, WsSync.getStatus('wsC'));

fs.writeFileSync(path.join(repo, '.termivin', 'workspace.yml'), 'version: 99\nid: x\nname: y\n');
reset();
const newer = { id: 'wsD', name: 'Newer', root: repo, syncBase: {}, terminals: [] };
state.workspaces.push(newer);
await WsSync.syncNow('wsD');
check('a workspace file from a newer layout is not touched', WsSync.getStatus('wsD').state === 'error' && newer.terminals.length === 0 &&
  /version: 99/.test(fs.readFileSync(path.join(repo, '.termivin', 'workspace.yml'), 'utf8')), WsSync.getStatus('wsD'));

WsSync.__resetForTests();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\nWS-SYNC: ${fails} FAILURE(S)` : '\nWS-SYNC: ALL PASSED');
process.exit(fails ? 1 : 0);
