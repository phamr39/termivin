// Sleeping terminals: src/renderer/sleep.js (who comes back on start, who
// falls asleep, who wakes) and src/term-probe.js (is a shell still running a
// command, which Claude Code session does a terminal run). Both are driven
// with fakes — no Electron, DOM, xterm or real processes needed.
//
// Run with: node test/sleep.mjs

import { fileURLToPath, pathToFileURL } from 'url';
import { createRequire } from 'module';
import path from 'path';
import fs from 'fs';
import os from 'os';

// presets.js (imported through term-manager.js) reads window.termivin at load.
globalThis.window = globalThis.window || {
  termivin: { platform: 'linux', homedir: '/home/test', saveState: () => true, ptyWrite: () => {} },
};

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const Sleep = await import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'sleep.js')).href);
const require = createRequire(import.meta.url);
const { TermProbe, sessionTranscriptExists } = require(path.join(ROOT, 'src', 'term-probe.js'));

let fails = 0;
const check = (name, cond, detail) => {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (cond ? '' : '  → ' + JSON.stringify(detail)));
  if (!cond) fails++;
};

const MIN = 60 * 1000;

// --- sleep.js against a fake world -------------------------------------------

let clock;
let terms; // id -> { meta, rt: { running, status, lastActivity, peeked } }
let probeCalls;
let probeAnswer;
let slept;
let spawned;
let state;

function term(id, meta = {}, rt = {}) {
  terms.set(id, {
    meta: { id, name: id, type: 'claude', minimized: true, autoRestore: true, external: null, ...meta },
    rt: { running: true, status: 'idle', lastActivity: clock - 40 * MIN, peeked: false, ...rt },
  });
}

function reset() {
  clock = 1_800_000_000_000;
  terms = new Map();
  probeCalls = [];
  probeAnswer = {};
  slept = [];
  spawned = [];
  state = { sleepAfterMin: 30, workspaces: [{ id: 'ws1', terminals: [] }] };
  Sleep.__resetForTests();
  Sleep.__setDepsForTests({
    getState: () => {
      state.workspaces[0].terminals = [...terms.values()].map((t) => t.meta);
      return state;
    },
    findTerminal: (id) => (terms.has(id) ? { ws: state.workspaces[0], meta: terms.get(id).meta } : null),
    getStatus: (id) => {
      const t = terms.get(id);
      if (!t || !t.rt) return 'saved';
      return t.rt.running ? t.rt.status : 'exited';
    },
    isRunning: (id) => !!(terms.get(id) && terms.get(id).rt && terms.get(id).rt.running),
    lastActivityAt: (id) => (terms.get(id) && terms.get(id).rt ? terms.get(id).rt.lastActivity : 0),
    isPeeked: (id) => !!(terms.get(id) && terms.get(id).rt && terms.get(id).rt.peeked),
    probe: async (list) => {
      probeCalls.push(list);
      return typeof probeAnswer === 'function' ? probeAnswer(list) : probeAnswer;
    },
    saveState: () => {},
    sleep: (id) => {
      const t = terms.get(id);
      if (!t || !t.rt || !t.rt.running) return false;
      t.rt = null; // pane disposed, status back to "saved"
      slept.push(id);
      return true;
    },
    spawn: async (meta) => {
      spawned.push(meta.id);
      terms.get(meta.id).rt = { running: true, status: 'working', lastActivity: clock, peeked: false };
    },
    now: () => clock,
  });
}

// who comes back with the workspace — by default nobody (press Resume)
reset();
check('auto-start is off by default', !Sleep.startsOnOpen());
check('…so not even an on-screen terminal starts with its workspace', !Sleep.restoresWithWorkspace({ minimized: false }));
check('…nor a "Keep awake" one', !Sleep.restoresWithWorkspace({ minimized: true, keepAwake: true }));
state.autoStartOnOpen = true;
check('auto-start on: on-screen terminal restores with its workspace', Sleep.restoresWithWorkspace({ minimized: false }));
check('minimized terminal stays asleep on start', !Sleep.restoresWithWorkspace({ minimized: true }));
check('"Keep awake" terminal restores even when minimized', Sleep.restoresWithWorkspace({ minimized: true, keepAwake: true }));
check('Auto-listen agent restores even when minimized', Sleep.restoresWithWorkspace({ minimized: true, autoListen: true }));

// isAsleep
reset();
term('a', {}, null);
terms.get('a').rt = null;
check('minimized + not started = asleep', Sleep.isAsleep(terms.get('a').meta));
check('not minimized = not "asleep" (just not running)', !Sleep.isAsleep({ ...terms.get('a').meta, minimized: false }));
check('auto-restore off = not asleep (it would not wake by itself)', !Sleep.isAsleep({ ...terms.get('a').meta, autoRestore: false }));
term('b');
check('running = not asleep', !Sleep.isAsleep(terms.get('b').meta));

