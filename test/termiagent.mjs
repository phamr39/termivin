// TermiAgents: the launch flags a role adds to Claude Code
// (src/shared/agent-launch.js), the files agents start with
// (src/termiagent-templates.js), and what a manager agent may ask the app to do
// (src/termiagent.js) — driven over the real agent bus, the real session hub
// and the real `termivin` CLI, with a fake renderer and fake PTYs. No Electron,
// no Claude Code.
//
// Run with: node test/termiagent.mjs

import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import { execFileSync, execFile } from 'child_process';
import os from 'os';
import path from 'path';
import fs from 'fs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const bus = require(path.join(ROOT, 'src', 'agent-bus.js'));
const { Hub } = require(path.join(ROOT, 'src', 'hub.js'));
const wsFiles = require(path.join(ROOT, 'src', 'workspace-files.js'));
const templates = require(path.join(ROOT, 'src', 'termiagent-templates.js'));
const { createTermiAgent, FREE_SPAWNS } = require(path.join(ROOT, 'src', 'termiagent.js'));
const L = await import(pathToFileURL(path.join(ROOT, 'src', 'shared', 'agent-launch.js')).href);
const CLI = path.join(ROOT, 'bin', 'termivin.js');

let fails = 0;
const check = (name, cond, detail) => {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (cond ? '' : '  → ' + JSON.stringify(detail)));
  if (!cond) fails++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- launch flags -------------------------------------------------------------

check('session name leads with the workspace, so a workspace\'s agents sit together in a list',
  L.sessionName('Ocean Park', 'TermiFast', 'worker') === '[Ocean Park] TermiFast', L.sessionName('Ocean Park', 'TermiFast', 'worker'));
check('the manager is marked in its name', L.sessionName('Ocean Park', 'Boss', 'manager') === '[Ocean Park] Boss (manager)', L.sessionName('Ocean Park', 'Boss', 'manager'));
check('session name keeps Vietnamese letters, drops what a shell would trip on',
  L.sessionName('Lạc Quant', 'Thợ "API" $1 [x] `y` %z% !', 'worker') === '[Lạc Quant] Thợ API 1 x y z', L.sessionName('Lạc Quant', 'Thợ "API" $1 [x] `y` %z% !', 'worker'));
check('session name is bounded', L.sessionName('w'.repeat(80), 't'.repeat(80), 'manager').length <= 72);
check('an empty name still gives an address', L.sessionName('', '  ', 'worker') === '[workspace] agent');
const quotedName = L.sessionName('Ocean Park', 'Boss', 'manager');
check('the name is one argument in every shell',
  L.quoteArg(quotedName, 'powershell.exe') === "'[Ocean Park] Boss (manager)'" &&
  L.quoteArg(quotedName, '/bin/zsh') === "'[Ocean Park] Boss (manager)'" &&
  L.quoteArg(quotedName, 'cmd.exe') === '"[Ocean Park] Boss (manager)"');
check('Remote Control: every agent unless the workspace says manager only',
  L.hasRemoteControl('worker', {}) && L.hasRemoteControl('manager', {}) &&
  !L.hasRemoteControl('worker', { agentRemote: 'manager' }) && L.hasRemoteControl('manager', { agentRemote: 'manager' }) &&
  !L.hasRemoteControl(null, {}) && L.remoteSetting({}) === 'all' && L.remoteSetting({ agentRemote: 'manager' }) === 'manager' && L.remoteSetting({ agentRemote: 'bogus' }) === 'all');
check('recognises a Claude Code command', L.isClaudeCommand('claude --model opus') && L.isClaudeCommand('  claude.exe') && L.isClaudeCommand('claude'));
check('other commands are not Claude Code', !L.isClaudeCommand('codex') && !L.isClaudeCommand('npx claude') && !L.isClaudeCommand('') && !L.isClaudeCommand('claudex'));
check('PowerShell quoting doubles a single quote', L.quoteArg("C:\\it's here\\kb", 'powershell.exe') === "'C:\\it''s here\\kb'");
check('POSIX quoting closes and reopens around a single quote', L.quoteArg("/home/o'neil/kb", '/bin/zsh') === "'/home/o'\\''neil/kb'");
check('cmd.exe quoting uses double quotes', L.quoteArg('C:\\Program Files\\kb', 'cmd.exe') === '"C:\\Program Files\\kb"');

const worker = L.withRoleFlags('claude --model opus --permission-mode auto', {
  role: 'worker', name: 'Ocean-TermiFast', roleFile: 'C:\\data\\roles\\worker.md',
  settingsFile: 'C:\\data\\claude-settings.json', addDirs: ['C:\\repo\\.termivin\\kb'], shell: 'powershell.exe',
});
check('a worker gets its name, role prompt, rules and the knowledge base',
  worker === "claude --model opus --permission-mode auto " +
    "--allowedTools 'Read(//c/repo/.termivin/kb/**)' 'Edit(//c/repo/.termivin/kb/**)' " +
    "--append-system-prompt-file 'C:\\data\\roles\\worker.md' --settings 'C:\\data\\claude-settings.json' --name 'Ocean-TermiFast'", worker);
// Claude Code asks "do you trust this folder?" for an --add-dir folder at every
// start; a Read/Edit rule gives the same file access and asks nothing.
check('the knowledge base is not an added folder: no trust question at start', !/--add-dir/.test(worker), worker);
check('a worker started without Remote Control has no such flag', !/remote-control/.test(worker));
const phoneWorker = L.withRoleFlags('claude --continue', {
  role: 'worker', name: '[Ocean Park] Api', roleFile: '/d/roles/worker.md', settingsFile: '/d/s.json', shell: '/bin/bash', remote: true,
});
check('a worker on the phone gets Remote Control under its session name',
  phoneWorker.endsWith("--name '[Ocean Park] Api' --remote-control '[Ocean Park] Api'"), phoneWorker);
const manager = L.withRoleFlags('claude --continue', {
  role: 'manager', name: 'Ocean-Boss', roleFile: '/d/roles/manager.md', settingsFile: '/d/s.json', addDirs: ['/d/kb'], shell: '/bin/bash',
});
check('a manager gets Remote Control under its session name, whatever is passed', manager.endsWith("--name 'Ocean-Boss' --remote-control 'Ocean-Boss'"), manager);
check('the variadic rule list is closed by another flag before the name',
  /--allowedTools 'Read\(\/\/d\/kb\/\*\*\)' 'Edit\(\/\/d\/kb\/\*\*\)' --append-system-prompt-file/.test(manager), manager);

