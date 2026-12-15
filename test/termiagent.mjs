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

check('session name joins workspace and terminal', L.sessionName('Ocean Park', 'TermiFast') === 'Ocean-Park-TermiFast', L.sessionName('Ocean Park', 'TermiFast'));
check('session name keeps Vietnamese letters, drops what a shell would trip on',
  L.sessionName('Lạc Quant', 'Thợ "API" $1') === 'Lạc-Quant-Thợ-API-1', L.sessionName('Lạc Quant', 'Thợ "API" $1'));
check('session name is bounded', L.sessionName('w'.repeat(80), 't'.repeat(80)).length <= 60);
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
  worker === "claude --model opus --permission-mode auto --add-dir 'C:\\repo\\.termivin\\kb' " +
    "--append-system-prompt-file 'C:\\data\\roles\\worker.md' --settings 'C:\\data\\claude-settings.json' --name 'Ocean-TermiFast'", worker);
check('a worker never gets Remote Control', !/remote-control/.test(worker));
const manager = L.withRoleFlags('claude --continue', {
  role: 'manager', name: 'Ocean-Boss', roleFile: '/d/roles/manager.md', settingsFile: '/d/s.json', addDirs: ['/d/kb'], shell: '/bin/bash',
});
check('a manager also gets Remote Control under its session name', manager.endsWith("--name 'Ocean-Boss' --remote-control 'Ocean-Boss'"), manager);
check('the variadic --add-dir is closed by another flag before the name', /--add-dir '\/d\/kb' --append-system-prompt-file/.test(manager), manager);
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
const wf = templates.workspaceFiles();
check('a linked folder gets roles, rules and a knowledge base skeleton',
  ['README.md', 'roles/manager.md', 'roles/worker.md', 'claude-settings.json', 'kb/INDEX.md', 'kb/board.md', 'kb/decisions.md', 'kb/handoff.md']
    .every((k) => typeof wf[k] === 'string' && wf[k].length > 20), Object.keys(wf));
check('the worker role says what counts as an approval', /Owner approval via Termivin/.test(templates.WORKER_ROLE));
check('the manager role forbids approving on its own', /cannot approve anything yourself/.test(templates.MANAGER_ROLE));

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
  throw new Error('unknown_op');
};

function syncRoster() {
  bus.setRoster(state.workspaces.flatMap((ws) => ws.terminals.map((t) => (
    { termId: t.id, spaceId: ws.id, spaceName: ws.name, name: t.name, type: t.type, status: 'idle' }))));
}

bus.start(userData, () => {});
await sleep(200);
const { url } = bus.info();
ta = createTermiAgent({ userData, hub, ptys, invokeRenderer, wsFiles, isAgentAlive: async () => alive, startGraceMs: 0 });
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
  r.status === 200 && r.json.me.role === 'manager' && r.json.me.session === 'Ocean-Park-Boss' &&
  r.json.workers.length === 1 && r.json.workers[0].session === 'Ocean-Park-Api' && r.json.workers[0].status === 'saved', r.json);
check('manager context: spawn allowance', r.json.spawn.opened === 0 && r.json.spawn.free === FREE_SPAWNS, r.json.spawn);
const kb = r.json.kb;
check('an unlinked workspace keeps its knowledge base in the app data',
  kb === path.join(userData, 'termiagent', 'kb', 'ws1') && fs.existsSync(path.join(kb, 'INDEX.md')) && fs.existsSync(path.join(kb, 'handoff.md')), kb);

startPty('t2');
r = await call('t2', 'GET', '/context');
check('worker context names its manager and has no spawn allowance',
  r.json.me.role === 'worker' && r.json.manager.session === 'Ocean-Park-Boss' && r.json.spawn === null, r.json);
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
r = await call('t1', 'POST', '/wake', { worker: 'Ocean-Park-Api' });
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
  /^Notice from the Termivin app: worker Ocean-Park-Api is waiting for an approval\. Run termivin approvals to see the question\.\r$/.test(typed('t1')), typed('t1'));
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
  /Your session name: Ocean-Park-Boss/.test(c.out) && /Ocean-Park-svc-one/.test(c.out) && /Knowledge base: /.test(c.out), c);
c = await cli('n4', ['context']);
check('termivin context (worker) names the manager to report to', c.code === 0 && /You are the worker/.test(c.out) && /manager's session name: Ocean-Park-Boss/.test(c.out), c);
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

ta.stop();
bus.stop();
for (const id of [...hub.sessions.keys()]) hub.stop(id, { silent: true });
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\nTERMIAGENT: ${fails} FAILURE(S)` : '\nTERMIAGENT: ALL PASSED');
process.exit(fails ? 1 : 0);
