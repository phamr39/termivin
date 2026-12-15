// E2E: TermiAgents against a running dev instance.
//   npm run start:dev        (CDP on :9223, its own profile — wiped by this suite)
//   node test/termiagent-e2e.mjs 9223
//
// A shell terminal stands in for the manager agent, so its `termivin` commands
// can be typed without a model: the app is real, the bus is real, the workers
// it opens are real Claude Code sessions (when `claude` is installed) that are
// never sent a prompt. A reload stands in for restarting the app.
//
// Checks: the manager comes back by itself and nothing else does; `termivin
// context / spawn / approvals / approve` work from inside a terminal; a worker
// is one per folder; the workspace goes into a folder and follows changes made
// there, asking before it closes anything.

import { chromium } from 'playwright-core';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

let failed = 0;
const ok = (m) => console.log('PASS  ' + m);
const fail = (m) => { console.error('FAIL  ' + m); failed++; };
const check = (m, cond, detail) => (cond ? ok(m) : fail(m + (detail !== undefined ? '  → ' + JSON.stringify(detail) : '')));
const skip = (m) => console.log('SKIP  ' + m);

const port = process.argv[2] || '9223';
const cdp = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const ctx = cdp.contexts()[0];
const page = ctx.pages().find((p) => p.url().includes('index.html')) || ctx.pages()[0];
const ready = () => page.waitForFunction(() => window.__termivin && window.__termivin.WsSync, null, { timeout: 15000 });
await ready();