// the basic case: a finished, minimized Claude terminal, quiet for 40 min
reset();
term('c1');
probeAnswer = { c1: { session: { id: '11111111-2222-4333-8444-555555555555', status: 'idle' } } };
let r = await Sleep.tick();
check('finished minimized agent quiet for 40 min falls asleep', r.join() === 'c1' && slept.join() === 'c1', { r, slept });
check('its Claude session is remembered for the resume', terms.get('c1').meta.claudeSessionId === '11111111-2222-4333-8444-555555555555');
check('a Claude terminal is probed for its session only (no shell check)', probeCalls[0][0].claude === true && probeCalls[0][0].shell === false, probeCalls);

// not long enough yet
reset();
term('c2', {}, { lastActivity: clock - 10 * MIN });
r = await Sleep.tick();
check('quiet for 10 min of 30: keeps running', !r.length);

// the clock starts at minimize, not at the last output
reset();
term('c3', {}, { lastActivity: clock - 120 * MIN });
Sleep.noteMinimized('c3');
clock += 5 * MIN;
r = await Sleep.tick();
check('just minimized (5 min ago) after a long quiet: keeps running', !r.length);
clock += 26 * MIN;
r = await Sleep.tick();
check('…and falls asleep 30 min after it was minimized', r.join() === 'c3', r);

// still working / waiting for the user
reset();
term('w', {}, { status: 'working' });
term('ap', {}, { status: 'approval' });
r = await Sleep.tick();
check('a working terminal never sleeps', !slept.includes('w'));
check('a terminal waiting at an approval never sleeps', !slept.includes('ap'));

// opted out
reset();
term('k', { keepAwake: true });
term('al', { autoListen: true });
term('na', { autoRestore: false });
term('os', { minimized: false });
term('pk', {}, { peeked: true });
term('ext', { external: { hwnd: 1 } });
r = await Sleep.tick();
check('"Keep awake", Auto-listen, no-auto-restore, on-screen, peeked and external terminals never sleep', !r.length, r);
check('on-screen Claude terminals still get their session remembered',
  probeCalls.length === 1 && probeCalls[0].some((p) => p.termId === 'os' && p.claude), probeCalls);

// Claude Code's own registry says busy (a tool without a spinner, a background task)
reset();
term('cb');
probeAnswer = { cb: { session: { id: '11111111-2222-4333-8444-555555555555', status: 'busy' } } };
r = await Sleep.tick();
check('Claude reporting itself busy keeps running even with a quiet screen', !r.length);

// no registry entry: the screen decides
reset();
term('cn');
probeAnswer = { cn: { session: null } };
r = await Sleep.tick();
check('Claude without a registry entry: idle screen is enough', r.join() === 'cn', r);

// shells: only when no command is running
for (const [busy, expect, label] of [
  [true, false, 'a shell running a command (dev server, build) keeps running'],
  [null, false, 'a shell whose state could not be told keeps running'],
  [undefined, false, 'a shell missing from the probe answer keeps running'],
  [false, true, 'an idle shell at its prompt falls asleep'],
]) {
  reset();
  term('sh', { type: 'shell' });
  probeAnswer = { sh: busy === undefined ? {} : { busy } };
  r = await Sleep.tick();
  check(label, (r.join() === 'sh') === expect, { r, probeCalls });
}
reset();
term('cu', { type: 'custom' });
probeAnswer = { cu: { busy: true } };
r = await Sleep.tick();
check('a custom-command terminal is judged like a shell (its command still runs)',
  !r.length && probeCalls[0][0].shell === true, probeCalls);

// a codex terminal: screen only, nothing to ask the main process
reset();
term('cx', { type: 'codex' });
r = await Sleep.tick();
check('an idle Codex terminal falls asleep without a probe', r.join() === 'cx' && probeCalls.length === 0, { r, probeCalls });

// probe failure
reset();
term('sh2', { type: 'shell' });
probeAnswer = () => { throw new Error('boom'); };
r = await Sleep.tick();
check('a failed probe never puts a shell to sleep', !r.length);

// turned off
reset();
state.sleepAfterMin = 0;
term('off');
r = await Sleep.tick();
check('sleep after 0 minutes = never', !r.length);
check('…but sessions are still remembered', probeCalls.length === 1);

// activity during the probe
reset();
term('race', { type: 'shell' });
probeAnswer = (list) => {
  terms.get('race').rt.lastActivity = clock; // the user typed while we asked
  return { race: { busy: false } };
};
r = await Sleep.tick();
check('activity while the probe runs cancels the sleep', !r.length);

