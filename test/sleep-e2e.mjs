// E2E: sleeping terminals against a running dev instance.
//   npm run start:dev        (CDP on :9223, its own profile — wiped by this suite)
//   node test/sleep-e2e.mjs 9223
//
// A reload stands in for restarting the app: main ends the old processes, the
// page restores the workspace. Checks: only on-screen terminals come back,
// minimized ones stay asleep (and have no process), opening one wakes it, an
// idle minimized shell falls asleep, one running a command does not, and a
// Claude Code terminal's session id is found (when `claude` is installed).

import { chromium } from 'playwright-core';
import { execFileSync } from 'child_process';

let failed = 0;
const ok = (m) => console.log('PASS  ' + m);
const fail = (m) => { console.error('FAIL  ' + m); failed++; };
const check = (m, cond, detail) => (cond ? ok(m) : fail(m + (detail !== undefined ? '  → ' + JSON.stringify(detail) : '')));

const port = process.argv[2] || '9223';
const cdp = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const ctx = cdp.contexts()[0];
let page = ctx.pages().find((p) => p.url().includes('index.html')) || ctx.pages()[0];
await page.waitForFunction(() => window.__termivin && window.__termivin.Sleep, null, { timeout: 15000 });

const isWin = await page.evaluate(() => window.termivin.platform === 'win32');
const hasClaude = (() => {
  try {
    execFileSync(isWin ? 'where' : 'which', ['claude'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

// --- a clean workspace with four terminals --------------------------------------
const ids = await page.evaluate(async ({ isWin, hasClaude, root }) => {
  const { S, TM } = window.__termivin;
  const st = S.getState();
  for (const ws of st.workspaces) for (const t of ws.terminals) TM.disposeTerminal(t.id, t);
  st.workspaces = [];
  const ws = S.addWorkspace('Sleep E2E');
  st.appView = 'ws';
  ws.view = 'canvas';
  const cwd = window.termivin.homedir;
  const add = (name, extra) => S.addTerminal(ws.id, { name, type: 'shell', cwd, command: '', restoreCommand: '', autoRestore: true, ...extra });
  const onScreen = add('OnScreen');
  const docked = add('Docked');
  // silent, long-running child process: a "command still running" in the shell
  const busyCmd = isWin ? 'ping -n 900 127.0.0.1 > $null' : 'sleep 900';
  const busy = add('BusyDocked', { command: busyCmd, restoreCommand: busyCmd });
  docked.minimized = true;
  busy.minimized = true;
  let claude = null;
  if (hasClaude) {
    claude = S.addTerminal(ws.id, {
      name: 'Claudy', type: 'claude', cwd: root, // a folder Claude Code already trusts
      command: 'claude --model opus', restoreCommand: 'claude --model opus --continue', autoRestore: true,
    });
  }
  st.sleepAfterMin = 30;
  st.autoStartOnOpen = false; // the default
  S.saveNowSync();
  return { onScreen: onScreen.id, docked: docked.id, busy: busy.id, claude: claude && claude.id };
}, { isWin, hasClaude, root: process.cwd() });

// --- "restart the app" -------------------------------------------------------------
async function reload() {
  await page.reload();
  await page.waitForFunction(() => window.__termivin && window.__termivin.Sleep, null, { timeout: 15000 });
}
const status = (id) => page.evaluate((id) => window.__termivin.TM.getStatus(id), id);
async function waitStatus(id, want, ms = 15000) {
  const end = Date.now() + ms;
  let s = '';
  while (Date.now() < end) {
    s = await status(id);
    if (want.includes(s)) return s;
    await page.waitForTimeout(250);
  }
  return s;
}

// Default: nothing starts by itself — each terminal waits for its button.
await reload();
await page.waitForTimeout(3000);
const allIds = Object.values(ids).filter(Boolean);
const after = await Promise.all(allIds.map(status));
check('auto-start off (default): no terminal starts after a restart', after.every((s) => s === 'saved'), after);
check('…the header offers "Restore all" for the on-screen ones',
  await page.evaluate(() => !document.getElementById('ws-restore-btn').classList.contains('hidden')));
await page.click(`#dock .dock-chip[data-term-id="${ids.docked}"]`);
await page.waitForTimeout(2000);
check('…opening a minimized one puts it on the canvas without starting it',
  (await status(ids.docked)) === 'saved' && await page.evaluate((id) => !window.__termivin.S.findTerminal(id).meta.minimized, ids.docked));
const startBtn = `.pane[data-term-id="${ids.docked}"] .pane-overlay .btn-primary`;
check('…it shows its start button', await page.isVisible(startBtn));
await page.click(startBtn);
check('…and pressing it starts the terminal', ['working', 'idle'].includes(await waitStatus(ids.docked, ['working', 'idle'])));

// With "Start terminals when a workspace opens" on: the sleep behaviour.
await page.evaluate((id) => {
  const { S } = window.__termivin;
  S.getState().autoStartOnOpen = true;
  S.findTerminal(id).meta.minimized = true;
  S.saveNowSync();
}, ids.docked);
await reload();

check('auto-start on: on-screen terminal is restored on start', ['working', 'idle'].includes(await waitStatus(ids.onScreen, ['working', 'idle'])));
await page.waitForTimeout(1500);
check('minimized terminal stays asleep on start', (await status(ids.docked)) === 'saved');
check('minimized terminal with a startup command stays asleep too', (await status(ids.busy)) === 'saved');
const procs = await page.evaluate((ids) => window.termivin.ptyProbe([
  { termId: ids.docked, shell: true }, { termId: ids.busy, shell: true }, { termId: ids.onScreen, shell: true },
]), ids);
check('…and has no process (the reload ended the old ones)', !procs[ids.docked] && !procs[ids.busy] && !!procs[ids.onScreen], procs);
const chip = await page.$(`#dock .dock-chip[data-term-id="${ids.docked}"]`);
check('its dock chip shows it asleep', !!chip && (await chip.getAttribute('class')).includes('asleep'));
check('the header "Restore all" ignores asleep terminals',
  await page.evaluate(() => document.getElementById('ws-restore-btn').classList.contains('hidden')));

// --- opening wakes it -----------------------------------------------------------------
await chip.click();
check('restoring it from the dock wakes it', ['working', 'idle'].includes(await waitStatus(ids.docked, ['working', 'idle'])));
check('…and it is on the canvas again', await page.evaluate((id) => !window.__termivin.S.findTerminal(id).meta.minimized, ids.docked));

// --- idle sleep -------------------------------------------------------------------------
// The busy one runs its command, minimized; the woken one goes back to the dock.
await page.evaluate((id) => window.__termivin.Sleep.wake(id), ids.busy);
check('a minimized terminal can be woken without opening it (phone, bulk restore)',
  ['working', 'idle'].includes(await waitStatus(ids.busy, ['working', 'idle'])));
await page.click(`.pane[data-term-id="${ids.docked}"] .pane-min`);
check('minimizing keeps it running', ['working', 'idle'].includes(await status(ids.docked)));
// shorten the timeout to ~1 s; wait until both shells sit idle at their prompt
await page.evaluate(() => { window.__termivin.S.getState().sleepAfterMin = 0.02; });
const dockedIdle = (await waitStatus(ids.docked, ['idle'], 20000)) === 'idle';
check('docked shell goes idle', dockedIdle, dockedIdle ? undefined : await page.evaluate(async (id) => ({
  status: window.__termivin.TM.getStatus(id),
  screen: window.__termivin.TM.getPreview(id, 6),
  procs: ((await window.termivin.statsSample([{ termId: id }])).byKey || {})[id],
}), ids.docked));
check('busy shell looks idle on screen (its command prints nothing)', (await waitStatus(ids.busy, ['idle'], 20000)) === 'idle');
await page.waitForTimeout(1500);
const probe = await page.evaluate((ids) => window.termivin.ptyProbe([
  { termId: ids.docked, shell: true }, { termId: ids.busy, shell: true },
]), ids);
check('probe: the idle shell runs no command', probe[ids.docked] && probe[ids.docked].busy === false, probe);
check('probe: the shell running ping/sleep is busy', probe[ids.busy] && probe[ids.busy].busy === true, probe);
const slept = await page.evaluate(() => window.__termivin.Sleep.tick());
check('tick puts the finished minimized shell to sleep', slept.includes(ids.docked), slept);
check('…but not the one still running a command', !slept.includes(ids.busy) && ['idle', 'working'].includes(await status(ids.busy)), slept);
check('asleep again: status saved, no process', (await status(ids.docked)) === 'saved' &&
  !(await page.evaluate((id) => window.termivin.ptyProbe([{ termId: id, shell: true }]), ids.docked))[ids.docked]);
check('on-screen terminals never sleep', (await status(ids.onScreen)) !== 'saved');
await page.waitForTimeout(1700); // live tick refreshes the chip
const chip2 = await page.$(`#dock .dock-chip[data-term-id="${ids.docked}"]`);
check('its chip shows 💤 again', !!chip2 && (await chip2.getAttribute('class')).includes('asleep'));

// keep awake
await page.evaluate((id) => {
  const { S } = window.__termivin;
  S.findTerminal(id).meta.keepAwake = true;
}, ids.busy);
await page.evaluate((id) => window.__termivin.Sleep.wake(id), ids.docked); // running again, still minimized
await waitStatus(ids.docked, ['idle'], 20000);
await page.evaluate((id) => { window.__termivin.S.findTerminal(id).meta.keepAwake = true; }, ids.docked);
await page.waitForTimeout(1500);
const slept2 = await page.evaluate(() => window.__termivin.Sleep.tick());
check('"Keep awake" stops an idle minimized shell from sleeping', !slept2.includes(ids.docked), slept2);

// --- Claude Code: the session id is found in the terminal's process tree ------------------
if (ids.claude) {
  const s = await waitStatus(ids.claude, ['idle', 'approval'], 40000);
  let sid = null;
  for (let i = 0; i < 20 && !sid; i++) {
    sid = await page.evaluate((id) => window.__termivin.Sleep.refreshSession(id), ids.claude);
    if (!sid) await page.waitForTimeout(1500);
  }
  check(`Claude Code session id read from its registry (status ${s})`, /^[0-9a-f-]{36}$/.test(sid || ''), sid);
  const res = await page.evaluate((id) => window.termivin.ptyProbe([{ termId: id, claude: true }]), ids.claude);
  check('…with Claude Code\'s own idle/busy status', res[ids.claude] && res[ids.claude].session && typeof res[ids.claude].session.status === 'string', res);
} else {
  console.log('SKIP  Claude Code session lookup (claude is not on PATH)');
}

// --- clean up ----------------------------------------------------------------------------------
await page.evaluate(() => {
  const { S, TM } = window.__termivin;
  const st = S.getState();
  for (const ws of st.workspaces) for (const t of ws.terminals) TM.disposeTerminal(t.id, t);
  st.workspaces = [];
  S.addWorkspace('Workspace 1');
  st.sleepAfterMin = 30;
  st.autoStartOnOpen = false;
  S.saveNowSync();
});
await cdp.close();
console.log(failed ? `\n${failed} FAILED` : '\nSLEEP E2E: ALL PASSED');
process.exit(failed ? 1 : 0);