check('folder rule: a Windows drive path', L.folderRule('C:\\Users\\An\\AppData\\Roaming\\Termivin\\termiagent\\kb\\ws_1') ===
  '//c/Users/An/AppData/Roaming/Termivin/termiagent/kb/ws_1/**');
check('folder rule: forward slashes, a space, a trailing slash', L.folderRule('D:/Work/My Repo/.termivin/kb/') === '//d/Work/My Repo/.termivin/kb/**');
check('folder rule: a POSIX path', L.folderRule('/Users/an/repo/.termivin/kb') === '//Users/an/repo/.termivin/kb/**');
for (const bad of ['\\\\nas\\share\\kb', 'kb', './kb', '', '/', 'C:\\', 'C:\\Program Files (x86)\\kb', '/home/u/a[1]/kb', '/home/u/x*/kb', '/home/u/a,b/kb', '/home/u/a\\b']) {
  check('folder rule: none for ' + JSON.stringify(bad), L.folderRule(bad) === null, L.folderRule(bad));
}
const share = L.withRoleFlags('claude', {
  role: 'worker', name: '[W] A', roleFile: 'C:\\d\\worker.md', addDirs: ['C:\\k\\kb', '\\\\nas\\share\\kb'], shell: 'cmd.exe',
});
check('a folder that cannot be a rule still goes through --add-dir, the others by rule',
  share === 'claude --add-dir "\\\\nas\\share\\kb" --allowedTools "Read(//c/k/kb/**)" "Edit(//c/k/kb/**)" ' +
    '--append-system-prompt-file "C:\\d\\worker.md" --name "[W] A"', share);
const spaced = L.withRoleFlags('claude', { role: 'worker', name: 'n', roleFile: '/r.md', addDirs: ["/Users/o'neil b/kb"], shell: '/bin/zsh' });
check('a rule with a space and a quote survives the shell',
  spaced.includes(`--allowedTools 'Read(//Users/o'\\''neil b/kb/**)' 'Edit(//Users/o'\\''neil b/kb/**)' --append`), spaced);
check('no role → command untouched', L.withRoleFlags('claude --model opus', { role: null, name: 'x' }) === 'claude --model opus');
check('not Claude Code → command untouched', L.withRoleFlags('codex', { role: 'worker', name: 'x', roleFile: '/r' }) === 'codex');

// --- templates ------------------------------------------------------------------

const settings = JSON.parse(templates.settingsJson());
const allow = settings.permissions.allow;
const ask = settings.permissions.ask;
check('agents may message each other without a prompt', allow.includes('SendMessage'));
check('the read-only and routine commands are allowed in both shells',
  ['context', 'workers', 'approvals', 'spawn', 'wake'].every((c) =>
    allow.includes(`Bash(termivin ${c} *)`) && allow.includes(`PowerShell(termivin ${c} *)`) && allow.includes(`Bash(termivin ${c})`)), allow);
check('the commands that carry the owner\'s decision always ask',
  ['spawn-extra', 'approve', 'allow'].every((c) => ask.includes(`Bash(termivin ${c} *)`) && ask.includes(`PowerShell(termivin ${c} *)`)), ask);
check('nothing that asks is also allowed', !ask.some((r) => allow.includes(r)));
check('updating the app is not pre-approved', !allow.some((r) => /update|termivin \*/.test(r)), allow);
check('"termivin spawn *" does not cover spawn-extra', !allow.some((r) => /spawn-extra/.test(r)) && !'termivin spawn-extra --cwd x'.startsWith('termivin spawn '));
check('the bus commands are allowed too: Claude Code agents need them for Codex',
  ['who', 'send', 'recv', 'register'].every((c) => allow.includes(`Bash(termivin ${c} *)`) && allow.includes(`PowerShell(termivin ${c} *)`)), allow);
check('stopping and restarting a worker need no prompt', ['stop', 'restart'].every((c) => allow.includes(`Bash(termivin ${c} *)`) && allow.includes(`PowerShell(termivin ${c} *)`)), allow);
check('removing a worker always asks the owner', ask.includes('Bash(termivin remove *)') && ask.includes('PowerShell(termivin remove *)') && !allow.some((r) => /termivin remove/.test(r)), ask);
const hookRule = settings.hooks && settings.hooks.PostToolUse && settings.hooks.PostToolUse[0];
check('a hook reports cross-session messages to the app', !!hookRule && hookRule.matcher === 'SendMessage' && hookRule.hooks[0].type === 'command' && hookRule.hooks[0].command === 'termivin hook', settings.hooks);
check('the hook command itself needs no prompt', allow.includes('Bash(termivin hook)') && allow.includes('PowerShell(termivin hook)'));
const nativeOnly = /SendMessage\s+is\s+the\s+only\s+channel/;
const busRefuses = /refuses\s+a\s+message\s+from\s+one\s+Claude\s+Code\s+terminal\s+to\s+another/;
check('both roles: Claude Code agents talk through SendMessage only', nativeOnly.test(templates.MANAGER_ROLE) && nativeOnly.test(templates.WORKER_ROLE) && busRefuses.test(templates.MANAGER_ROLE) && busRefuses.test(templates.WORKER_ROLE));
check('both roles: the bus is how to reach Codex', [templates.MANAGER_ROLE, templates.WORKER_ROLE].every((p) => /Codex/.test(p) && /termivin send <name>/.test(p) && /termivin recv/.test(p)));
check('the manager role covers stop, restart and remove', /termivin stop <worker>/.test(templates.MANAGER_ROLE) && /termivin restart <worker>/.test(templates.MANAGER_ROLE) && /termivin remove <worker>/.test(templates.MANAGER_ROLE));
check('the manager role says earlier workers are its own too', /before you became the manager/.test(templates.MANAGER_ROLE));
check('workers may ask each other directly', /colleagues/.test(templates.WORKER_ROLE) && /whichever session holds that role now/.test(templates.WORKER_ROLE));
const wf = templates.workspaceFiles();
check('a linked folder gets roles, rules and a knowledge base skeleton',
  ['README.md', 'roles/manager.md', 'roles/worker.md', 'claude-settings.json', 'kb/INDEX.md', 'kb/board.md', 'kb/decisions.md', 'kb/handoff.md']
    .every((k) => typeof wf[k] === 'string' && wf[k].length > 20), Object.keys(wf));