// waking
reset();
term('z', {}, null);
terms.get('z').rt = null;
check('wake starts a sleeping terminal', (await Sleep.wake('z')) === true && spawned.join() === 'z');
check('wake on a running terminal does nothing', (await Sleep.wake('z')) === false && spawned.length === 1);
term('z2', { autoRestore: false }, null);
terms.get('z2').rt = null;
check('a terminal with auto-restore off is not started by opening it', (await Sleep.wake('z2')) === false);
check('wake on an unknown terminal does nothing', (await Sleep.wake('nope')) === false);

// opening a terminal starts it only with auto-start on; a phone message (wake) always does
reset();
term('o', {}, null);
terms.get('o').rt = null;
check('auto-start off: opening a terminal does not start it', (await Sleep.wakeOnOpen('o')) === false && !spawned.length);
state.autoStartOnOpen = true;
check('auto-start on: opening a terminal starts it', (await Sleep.wakeOnOpen('o')) === true && spawned.join() === 'o');
reset();
term('p', {}, null);
terms.get('p').rt = null;
check('a phone message starts a terminal even with auto-start off', (await Sleep.wake('p')) === true && spawned.join() === 'p');

// a workspace's manager agent is the exception: always running, whatever the setting
reset();
check('auto-start off: a manager still restores with its workspace', Sleep.restoresWithWorkspace({ role: 'manager', minimized: true }));
check('…a worker does not', !Sleep.restoresWithWorkspace({ role: 'worker', minimized: false }));
check('a manager never sleeps', Sleep.keepsAwake({ role: 'manager' }) && !Sleep.keepsAwake({ role: 'worker' }));
check('an attached external window is never a manager', !Sleep.isManager({ role: 'manager', external: { pid: 1 } }));
term('mgr', { role: 'manager' }, null);
term('mgr2', { role: 'manager', autoRestore: false }, null);
term('mgr3', { role: 'manager' }, { running: false }); // stopped by the owner this run: "exited"
term('wrk', { role: 'worker' }, null);
term('plain', {}, null);
term('mgrUp', { role: 'manager' });
for (const id of ['mgr', 'mgr2', 'wrk', 'plain']) terms.get(id).rt = null;
const startedManagers = await Sleep.startManagers();
check('app start: managers that are not running are started — nothing else',
  startedManagers.join() === 'mgr' && spawned.join() === 'mgr', [startedManagers, spawned]);
check('a second call starts nothing twice', (await Sleep.startManagers()).length === 0 && spawned.join() === 'mgr');
clock += 10 * 60 * MIN;
terms.get('mgr').rt.status = 'idle';
terms.get('mgr').rt.lastActivity = clock - 9 * 60 * MIN;
probeAnswer = { mgr: { busy: false }, mgrUp: { busy: false } };
await Sleep.tick();
check('a minimized manager idle for hours is not put to sleep', !slept.includes('mgr') && !slept.includes('mgrUp'), slept);
reset();
term('mo', { role: 'manager' }, null);
terms.get('mo').rt = null;
check('auto-start off: opening a manager starts it', (await Sleep.wakeOnOpen('mo')) === true && spawned.join() === 'mo');