const isWin = process.platform === 'win32';
const hasClaude = (() => {
  try {
    execFileSync(isWin ? 'where' : 'which', ['claude'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-e2e-')));
const root = path.join(tmp, 'main');
const svcOne = path.join(tmp, 'svc-one');
const svcTwo = path.join(tmp, 'svc-two');
for (const d of [root, svcOne, svcTwo]) fs.mkdirSync(d);

// --- a clean workspace: a manager and a plain terminal --------------------------------
const ids = await page.evaluate(({ root }) => {
  const { S, TM } = window.__termivin;
  const st = S.getState();
  for (const ws of st.workspaces) for (const t of ws.terminals) TM.disposeTerminal(t.id, t);
  st.workspaces = [];
  const ws = S.addWorkspace('TA E2E');
  st.appView = 'ws';
  ws.view = 'canvas';
  st.autoStartOnOpen = false; // the default: nothing starts by itself
  const add = (name, extra) => S.addTerminal(ws.id, { name, type: 'shell', cwd: root, command: '', restoreCommand: '', autoRestore: true, ...extra });
  const boss = add('Boss', { role: 'manager' });
  const plain = add('Plain');
  S.saveNowSync();
  return { ws: ws.id, boss: boss.id, plain: plain.id };
}, { root });

async function reload() {
  await page.reload();
  await ready();
}
const status = (id) => page.evaluate((id) => window.__termivin.TM.getStatus(id), id);
async function waitStatus(id, want, ms = 20000) {
  const end = Date.now() + ms;
  let s = '';
  while (Date.now() < end) {
    s = await status(id);
    if (want.includes(s)) return s;
    await page.waitForTimeout(250);
  }
  return s;
}
// What is on a terminal's screen, without the line breaks a narrow pane adds.
const screen = async (id) => (await page.evaluate((id) => window.__termivin.TM.getPreview(id, 120), id)).join('\n');
const squash = (s) => String(s).replace(/\s+/g, '');
async function run(id, command, expect, ms = 25000) {
  await page.evaluate(([id, text]) => window.__termivin.TM.sendKeys(id, text), [id, `${isWin ? 'cls' : 'clear'}; ${command}\r`]);
  const end = Date.now() + ms;
  let text = '';
  while (Date.now() < end) {
    await page.waitForTimeout(400);
    text = await screen(id);
    if (expect.test(squash(text.split('\n').slice(1).join('\n')))) return text;
  }
  return text;
}
const q = (s) => "'" + String(s).replace(/'/g, isWin ? "''" : "'\\''") + "'";
const terminals = () => page.evaluate((wsId) => window.__termivin.S.getWorkspace(wsId).terminals.map((t) => (
  { id: t.id, name: t.name, role: t.role, type: t.type, cwd: t.cwd, command: t.command, agentId: t.agentId, spawnedBy: t.spawnedBy })), ids.ws);

// --- "restart the app": the manager comes back, nothing else ---------------------------
await reload();
check('after a restart the manager starts by itself', ['working', 'idle'].includes(await waitStatus(ids.boss, ['working', 'idle'])), await status(ids.boss));
await page.waitForTimeout(2500);
check('…and a plain terminal still waits for its button', (await status(ids.plain)) === 'saved', await status(ids.plain));
check('the manager carries its role tag on the pane and the tab',
  await page.evaluate((id) => !!document.querySelector(`.pane[data-term-id="${id}"] .role-tag.role-manager`) &&
    !!document.querySelector(`.tab[data-term-id="${id}"] .role-tag.role-manager`), ids.boss));
await page.click('#new-terminal-btn');
check('the new-terminal dialog offers a role, and "manager" only once per workspace', await page.evaluate(() => {
  const row = document.getElementById('nt-role-row');
  const opt = document.querySelector('#nt-role option[value="manager"]');
  return !row.classList.contains('hidden') && opt.disabled && /Boss/.test(opt.textContent);
}));
await page.selectOption('#nt-role', 'worker');
check('…and picking a role moves the permission mode to Auto', await page.evaluate(() =>
  document.getElementById('nt-mode').value === 'auto' && /--permission-mode auto$/.test(document.getElementById('nt-command').value)));
await page.selectOption('#nt-type', 'shell');
check('…a role is offered for Claude Code terminals only', await page.evaluate(() => document.getElementById('nt-role-row').classList.contains('hidden')));
await page.click('#nt-cancel');

// --- the manager's commands, typed in its terminal ---------------------------------------
await waitStatus(ids.boss, ['idle'], 20000);
let out = await run(ids.boss, 'termivin context', /Commands:termivinworkers/);
check('termivin context: who it is, and its session name',
  /Youarethemanager"Boss"oftheTermivinworkspace"TAE2E"/.test(squash(out)) && /Yoursessionname:\[TAE2E\]Boss\(manager\)/.test(squash(out)), out);
check('…no workers yet, and the allowance', /noneyet/.test(squash(out)) && /0of3/.test(squash(out)), out);

out = await run(ids.boss, `termivin spawn --cwd ${q(svcOne)}`, /Openedworker\[TAE2E\]svc-one/, 40000);
let list = await terminals();
let one = list.find((t) => t.name === 'svc-one');
check('termivin spawn opens a worker terminal for the folder', /Openedworker\[TAE2E\]svc-one/.test(squash(out)) && !!one, out);
check('…a Claude Code worker in auto mode, in that folder, owned by the manager',
  one && one.role === 'worker' && one.type === 'claude' && one.cwd === svcOne && one.spawnedBy === ids.boss &&
  /--permission-mode auto$/.test(one.command), one);
check('…without taking the screen from what was open',
  await page.evaluate((w) => window.__termivin.S.getWorkspace(w.ws).activeTerminalId !== w.one, { ws: ids.ws, one: one && one.id }));

out = await run(ids.boss, `termivin spawn --cwd ${q(svcOne)}`, /alreadyhasaworker/);
list = await terminals();
check('the same folder again is the same worker', /alreadyhasaworker:\[TAE2E\]svc-one/.test(squash(out)) && list.filter((t) => t.cwd === svcOne).length === 1, out);

out = await run(ids.plain && ids.boss, 'termivin workers', /\[TAE2E\]svc-one/);
check('termivin workers lists it with its folder', squash(out).includes(squash('folder: ' + svcOne)), out);

if (hasClaude && one) {
  // A folder Claude Code has never seen: it asks whether to trust it. The
  // question reaches the manager, which declines it here.
  const st = await waitStatus(one.id, ['approval'], 45000);
  check('a new folder\'s trust question stops the worker', st === 'approval', st);
  const approval = await page.evaluate((id) => window.__termivin.TM.getApproval(id), one.id);
  out = await run(ids.boss, 'termivin approvals', /\[TAE2E\]svc-oneasks:/);
  check('termivin approvals shows the worker\'s question to the manager',
    /\[TAE2E\]svc-oneasks:/.test(squash(out)) && /trust/i.test(out), out);
  const no = approval && (approval.options || []).find((o) => /\b(no|exit)\b/i.test(o.label));
  if (no) {
    out = await run(ids.boss, `termivin approve svc-one ${no.key} --prompt 'something else entirely'`, /quotethequestion/);
    check('termivin approve refuses a question that is not on the worker\'s screen',
      /quotethequestion/.test(squash(out)) && (await status(one.id)) === 'approval', out);
    out = await run(ids.boss, `termivin approve svc-one ${no.key} --prompt ${q(approval.question || approval.excerpt)}`, /Answered"/);
    check('termivin approve answers it (here: no)', /Answered"/.test(squash(out)), out);
    const after = await waitStatus(one.id, ['idle', 'working', 'exited'], 20000);
    check('…and the question is gone from the worker', after !== 'approval' && !(await page.evaluate((id) => window.__termivin.TM.getApproval(id), one.id)), after);
  } else {
    skip('answering the trust question (no "no" option was detected): ' + JSON.stringify(approval));
  }
} else {
  skip('worker approval round trip (claude is not on PATH)');
}

// --- a worker in a folder Claude Code already trusts starts in its role ------------------------
if (hasClaude) {
  const repo = process.cwd();
  out = await run(ids.boss, `termivin spawn --cwd ${q(repo)} --name Trusted`, /Openedworker\[TAE2E\]Trusted/, 40000);
  const trusted = (await terminals()).find((t) => t.name === 'Trusted');
  check('a second worker opens for another folder', !!trusted && /Openedworker\[TAE2E\]Trusted/.test(squash(out)), out);
  if (trusted) {
    const st = await waitStatus(trusted.id, ['idle', 'approval'], 60000);
    const text = await screen(trusted.id);
    check(`Claude Code accepts the role's launch flags and reaches its prompt (status ${st})`,
      st === 'idle' && !/unknown option|error: |not found|No such file/i.test(text), text.slice(-600));
    check('…under the session name its manager addresses it by', await page.evaluate((id) =>
      window.__termivin.S.findTerminal(id).meta.agentSession, trusted.id) === '[TA E2E] Trusted');
    check('…with Remote Control on, like every agent', await page.evaluate((id) =>
      window.__termivin.S.findTerminal(id).meta.agentRemote, trusted.id) === true);
    check('…and Claude Code does not complain about Remote Control', !/remote control[^\n]*(fail|error|unavailable|not available|could not|unable)/i.test(text), text.slice(-600));
    check('…and says Remote Control is active', /remote-control is active/i.test(text), text.replace(/https?:\/\/\S+/g, '<link>').slice(-400));
    let listed = null;
    try {
      const all = JSON.parse(execFileSync('claude', ['agents', '--json'], { encoding: 'utf8', timeout: 20000 }));
      listed = (Array.isArray(all) ? all : all.agents || all.sessions || []).find((s) => s.name === '[TA E2E] Trusted') || null;
      check('…and Claude Code lists the session under that name', !!listed, (Array.isArray(all) ? all : []).map((s) => s.name));
    } catch (err) {
      skip('claude agents --json: ' + String(err.message).split('\n')[0]);
    }
    await page.evaluate((id) => {
      const { S, TM } = window.__termivin;
      TM.disposeTerminal(id);
      S.removeTerminal(id);
    }, trusted.id);
  }
} else {
  skip('worker launch in a trusted folder (claude is not on PATH)');
}

// --- the workspace goes into a folder --------------------------------------------------------
const linked = await page.evaluate(async ({ wsId, root }) => {
  const { WsSync, S } = window.__termivin;
  await WsSync.link(wsId, root);
  const ws = S.getWorkspace(wsId);
  return { root: ws.root, repoId: ws.repoId, base: Object.keys(ws.syncBase || {}).length, status: WsSync.getStatus(wsId) };
}, { wsId: ids.ws, root });
const dot = path.join(root, '.termivin');
const agentFiles = () => fs.readdirSync(path.join(dot, 'agents')).filter((f) => f.endsWith('.yml'));
list = await terminals();
one = list.find((t) => t.name === 'svc-one');
check('linking writes the workspace and one file per agent',
  linked.root === root && linked.status.state === 'ok' && fs.existsSync(path.join(dot, 'workspace.yml')) &&
  agentFiles().length === list.filter((t) => t.role).length && agentFiles().length === 2, [linked, agentFiles()]);
const oneFile = fs.readFileSync(path.join(dot, 'agents', one.agentId + '.yml'), 'utf8');
check('…with folders relative to the workspace folder', /^folder: \.\.\/svc-one$/m.test(oneFile) && !oneFile.includes(tmp), oneFile);
check('…plus the roles, the rules and the knowledge base',
  ['roles/manager.md', 'roles/worker.md', 'claude-settings.json', 'kb/INDEX.md'].every((f) => fs.existsSync(path.join(dot, f))));
await page.waitForTimeout(600);
check('the sidebar shows the workspace as kept in a folder',
  await page.evaluate((wsId) => !!document.querySelector(`.ws-item[data-ws-id="${wsId}"] .ws-link.linked`), ids.ws));
out = await run(ids.boss, 'termivin context', /Commands:termivinworkers/);
check('the agents\' knowledge base is now the one in the folder', squash(out).includes(squash('Knowledge base: ' + path.join(dot, 'kb'))), out);

// a change that arrives in the folder (a git pull)
fs.writeFileSync(path.join(dot, 'agents', 'web-e2e1.yml'), 'id: web-e2e1\nname: Web\nrole: worker\ntype: claude\nfolder: ../svc-two\nmode: auto\n');
let web = null;
for (let i = 0; i < 40 && !web; i++) {
  await page.waitForTimeout(250);
  web = (await terminals()).find((t) => t.agentId === 'web-e2e1');
}
check('an agent file added in the folder becomes a terminal', web && web.name === 'Web' && web.role === 'worker' && web.cwd === svcTwo, web);
await page.waitForTimeout(1500);
check('…that is not started', web && (await status(web.id)) === 'saved', web && await status(web.id));

fs.rmSync(path.join(dot, 'agents', 'web-e2e1.yml'));
let asked = false;
for (let i = 0; i < 40 && !asked; i++) {
  await page.waitForTimeout(250);
  asked = await page.evaluate(() => {
    const d = document.querySelector('.dialog-overlay:not(.hidden)');
    return !!d && /removed from the workspace folder/.test(d.textContent);
  });
}
check('an agent file removed in the folder asks before closing the terminal', asked && (await terminals()).some((t) => t.agentId === 'web-e2e1'));
if (asked) {
  await page.click('.dialog-overlay:not(.hidden) .dialog-ok');
  await page.waitForTimeout(800);
  check('…and "Remove here too" closes it', !(await terminals()).some((t) => t.agentId === 'web-e2e1'));
}

// a change made here goes to the folder
await page.evaluate((id) => {
  const { S, TM } = window.__termivin;
  TM.disposeTerminal(id);
  S.removeTerminal(id);
}, one.id);
let gone = false;
for (let i = 0; i < 48 && !gone; i++) {
  await page.waitForTimeout(250);
  gone = !fs.existsSync(path.join(dot, 'agents', one.agentId + '.yml'));
}
check('closing an agent here removes its file from the folder', gone, agentFiles());

// --- "restart the app" once more: linked, and the manager is back ------------------------------
await page.evaluate(() => window.__termivin.S.saveNowSync());
await reload();
check('after a restart the manager is running again', ['working', 'idle'].includes(await waitStatus(ids.boss, ['working', 'idle'])), await status(ids.boss));
await page.waitForTimeout(2000);
check('…and the workspace is still in sync with its folder', await page.evaluate((wsId) => {
  const st = window.__termivin.WsSync.getStatus(wsId);
  return !!st && st.state === 'ok';
}, ids.ws));

// --- clean up -----------------------------------------------------------------------------------
await page.evaluate(() => {
  const { S, TM } = window.__termivin;
  const st = S.getState();
  for (const ws of st.workspaces) for (const t of ws.terminals) TM.disposeTerminal(t.id, t);
  st.workspaces = [];
  S.addWorkspace('Workspace 1');
  st.autoStartOnOpen = false;
  S.saveNowSync();
});
await page.waitForTimeout(500);
await reload();
await cdp.close();
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
console.log(failed ? `\n${failed} FAILED` : '\nTERMIAGENT E2E: ALL PASSED');
process.exit(failed ? 1 : 0);