check('the worker role says what counts as an approval', /Owner approval via Termivin/.test(templates.WORKER_ROLE));
check('the manager role forbids approving on its own', /cannot approve anything yourself/.test(templates.MANAGER_ROLE));
check('the manager role says who answers a worker on the phone', /Every agent has Remote Control/.test(templates.MANAGER_ROLE) && /Manager only/.test(templates.MANAGER_ROLE) && /owner would be asked twice/.test(templates.MANAGER_ROLE));
check('the worker role says its questions reach the owner', /reaches the owner anyway/.test(templates.WORKER_ROLE));

// --- the manager's commands, over the bus ----------------------------------------

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'termiagent-')));
const userData = path.join(tmp, 'userData');
fs.mkdirSync(userData);
const mk = (...p) => {
  const d = path.join(tmp, ...p);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
let hasGit = true;
try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { hasGit = false; }
const repoA = mk('repo-a');
const repoB = mk('repo-b');
const repoBsub = mk('repo-b', 'packages', 'api');
if (hasGit) execFileSync('git', ['init', '-q', repoB], { stdio: 'ignore' });
const dirs = ['svc-one', 'svc-two', 'svc-three', 'svc-four', 'svc-five'].map((n) => mk(n));

const state = {
  workspaces: [
    {
      id: 'ws1', name: 'Ocean Park', root: null,
      // Remote Control for the manager only: a worker's question is carried
      // by the manager. The default (every agent) is tested further down.
      agentRemote: 'manager',
      terminals: [
        { id: 't1', name: 'Boss', type: 'claude', role: 'manager', cwd: repoA, claudeSessionId: 'sid-1', external: null },
        { id: 't2', name: 'Api', type: 'claude', role: 'worker', cwd: repoB, external: null },
        { id: 't3', name: 'Scratch', type: 'shell', role: null, cwd: repoA, external: null },
      ],
    },
    {
      id: 'ws2', name: 'Riverside', root: null,
      terminals: [{ id: 't9', name: 'Lonely', type: 'claude', role: 'worker', cwd: repoA, external: null }],
    },
  ],
};

const hub = new Hub();
await hub.ready;
const writes = []; // [termId, data] typed into a terminal
const ptys = new Map();
const startPty = (id) => {
  ptys.set(id, { pid: 1000 + ptys.size, write: (data) => writes.push([id, data]) });
  hub.start(id, { cols: 80, rows: 24, pid: 1 });
};
const idle = (id) => hub.setStatus(hub.get(id), 'idle');
const typed = (id) => writes.filter(([t]) => t === id).map(([, d]) => d).join('');

const rendererCalls = [];
let alive = true;
let ta;
const invokeRenderer = async (op, args) => {
  rendererCalls.push([op, args]);
  if (op === 'term.create') {
    const ws = state.workspaces.find((w) => w.id === args.spaceId);
    const id = 'n' + (ws.terminals.length + 1);
    ws.terminals.push({ id, name: args.name, type: args.type, role: args.role, cwd: args.cwd, spawnedBy: args.spawnedBy, external: null });
    ta.setState(state);
    syncRoster();
    startPty(id);
    return { termId: id, name: args.name };
  }
  if (op === 'term.restore') {
    startPty(args.termId);
    return { running: true };
  }
  if (op === 'term.stop') {
    hub.stop(args.termId, { silent: true });
    ptys.delete(args.termId);
    return {};
  }
  if (op === 'term.restart') {
    hub.stop(args.termId, { silent: true });
    startPty(args.termId);
    return { command: 'claude --resume x' };
  }
  if (op === 'term.remove') {
    hub.stop(args.termId, { silent: true });
    ptys.delete(args.termId);
    for (const ws of state.workspaces) ws.terminals = ws.terminals.filter((t) => t.id !== args.termId);
    ta.setState(state);
    syncRoster();
    return { removed: true };
  }
  throw new Error('unknown_op');
};

function syncRoster() {
  bus.setRoster(state.workspaces.flatMap((ws) => ws.terminals.map((t) => (
    { termId: t.id, spaceId: ws.id, spaceName: ws.name, name: t.name, type: t.type, status: 'idle', role: t.role || null }))));
}

bus.start(userData, () => {});
await sleep(200);
const { url } = bus.info();
const native = []; // cross-session messages reported by the agents' hooks
ta = createTermiAgent({
  userData, hub, ptys, invokeRenderer, wsFiles, isAgentAlive: async () => alive, startGraceMs: 0, phoneGraceMs: 1500,
  onNativeMessage: (m) => { native.push(m); bus.recordNative(m); },
});
await ta.ready;
ta.setState(state);
bus.setExtension((req) => ta.handle(req));
syncRoster();
startPty('t1');
idle('t1');

const call = (agent, method, route, body) =>
  fetch(url + route, {
    method,
    headers: {
      authorization: 'Bearer ' + bus.agentToken(agent),
      'x-termivin-agent': agent,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, json: await r.json() }));

check('default role files and rules are written to the app data',
  fs.existsSync(path.join(userData, 'termiagent', 'roles', 'manager.md')) &&
  fs.existsSync(path.join(userData, 'termiagent', 'roles', 'worker.md')) &&
  JSON.parse(fs.readFileSync(path.join(userData, 'termiagent', 'claude-settings.json'), 'utf8')).permissions.ask.length > 0);

// who am I
let r = await call('t1', 'GET', '/context');
check('manager context: role, session name, workers of its own workspace only',
  r.status === 200 && r.json.me.role === 'manager' && r.json.me.session === '[Ocean Park] Boss (manager)' &&
  r.json.workers.length === 1 && r.json.workers[0].session === '[Ocean Park] Api' && r.json.workers[0].status === 'saved', r.json);
check('manager context: spawn allowance', r.json.spawn.opened === 0 && r.json.spawn.free === FREE_SPAWNS, r.json.spawn);
const kb = r.json.kb;
check('an unlinked workspace keeps its knowledge base in the app data',
  kb === path.join(userData, 'termiagent', 'kb', 'ws1') && fs.existsSync(path.join(kb, 'INDEX.md')) && fs.existsSync(path.join(kb, 'handoff.md')), kb);

startPty('t2');
r = await call('t2', 'GET', '/context');
check('worker context names its manager and has no spawn allowance',
  r.json.me.role === 'worker' && r.json.manager.session === '[Ocean Park] Boss (manager)' && r.json.spawn === null, r.json);
r = await call('t3', 'GET', '/workers');
check('any terminal of the workspace can list the workers', r.status === 200 && r.json.workers.length === 1 && r.json.manager.name === 'Boss', r.json);

// only the manager changes things
for (const [route, method] of [['/spawn', 'POST'], ['/wake', 'POST'], ['/approve', 'POST'], ['/allow', 'POST'], ['/approvals', 'GET']]) {
  r = await call('t2', method, route, method === 'POST' ? { cwd: dirs[0], worker: 'Api' } : undefined);
  check(`a worker cannot call ${route}`, r.status === 403, r);
}
r = await call('t3', 'POST', '/spawn', { cwd: dirs[0] });
check('a plain terminal cannot spawn', r.status === 403, r);

// spawn
r = await call('t1', 'POST', '/spawn', {});
check('spawn needs a folder', r.status === 400, r);
r = await call('t1', 'POST', '/spawn', { cwd: 'relative/path' });
check('spawn refuses a relative folder', r.status === 400, r);
r = await call('t1', 'POST', '/spawn', { cwd: path.join(tmp, 'nope') });
check('spawn refuses a folder that does not exist', r.status === 404, r);

hub.stop('t2', { silent: true });
ptys.delete('t2');
r = await call('t1', 'POST', '/spawn', { cwd: hasGit ? repoBsub : repoB });
check('a folder that already has a worker returns that worker — and wakes it' + (hasGit ? ' (subfolder of its repo)' : ''),
  r.status === 200 && r.json.created === false && r.json.woke === true && r.json.worker.name === 'Api', r.json);
check('waking goes through the renderer', rendererCalls.at(-1)[0] === 'term.restore' && rendererCalls.at(-1)[1].termId === 't2', rendererCalls.at(-1));
r = await call('t1', 'POST', '/spawn', { cwd: repoB });
check('asking again for a running worker starts nothing', r.json.created === false && r.json.woke === false, r.json);
check('an existing worker does not count as a spawn', (await call('t1', 'GET', '/context')).json.spawn.opened === 0);

for (let i = 0; i < FREE_SPAWNS; i++) {
  r = await call('t1', 'POST', '/spawn', { cwd: dirs[i] });
  check(`new worker ${i + 1} of ${FREE_SPAWNS} opens without asking`,
    r.status === 200 && r.json.created === true && r.json.worker.name === path.basename(dirs[i]) && r.json.opened === i + 1, r.json);
}
const created = rendererCalls.filter(([op]) => op === 'term.create').at(-1)[1];
check('a spawned worker is a Claude Code worker in auto mode, in its folder, owned by this manager',
  created.type === 'claude' && created.role === 'worker' && created.mode === 'auto' && created.cwd === dirs[FREE_SPAWNS - 1] &&
  created.spaceId === 'ws1' && created.spawnedBy === 't1', created);
r = await call('t1', 'POST', '/spawn', { cwd: dirs[0] });
check('the same folder twice is the same worker', r.json.created === false && r.json.worker.name === 'svc-one', r.json);
check('with different case on a case-blind file system too', ['win32', 'darwin'].includes(process.platform)
  ? (await call('t1', 'POST', '/spawn', { cwd: dirs[0].toUpperCase() })).json.created === false : true);

r = await call('t1', 'POST', '/spawn', { cwd: dirs[3] });
check('one more than the allowance is refused and points at spawn-extra', r.status === 409 && /spawn-extra/.test(r.json.error), r);
check('the refused spawn created nothing', rendererCalls.filter(([op]) => op === 'term.create').length === FREE_SPAWNS);
r = await call('t1', 'POST', '/spawn', { cwd: dirs[3], extra: true, name: 'svc-one' });
check('spawn-extra (approved by the owner) opens it, with a name that is still free',
  r.status === 200 && r.json.created === true && r.json.worker.name === 'svc-one-2' && r.json.opened === FREE_SPAWNS + 1, r.json);
check('the count is kept on disk',
  JSON.parse(fs.readFileSync(path.join(userData, 'termiagent', 'spawn-counts.json'), 'utf8')).t1.n === FREE_SPAWNS + 1);

// the allowance belongs to one conversation of the manager
state.workspaces[0].terminals[0].claudeSessionId = 'sid-2';
ta.setState(state);
r = await call('t1', 'GET', '/context');
check('a new conversation of the manager starts a new allowance', r.json.spawn.opened === 0, r.json.spawn);
r = await call('t1', 'POST', '/spawn', { cwd: dirs[4] });
check('…and may open workers again', r.json.created === true && r.json.opened === 1, r.json);
check('all workers are in the list the manager sees', (await call('t1', 'GET', '/workers')).json.workers.length === 6);

// wake
r = await call('t1', 'POST', '/wake', { worker: 'nobody' });
check('wake: unknown worker', r.status === 404, r);
r = await call('t1', 'POST', '/wake', { worker: 'Lonely' });
check('wake: a worker of another workspace is out of reach', r.status === 404, r);
r = await call('t1', 'POST', '/wake', { worker: '[Ocean Park] Api' });
check('wake: a running worker (by session name) is left alone', r.status === 200 && r.json.woke === false, r.json);
hub.stop('t2', { silent: true });
ptys.delete('t2');
r = await call('t1', 'POST', '/wake', { worker: 'api' });
check('wake: a stopped worker is started', r.status === 200 && r.json.woke === true && ptys.has('t2'), r.json);

// approvals: a worker's question reaches the manager, the answer goes back
r = await call('t1', 'GET', '/approvals');
check('no approvals while nobody waits', r.status === 200 && r.json.approvals.length === 0, r.json);
writes.length = 0;
const menu = [
  '╭──────────────────────────────╮',
  '│ Bash command                 │',
  '│   npm run deploy             │',
  '│ Do you want to proceed?      │',
  '│ ❯ 1. Yes                     │',
  "│   2. Yes, and don't ask again │",
  '│   3. No                      │',
  '╰──────────────────────────────╯',
].join('\r\n') + '\r\n';
hub.data('t2', menu);
await sleep(1100);
check('the manager is told once that a worker waits',
  /^Notice from the Termivin app: worker \[Ocean Park\] Api is waiting for an approval\. Run termivin approvals to see the question\.\r$/.test(typed('t1')), typed('t1'));
check('the notice has nothing a shell would act on', !/[`$;&|<>"']/.test(typed('t1')));
r = await call('t1', 'GET', '/approvals');
const a = r.json.approvals[0];
check('approvals lists the question and its options',
  r.json.approvals.length === 1 && a.worker === 'Api' && /proceed/.test(a.question) && a.options.length === 3, r.json);
check('the worker shows as waiting', (await call('t1', 'GET', '/workers')).json.workers.find((w) => w.name === 'Api').waiting !== null);

r = await call('t1', 'POST', '/approve', { worker: 'Api', option: '1' });
check('approve without quoting the question is refused', r.status === 400, r);
r = await call('t1', 'POST', '/approve', { worker: 'Api', option: '1', prompt: 'Do you want to delete the logs?' });
check('approve with a question that is not on the screen is refused', r.status === 400, r);
r = await call('t1', 'POST', '/approve', { worker: 'Api', option: '9', prompt: a.question });
check('approve with an option that does not exist is refused', r.status === 409 && /no such option/.test(r.json.error), r);
check('nothing was typed into the worker by the refused attempts', typed('t2') === '', typed('t2'));
r = await call('t1', 'POST', '/approve', { worker: 'Lonely', option: '1', prompt: a.question });
check('approve cannot reach another workspace', r.status === 404, r);
r = await call('t1', 'POST', '/approve', { worker: 'Api', option: '1', prompt: '  do you want to PROCEED? ' });
check('approve with the question on screen answers it', r.status === 200 && r.json.answered === 'Yes' && typed('t2').length > 0, [r, typed('t2')]);
r = await call('t1', 'POST', '/approve', { worker: 'Api', option: '1', prompt: a.question });
check('an answered question cannot be answered twice', r.status === 409, r);

// allow: the owner's word, typed into the worker
writes.length = 0;
r = await call('t1', 'POST', '/allow', { worker: 'Api' });
check('allow needs the action spelled out', r.status === 400, r);
hub.data('t2', '\x1b[2J\x1b[Hdone\r\n');
await sleep(900);
idle('t2');
r = await call('t1', 'POST', '/allow', { worker: 'Api', text: 'git push\norigin main' });
await sleep(250);
check('allow types one line that starts with the phrase workers trust',
  r.status === 200 && r.json.state === 'delivered' &&
  typed('t2') === 'Owner approval via Termivin: the owner allows this, once: git push origin main\r', [r.json, typed('t2')]);
writes.length = 0;
hub.data('t2', 'working again\r\n'); // busy
r = await call('t1', 'POST', '/allow', { worker: 'Api', text: 'npm publish' });
check('allow to a busy worker waits', r.json.state === 'queued' && typed('t2') === '', [r.json, typed('t2')]);
idle('t2');
await sleep(300);
check('…and is typed once it is idle', /npm publish\r$/.test(typed('t2')), typed('t2'));
alive = false;
r = await call('t1', 'POST', '/allow', { worker: 'Api', text: 'rm -rf build' });
check('allow types nothing into a terminal whose agent has exited', r.status === 409, r);
alive = true;
hub.exit('t2', 0);
r = await call('t1', 'POST', '/allow', { worker: 'Api', text: 'x' });
check('allow to a stopped worker is refused', r.status === 409 && /wake/.test(r.json.error), r);

// --- Remote Control for every agent: the owner answers on the phone -------------------

const wsOne = state.workspaces[0];
const apiT = wsOne.terminals.find((t) => t.id === 't2');
startPty('t2'); // the worker runs again
idle('t2');
r = await call('t1', 'GET', '/context');
check('manager only: the context says so, and the worker is not on the phone',
  r.json.workspace.remote === 'manager' && r.json.me.remote === true && r.json.workers.find((w) => w.name === 'Api').remote === false, r.json);
delete wsOne.agentRemote; // the default: every agent
ta.setState(state);
r = await call('t1', 'GET', '/context');
check('every agent: the context says so, and the worker is on the phone',
  r.json.workspace.remote === 'all' && r.json.workers.find((w) => w.name === 'Api').remote === true, r.json);
r = await call('t1', 'GET', '/workers');
check('termivin workers carries the setting too', r.json.remote === 'all' && r.json.workers.find((w) => w.name === 'Api').remote === true, r.json);

const question = (cmd, ask = 'Do you want to proceed?') => '\x1b[2J\x1b[H' + [
  '╭──────────────────────────────╮',
  '│ Bash command                 │',
  `│   ${cmd.padEnd(27)}│`,
  `│ ${ask.padEnd(29)}│`,
  '│ ❯ 1. Yes                     │',
  '│   2. No                      │',
  '╰──────────────────────────────╯',
].join('\r\n') + '\r\n';
idle('t1');
await sleep(300);
writes.length = 0;
hub.data('t2', question('npm run build'));
await sleep(1100);
check('a worker on the phone: its question is not carried to the manager', typed('t1') === '', typed('t1'));
r = await call('t1', 'GET', '/approvals');
check('…but termivin approvals still lists it', r.json.approvals.length === 1 && r.json.approvals[0].worker === 'Api', r.json);
r = await call('t1', 'GET', '/workers');
check('…and the worker shows as waiting, on the phone', (() => { const w = r.json.workers.find((x) => x.name === 'Api'); return w.waiting !== null && w.remote === true; })(), r.json);
await sleep(1900);
check('a question still open after the grace time reaches the manager after all',
  /^Notice from the Termivin app: worker \[Ocean Park\] Api has been waiting for an approval for 1 minute\. The owner can answer it in the Claude app, in that session\. Run termivin approvals to see the question\.\r$/.test(typed('t1')), typed('t1'));
check('the late notice has nothing a shell would act on', !/[`$;&|<>"']/.test(typed('t1')));
await sleep(1800);
check('…once', (typed('t1').match(/Notice from/g) || []).length === 1, typed('t1'));

writes.length = 0;
hub.data('t2', question('npm test'));
await sleep(1100);
hub.data('t2', '\x1b[2J\x1b[Hrunning the tests\r\n'); // the owner answered on the phone
await sleep(2400);
check('a question the owner answered in time never reaches the manager', typed('t1') === '', typed('t1'));

writes.length = 0;
hub.data('t2', question('C:\\new\\repo', 'Do you trust this folder?'));
await sleep(1100);
check('the "trust this folder" question is carried at once: it comes before Remote Control',
  /^Notice from the Termivin app: worker \[Ocean Park\] Api is waiting for an approval\. Run termivin approvals/.test(typed('t1')), typed('t1'));

// what the agent was started with counts while it runs, not the setting
writes.length = 0;
apiT.agentRemote = false; // started before the owner switched to "every agent"
ta.setState(state);
hub.data('t2', question('npm run lint'));
await sleep(1100);
check('a worker started without Remote Control is still carried by the manager',
  /is waiting for an approval\. Run termivin approvals/.test(typed('t1')), typed('t1'));
r = await call('t1', 'GET', '/workers');
check('…and is shown as not on the phone', r.json.workers.find((w) => w.name === 'Api').remote === false, r.json);
delete apiT.agentRemote;
wsOne.agentRemote = 'manager';
ta.setState(state);
hub.exit('t2', 0); // as the sections below expect it: stopped
writes.length = 0;

// --- launch info: where a role's files come from -----------------------------------

let info = ta.launchInfo({ spaceId: 'ws1', role: 'worker' });
check('unlinked workspace: role file and rules from the app data',
  info.roleFile === path.join(userData, 'termiagent', 'roles', 'worker.md') &&
  info.settingsFile === path.join(userData, 'termiagent', 'claude-settings.json') && info.addDirs[0] === kb, info);
fs.writeFileSync(path.join(kb, 'decisions.md'), '# Decisions\n\n2026-12-15: use Postgres.\n');
const moved = ta.appKbFiles('ws1');
check('the knowledge base written before linking can move into the folder', /use Postgres/.test(moved['kb/decisions.md'] || ''), Object.keys(moved));
wsFiles.scaffold(repoA, { id: 'ocean-1234', name: 'Ocean Park', files: { ...templates.workspaceFiles(), ...moved } });
state.workspaces[0].root = repoA;
ta.setState(state);
info = ta.launchInfo({ spaceId: 'ws1', role: 'manager' });
check('linked workspace: role file, rules and knowledge base from the folder',
  info.roleFile === path.join(repoA, '.termivin', 'roles', 'manager.md') &&
  info.settingsFile === path.join(repoA, '.termivin', 'claude-settings.json') &&
  info.kbDir === path.join(repoA, '.termivin', 'kb'), info);
check('…with what the agents had written', /use Postgres/.test(fs.readFileSync(path.join(repoA, '.termivin', 'kb', 'decisions.md'), 'utf8')));
fs.rmSync(path.join(repoA, '.termivin', 'roles', 'manager.md'));
check('a role file missing from the folder falls back to the app\'s',
  ta.launchInfo({ spaceId: 'ws1', role: 'manager' }).roleFile === path.join(userData, 'termiagent', 'roles', 'manager.md'));
check('a workspace main has not saved yet still gets its files',
  ta.launchInfo({ spaceId: 'ws-new', role: 'worker', root: null }).kbDir === path.join(userData, 'termiagent', 'kb', 'ws-new'));
check('the context reports the folder\'s knowledge base', (await call('t1', 'GET', '/context')).json.kb === path.join(repoA, '.termivin', 'kb'));

// --- the manager's authority over the workers --------------------------------------

const ws1 = state.workspaces[0];
const lastOp = () => rendererCalls.at(-1);
if (!hub.get('t2') || !hub.get('t2').running) startPty('t2');
r = await call('t1', 'POST', '/stop', { worker: 'Api' });
check('the manager can stop a worker', r.status === 200 && r.json.stopped === true && lastOp()[0] === 'term.stop' && lastOp()[1].termId === 't2', r);
r = await call('t1', 'POST', '/stop', { worker: 'Api' });
check('stopping a worker that is not running changes nothing', r.status === 200 && r.json.stopped === false && lastOp()[0] === 'term.stop', r);
r = await call('t1', 'POST', '/restart', { worker: 'Api' });
check('restarting a stopped worker starts it', r.status === 200 && r.json.restarted === true && lastOp()[0] === 'term.restore', [r, lastOp()]);
r = await call('t1', 'POST', '/restart', { worker: '[Ocean Park] Api' });
check('restarting a running worker restarts it in place (by session name too)', r.status === 200 && lastOp()[0] === 'term.restart' && lastOp()[1].termId === 't2', [r, lastOp()]);
r = await call('t2', 'POST', '/stop', { worker: 'Api' });
check('a worker cannot stop a worker', r.status === 403, r);
r = await call('t3', 'POST', '/restart', { worker: 'Api' });
check('a plain terminal cannot restart a worker', r.status === 403, r);
r = await call('t1', 'POST', '/stop', { worker: 'Lonely' });
check('a manager has no say over another workspace\'s workers', r.status === 404, r);
r = await call('t1', 'POST', '/remove', { worker: 'Boss' });
check('the manager itself is not a worker to remove', r.status === 404, r);
r = await call('t1', 'POST', '/remove', { worker: 'Scratch' });
check('a terminal without a role is not the manager\'s to remove', r.status === 404, r);

// a manager appointed later has the same authority over the workers that were there
const boss = ws1.terminals.find((t) => t.id === 't1');
const before = ws1.terminals.filter((t) => t.role === 'worker').map((t) => t.name);
const opened = ws1.terminals.find((t) => t.role === 'worker' && t.spawnedBy === 't1');
boss.role = null;
ws1.terminals.push({ id: 'm2', name: 'Chief', type: 'claude', role: 'manager', cwd: repoA, claudeSessionId: 'sid-m2', external: null });
ta.setState(state);
syncRoster();
startPty('m2');
idle('m2');
r = await call('m2', 'GET', '/workers');
check('a manager appointed later sees every worker that was there before it',
  r.status === 200 && r.json.manager.name === 'Chief' && before.length >= 2 && before.every((n) => r.json.workers.some((w) => w.name === n)), [before, r.json]);
r = await call('m2', 'POST', '/stop', { worker: 'Api' });
check('…and manages them', r.status === 200 && r.json.stopped === true, r);
r = await call('m2', 'POST', '/wake', { worker: opened.name });
check('…including the ones the previous manager opened', !!opened && r.status === 200, [opened, r]);
r = await call('m2', 'GET', '/context');
check('the new manager starts its own count of new workers', r.status === 200 && r.json.spawn.opened === 0 && r.json.spawn.free === FREE_SPAWNS, r.json.spawn);
r = await call('t1', 'POST', '/stop', { worker: opened.name });
check('the former manager has no authority any more', r.status === 403, r);
r = await call('t2', 'GET', '/context');
check('workers are told who the manager is now', r.status === 200 && r.json.manager.name === 'Chief' && r.json.manager.session === '[Ocean Park] Chief (manager)', r.json.manager);
ws1.terminals = ws1.terminals.filter((t) => t.id !== 'm2');
boss.role = 'manager';
hub.stop('m2', { silent: true });
ptys.delete('m2');
ta.setState(state);
syncRoster();

// removing a worker (the CLI command sits behind an "ask" rule: the owner said yes)
const victim = ws1.terminals.filter((t) => t.role === 'worker' && t.id !== 't2' && t.id !== 'n4' && t.name !== 'svc-one').at(-1);
r = await call('t2', 'POST', '/remove', { worker: victim.name });
check('a worker cannot remove a worker', r.status === 403, r);
r = await call('t1', 'POST', '/remove', { worker: victim.name });
check('the manager removes a worker', r.status === 200 && r.json.removed.name === victim.name && lastOp()[0] === 'term.remove' && lastOp()[1].termId === victim.id, r);
r = await call('t1', 'GET', '/workers');
check('the removed worker is gone from the workspace', !r.json.workers.some((w) => w.name === victim.name) && r.json.workers.some((w) => w.name === 'Api'), r.json.workers.map((w) => w.name));
check('its folder is untouched', fs.existsSync(victim.cwd));

// --- agents talk through Claude Code, not the bus -----------------------------------

r = await call('t2', 'POST', '/native-msg', { to: '[Ocean Park] Boss (manager)', summary: 'Done: the endpoint is live' });
check('a worker\'s hook reports its message to the manager', r.status === 200 && r.json.known === true && native.at(-1).from === 't2' && native.at(-1).to === 't1', [r, native.at(-1)]);
let st = bus.stats();
check('it is in the activity the dashboard reads',
  st.recent.at(-1).kind === 'native' && st.recent.at(-1).fromName === 'Api' && st.recent.at(-1).toName === 'Boss' && /endpoint is live/.test(st.recent.at(-1).subject), st.recent.at(-1));
check('and counts as traffic between the two', st.links.some((l) => l.from === 't2' && l.to === 't1' && l.count >= 1), st.links);
r = await call('t2', 'POST', '/native-msg', { to: '[ocean park] svc-one', summary: 'which port?' });
check('worker to worker is reported the same way', r.status === 200 && r.json.known === true && ws1.terminals.find((t) => t.id === native.at(-1).to).name === 'svc-one', [r, native.at(-1)]);
r = await call('t1', 'POST', '/native-msg', { to: 'Some-Other-Session', summary: 'hello' });
st = bus.stats();
check('a message to a session outside Termivin is listed, without a line on the map',
  r.status === 200 && r.json.known === false && st.recent.at(-1).to === null && st.recent.at(-1).toName === 'Some-Other-Session', st.recent.at(-1));
r = await call('t3', 'POST', '/native-msg', { to: '[Ocean Park] Boss (manager)', summary: 'x' });
check('a terminal without a role reports nothing', r.status === 403, r);
r = await call('t2', 'POST', '/native-msg', {});
check('a report without a recipient is refused', r.status === 400, r);

// The bus is for Codex and other agents, and for Claude Code talking with them.
ws1.terminals.push({ id: 'p2', name: 'Codex', type: 'codex', role: null, cwd: repoA, external: null });
ta.setState(state);
syncRoster();
const pending = (id) => bus.pendingCount(id);
r = await call('t2', 'POST', '/publish', { to: 'Boss', body: 'hi' });
check('bus mail from one Claude Code terminal to another is refused, with where to go', r.status === 409 && /SendMessage/.test(r.json.error) && /Boss/.test(r.json.error), r);
check('…and nothing is queued', pending('t1') === 0, pending('t1'));
r = await call('t1', 'POST', '/publish', { to: 'Api', body: 'task' });
check('the same in the other direction (manager to worker)', r.status === 409 && pending('t2') === 0, r);
r = await call('t2', 'POST', '/publish', { to: 'Codex', body: 'what does the parser return?', kind: 'ask' });
check('Claude Code to Codex goes over the bus', r.status === 200 && pending('p2') === 1, [r, pending('p2')]);
r = await call('p2', 'POST', '/publish', { to: 'Api', body: 'a list of tokens' });
check('Codex to Claude Code goes over the bus', r.status === 200 && pending('t2') === 1, [r, pending('t2')]);
r = await call('t2', 'GET', '/recv?wait=0');
check('a Claude Code TermiAgent reads its bus mail', r.status === 200 && r.json.messages.length === 1 && /list of tokens/.test(r.json.messages[0].body), r);
r = await call('t2', 'POST', '/register', { role: 'backend' });
check('…and may register on the bus', r.status === 200, r);
r = await call('p2', 'POST', '/publish', { to: 'Boss', body: 'done' });
check('Codex reaches the manager', r.status === 200 && pending('t1') === 1, [r, pending('t1')]);
const p2Before = pending('p2');
const t3Before = pending('t3');
const t1Before = pending('t1');
r = await call('t2', 'POST', '/publish', { to: '@all', body: 'anyone not Claude?' });
check('a broadcast from Claude Code reaches the other kinds of terminal and skips Claude Code',
  r.status === 200 && pending('p2') === p2Before + 1 && pending('t3') === t3Before + 1 && pending('t1') === t1Before, [r, pending('p2'), pending('t3'), pending('t1')]);
const t2Before = pending('t2');
r = await call('p2', 'POST', '/publish', { to: '@all', body: 'codex to everyone' });
check('a broadcast from Codex reaches Claude Code too', r.status === 200 && pending('t1') === t1Before + 1 && pending('t2') === t2Before + 1, [r, pending('t1'), pending('t2')]);
ws1.terminals = ws1.terminals.filter((t) => t.id !== 'p2');
ta.setState(state);
syncRoster();
r = await call('t1', 'POST', '/publish', { to: '@all', body: 'only claude left' });
check('a Claude Code broadcast with only shells and Claude Code around reaches the shells', r.status === 200 && pending('t3') === t3Before + 3, [r, pending('t3')]);

// --- the CLI the agents run -----------------------------------------------------------

const cli = (agent, args) => new Promise((resolve) => {
  execFile(process.execPath, [CLI, ...args], {
    env: { ...process.env, TERMIVIN_URL: url, TERMIVIN_TOKEN: bus.agentToken(agent), TERMIVIN_AGENT: agent },
    cwd: repoA,
  }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: String(stdout), err: String(stderr) }));
});

let c = await cli('t1', ['context']);
check('termivin context (manager) says who it is and lists the workers by session name',
  c.code === 0 && /You are the manager "Boss" of the Termivin workspace "Ocean Park"/.test(c.out) &&
  /Your session name: \[Ocean Park\] Boss \(manager\)/.test(c.out) && /\[Ocean Park\] svc-one/.test(c.out) && /Knowledge base: /.test(c.out), c);
check('…and says who answers a worker\'s question', /Remote Control: manager only\. A worker's permission question comes to you/.test(c.out), c.out);
c = await cli('n4', ['context']);
check('termivin context (worker) names the manager to report to', c.code === 0 && /You are the worker/.test(c.out) && /manager's session name: \[Ocean Park\] Boss \(manager\)/.test(c.out), c);
c = await cli('t3', ['context']);
check('termivin context in a plain terminal says it has no role', c.code === 0 && /no TermiAgent role/.test(c.out), c);
c = await cli('t1', ['workers']);
check('termivin workers shows folder and state', c.code === 0 && /folder: /.test(c.out) && /state: {2}(not running|stopped|idle|working)/.test(c.out), c);
c = await cli('t1', ['spawn']);
check('termivin spawn without a folder prints its usage', c.code === 1 && /Usage: termivin spawn --cwd/.test(c.err), c);
c = await cli('t1', ['spawn', '--cwd', '.']);
check('termivin spawn resolves a relative folder against where it runs — here the manager\'s own repo has no worker yet',
  c.code !== 0 ? /spawn-extra/.test(c.err + c.out) : /worker/.test(c.out), c);
c = await cli('t2', ['wake', 'Api']);
check('termivin wake from a worker fails with the reason', c.code !== 0 && /only the workspace manager/.test(c.err + c.out), c);
c = await cli('t1', ['approvals']);
check('termivin approvals with nothing waiting', c.code === 0 && /No worker is waiting/.test(c.out), c);
c = await cli('t1', ['approve', 'Api']);
check('termivin approve without an option prints its usage', c.code === 1 && /Usage: termivin approve/.test(c.err), c);
c = await cli('t1', ['--help']);
check('termivin --help lists the TermiAgent commands', /spawn-extra/.test(c.out) && /approvals/.test(c.out), c.out.slice(0, 200));

c = await cli('t1', ['stop']);
check('termivin stop without a worker prints its usage', c.code === 1 && /Usage: termivin stop <worker>/.test(c.err), c);
if (!hub.get('t2') || !hub.get('t2').running) startPty('t2');
c = await cli('t1', ['stop', 'Api']);
check('termivin stop says the conversation is kept', c.code === 0 && /Stopped \[Ocean Park\] Api/.test(c.out) && /termivin wake Api/.test(c.out), c);
c = await cli('t1', ['restart', 'Api']);
check('termivin restart', c.code === 0 && /Restarting \[Ocean Park\] Api/.test(c.out), c);
c = await cli('t2', ['remove', 'Api']);
check('termivin remove from a worker fails with the reason', c.code !== 0 && /only the workspace manager/.test(c.err + c.out), c);
c = await cli('t1', ['--help']);
check('termivin --help lists stop, restart and remove', /stop <worker>/.test(c.out) && /restart <worker>/.test(c.out) && /remove <worker>/.test(c.out), c.out.slice(0, 200));

// the PostToolUse hook: JSON on stdin, silent, never fails
const cliIn = (agent, args, input, env = null) => new Promise((resolve) => {
  const p = execFile(process.execPath, [CLI, ...args], {
    env: env || { ...process.env, TERMIVIN_URL: url, TERMIVIN_TOKEN: bus.agentToken(agent), TERMIVIN_AGENT: agent },
    cwd: repoA,
  }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: String(stdout), err: String(stderr) }));
  p.stdin.end(input);
});
let seen = native.length;
c = await cliIn('t2', ['hook'], JSON.stringify({
  hook_event_name: 'PostToolUse', tool_name: 'SendMessage', session_id: 's', cwd: repoB,
  tool_input: { to: '[Ocean Park] Boss (manager)', message: '\nReport: tests are green\nsecond line with details' },
}));
check('termivin hook reports a SendMessage call and prints nothing',
  c.code === 0 && c.out === '' && c.err === '' && native.length === seen + 1 && native.at(-1).from === 't2' && native.at(-1).to === 't1', [c, native.at(-1)]);
check('…with the first line as the summary', native.at(-1).subject === 'Report: tests are green', native.at(-1));
seen = native.length;
c = await cliIn('t2', ['hook'], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }));
check('termivin hook ignores other tools', c.code === 0 && c.out === '' && native.length === seen, c);
c = await cliIn('t2', ['hook'], 'this is not json');
check('termivin hook swallows garbage', c.code === 0 && c.out === '' && c.err === '' && native.length === seen, c);
const bare = { ...process.env };
for (const k of Object.keys(bare)) if (/^TERMIVIN_/.test(k)) delete bare[k];
c = await cliIn('t2', ['hook'], JSON.stringify({ tool_name: 'SendMessage', tool_input: { to: 'x', message: 'y' } }), bare);
check('termivin hook outside Termivin is silent and succeeds', c.code === 0 && c.out === '' && c.err === '', c);

ta.stop();
bus.stop();
for (const id of [...hub.sessions.keys()]) hub.stop(id, { silent: true });
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\nTERMIAGENT: ${fails} FAILURE(S)` : '\nTERMIAGENT: ALL PASSED');
process.exit(fails ? 1 : 0);