// refreshSession (before a restart)
reset();
term('rs', { minimized: false });
probeAnswer = { rs: { session: { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', status: 'idle' } } };
check('refreshSession reads the current session',
  (await Sleep.refreshSession('rs')) === 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' && terms.get('rs').meta.claudeSessionId === 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
term('rsh', { type: 'shell', minimized: false });
check('refreshSession skips non-Claude terminals', (await Sleep.refreshSession('rsh')) === null && probeCalls.length === 1);

// --- term-probe.js against a fake process table ---------------------------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'termivin-probe-'));
const SID = '0f1e2d3c-4b5a-4968-8776-655443322110';
fs.writeFileSync(path.join(tmp, '501.json'), JSON.stringify({ pid: 501, sessionId: SID, cwd: '/w', status: 'idle' }));
fs.writeFileSync(path.join(tmp, '601.json'), JSON.stringify({ pid: 601, sessionId: 'not-a-uuid; rm -rf /', status: 'idle' }));

let tableCalls = 0;
let now = 1_000_000;
const table = new Map([
  [100, { ppid: 1, name: 'powershell.exe' }], // terminal A: shell → cmd → claude (501)
  [200, { ppid: 100, name: 'cmd.exe' }],
  [501, { ppid: 200, name: 'node.exe' }],
  [300, { ppid: 1, name: 'powershell.exe' }], // terminal B: claude with a bad registry entry
  [601, { ppid: 300, name: 'claude.exe' }],
  [400, { ppid: 1, name: 'powershell.exe' }], // terminal C: idle shell (+ console host)
  [401, { ppid: 400, name: 'conhost.exe' }],
  [700, { ppid: 1, name: 'powershell.exe' }], // terminal D: npm run dev
  [701, { ppid: 700, name: 'node.exe' }],
]);
const probe = new TermProbe({
  platform: 'win32',
  dir: tmp,
  getTable: async () => { tableCalls++; return table; },
  alive: (pid) => table.has(pid),
  now: () => now,
});

let res = await probe.probe([
  { termId: 'A', pid: 100, claude: true },
  { termId: 'B', pid: 300, claude: true },
  { termId: 'C', pid: 400, shell: true },
  { termId: 'D', pid: 700, shell: true },
]);
check('finds the Claude session two levels below the shell', res.A.session && res.A.session.id === SID && res.A.session.status === 'idle', res.A);
check('a registry entry without a valid UUID is ignored', res.B.session === null, res.B);
check('Windows: idle shell (only a console host below it) is not busy', res.C.busy === false, res.C);
check('Windows: shell with a child process is busy', res.D.busy === true, res.D);

tableCalls = 0;
res = await probe.probe([{ termId: 'A', pid: 100, claude: true }]);
check('a known claude pid is re-read without a process-table scan', tableCalls === 0 && res.A.session.id === SID, { tableCalls, res });

res = await probe.probe([{ termId: 'B', pid: 300, claude: true }]);
check('no session found → backs off instead of scanning every tick', tableCalls === 0 && res.B.session === null, { tableCalls });
now += 31 * 1000;
await probe.probe([{ termId: 'B', pid: 300, claude: true }]);
check('…and looks again after the back-off', tableCalls === 1, { tableCalls });

// a new process in the same terminal (restart): the cached pid is not reused
fs.writeFileSync(path.join(tmp, '901.json'), JSON.stringify({ pid: 901, sessionId: SID.replace('0f1e', 'aaaa'), status: 'busy' }));
table.set(150, { ppid: 1, name: 'powershell.exe' });
table.set(901, { ppid: 150, name: 'claude.exe' });
res = await probe.probe([{ termId: 'A', pid: 150, claude: true }]);
check('a restarted terminal (new shell pid) is looked up afresh', res.A.session && res.A.session.id.startsWith('aaaa') && res.A.session.status === 'busy', res.A);

// macOS / Linux: foreground process group
const unixTable = new Map([
  [10, { ppid: 1, name: 'zsh' }],
  [11, { ppid: 10, name: 'gitstatusd-darwin-arm64' }],
  [20, { ppid: 1, name: 'bash' }],
  [21, { ppid: 20, name: 'node' }],
  [30, { ppid: 1, name: 'zsh' }],
  [40, { ppid: 1, name: 'zsh' }],
]);
const unixProbe = new TermProbe({
  platform: 'darwin',
  dir: tmp,
  getTable: async () => unixTable,
  foreground: async () => new Map([[10, 10], [20, 21], [30, 31]]),
});
res = await unixProbe.probe([
  { termId: 'idle', pid: 10, shell: true },
  { termId: 'job', pid: 20, shell: true },
  { termId: 'fg', pid: 30, shell: true },
  { termId: 'unknown', pid: 40, shell: true },
]);
check('Unix: shell in the foreground (p10k gitstatusd aside) is not busy', res.idle.busy === false, res.idle);
check('Unix: shell with a child is busy', res.job.busy === true, res.job);
check('Unix: another process group in the foreground is busy', res.fg.busy === true, res.fg);
check('Unix: foreground unknown → null (treated as busy)', res.unknown.busy === null, res.unknown);

const failing = new TermProbe({ platform: 'win32', dir: tmp, getTable: async () => { throw new Error('no ps'); } });
res = await failing.probe([{ termId: 'X', pid: 1, shell: true, claude: true }]);
check('no process table → busy unknown, no session', res.X.busy === null && res.X.session === null, res.X);

// --resume needs the transcript
const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'termivin-proj-'));
fs.writeFileSync(path.join(proj, SID + '.jsonl'), '{}\n');
check('session transcript found by id', sessionTranscriptExists(proj, SID));
check('missing transcript → false', !sessionTranscriptExists(proj, SID.replace('0f1e', 'ffff')));
check('a non-UUID id is never looked up', !sessionTranscriptExists(proj, '../../etc/passwd'));

fs.rmSync(tmp, { recursive: true, force: true });
fs.rmSync(proj, { recursive: true, force: true });

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
