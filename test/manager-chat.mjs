// The manager chat on the workspace dashboard, and the manager's authority
// over its workers — against a running dev instance:
//
//   npm run start:dev          (another terminal)
//   node test/manager-chat.mjs 9223 [folder for screenshots]
//
// Shell terminals stand in for the agents, so nothing here starts Claude Code:
// what is tested is the app's side — the docked pane, the `termivin` commands a
// manager runs, and the hook that reports a cross-session message.
// The dev profile's state is replaced, as in the other E2E suites.

import { chromium } from 'playwright-core';

const port = process.argv[2] || '9223';
const SHOTS = process.argv[3] || null;
const cdp = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const page = cdp.contexts()[0].pages().find((p) => p.url().includes('index.html'));
const ready = () => page.waitForFunction(() => window.__termivin && window.__termivin.WsSync, null, { timeout: 15000 });
await ready();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
let fails = 0;
const check = (name, ok, extra = '') => {
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  ' + (typeof extra === 'string' ? extra : JSON.stringify(extra))));
  if (!ok) fails++;
};
const wait = (ms) => page.waitForTimeout(ms);
const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : null);

const ids = await page.evaluate(() => {
  const { S, TM } = window.__termivin;
  const st = S.getState();
  for (const ws of st.workspaces) for (const t of ws.terminals) TM.disposeTerminal(t.id, t);
  st.workspaces = [];
  const ws = S.addWorkspace('Chat UI');
  st.appView = 'ws';
  const shell = (name, extra) => S.addTerminal(ws.id, { name, type: 'shell', cwd: window.termivin.homedir, command: '', restoreCommand: '', autoRestore: true, ...extra });
  const boss = shell('Boss', { role: 'manager' });
  const w1 = shell('Worker1', { role: 'worker' });
  // a Claude Code worker that is never started here
  const coder = S.addTerminal(ws.id, { name: 'Coder', type: 'claude', cwd: window.termivin.homedir, command: 'claude', restoreCommand: 'claude --continue', autoRestore: false, role: 'worker' });
  ws.view = 'dashboard';
  S.saveNowSync();
  return { ws: ws.id, boss: boss.id, w1: w1.id, coder: coder.id };
});
await page.reload();
await ready();
await page.waitForFunction((id) => window.__termivin.TM.isRunning(id), ids.boss, { timeout: 20000 });
await wait(1500);

const info = () => page.evaluate((id) => {
  const { S, TM } = window.__termivin;
  const rt = TM.getRuntime(id);
  const pane = rt && rt.pane;
  const body = document.getElementById('wsdash-chat-body');
  const chat = document.getElementById('wsdash-chat');
  const r = pane ? pane.getBoundingClientRect() : null;
  const b = body ? body.getBoundingClientRect() : null;
  const map = document.getElementById('wsmap-canvas');
  const preview = TM.getPreview(id, 30);
  return {
    parent: pane && pane.parentElement ? pane.parentElement.id : null,
    cls: pane ? [...pane.classList].sort().join(' ') : '',
    rect: r && { w: Math.round(r.width), h: Math.round(r.height) },
    body: b && { w: Math.round(b.width), h: Math.round(b.height) },
    chatCls: chat ? chat.className : null,
    title: document.getElementById('wsdash-chat-title')?.textContent,
    sub: document.getElementById('wsdash-chat-sub')?.textContent,
    focusIn: !!(pane && pane.contains(document.activeElement)),
    mapH: map ? Math.round(map.getBoundingClientRect().height) : 0,
    mapW: map ? Math.round(map.getBoundingClientRect().width) : 0,
    mapX: map ? Math.round(map.getBoundingClientRect().left) : 0,
    chatW: chat ? Math.round(chat.getBoundingClientRect().width) : 0,
    chatX: chat ? Math.round(chat.getBoundingClientRect().left) : 0,
    chatH: chat ? Math.round(chat.getBoundingClientRect().height) : 0,
    mainW: Math.round(document.getElementById('wsdash-main')?.getBoundingClientRect().width || 0),
    split: S.activeWorkspace().dashChatSplit ?? null,
    cols: (() => { const rt2 = TM.getRuntime(id); return rt2 && rt2.xterm ? rt2.xterm.cols : 0; })(),
    mapText: map ? map.textContent : '',
    lit: map ? [...map.querySelectorAll('.bm-running .bm-node-name')].map((e) => e.textContent) : [],
    ghosts: map ? [...map.querySelectorAll('.bm-stopped .bm-node-name')].map((e) => e.textContent) : [],
    status: TM.getStatus(id),
    preview: Array.isArray(preview) ? preview.join('\n') : String(preview),
    view: S.activeWorkspace().view,
    folded: S.activeWorkspace().dashChatFolded,
  };
}, ids.boss);
const renderAll = () => page.evaluate(async () => { const UI = await import(new URL('ui.js', location.href).href); UI.renderAll(); });
const running = (id) => page.evaluate((x) => window.__termivin.TM.isRunning(x), id);
const until = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await wait(300); }
  return false;
};
const say = async (line) => { await page.keyboard.type(line); await page.keyboard.press('Enter'); };

// --- the chat panel -------------------------------------------------------------

let i = await info();
check('the dashboard has a chat panel for the manager', i.chatCls === 'wsdash-chat', i.chatCls);
check('its title is the manager\'s name', i.title === 'Boss', i.title);
check('the manager started by itself', i.status !== 'saved' && i.status !== 'exited', i.status);
check('the manager\'s live pane sits in the panel', i.parent === 'wsdash-chat-body', i.parent);
check('pane is marked docked and visible', /docked/.test(i.cls) && /peeked/.test(i.cls) && !/hidden/.test(i.cls), i.cls);
check('pane fills the panel', i.rect && i.body && Math.abs(i.rect.w - i.body.w) <= 2 && Math.abs(i.rect.h - i.body.h) <= 2 && i.rect.h > 180, [i.rect, i.body]);
check('the terminal has the keyboard on entering the dashboard', i.focusIn);
check('the map still has room', i.mapH > 120 && i.mapW > 200, i.mapW + 'x' + i.mapH);
check('chat and map stand side by side: the chat on the left, both the full height',
  i.chatX < i.mapX && Math.abs(i.chatH - i.mapH) < 80 && i.chatH > 300, [i.chatX, i.mapX, i.chatH, i.mapH]);
check('by default each gets half the width', Math.abs(i.chatW - i.mainW / 2) <= 6 && i.split === null, [i.chatW, i.mainW, i.split]);

// --- the bar between the two halves -----------------------------------------------------

const bar = async () => page.evaluate(() => {
  const r = document.getElementById('wsdash-split').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, visible: r.width > 0 && r.height > 0 };
});
let b0 = await bar();
check('there is a bar to drag between them', b0.visible && b0.w >= 5, b0);
const before = await info();
// as far as the map's minimum width allows in this window (240px), 160px at most
const dx = Math.max(40, Math.min(160, before.mapW - 250));
await page.mouse.move(b0.x, b0.y);
await page.mouse.down();
await page.mouse.move(b0.x + Math.round(dx * 0.4), b0.y + 4, { steps: 4 });
await page.mouse.move(b0.x + dx, b0.y + 8, { steps: 6 });
let mid = await info();
check('while dragging, the chat already follows the bar', mid.chatW > before.chatW + dx - 40, [before.chatW, mid.chatW, dx]);
await page.mouse.up();
await wait(700);
i = await info();
check('dragging right widens the chat and narrows the map', i.chatW >= before.chatW + dx - 10 && i.mapW <= before.mapW - dx + 10, [before.chatW, i.chatW, before.mapW, i.mapW, dx]);
check('the new share is stored on the workspace', typeof i.split === 'number' && i.split > 0.5 && i.split < 0.86, i.split);
check('the terminal refits to its new width', i.cols > before.cols && Math.abs(i.rect.w - i.body.w) <= 2, [before.cols, i.cols, i.rect, i.body]);
check('the pane is still docked and typing still works after a drag', i.parent === 'wsdash-chat-body');
await say('echo ("SPLIT_" + (40+2))');
await wait(1200);
check('…it does', /SPLIT_42/.test((await info()).preview), (await info()).preview.slice(-200));

// neither half can be dragged away
b0 = await bar();
await page.mouse.move(b0.x, b0.y);
await page.mouse.down();
await page.mouse.move(b0.x + 3000, b0.y, { steps: 5 });
await page.mouse.up();
await wait(600);
i = await info();
check('the map keeps a minimum width however far the bar is dragged', i.mapW >= 230, i.mapW);
b0 = await bar();
await page.mouse.move(b0.x, b0.y);
await page.mouse.down();
await page.mouse.move(5, b0.y, { steps: 5 });
await page.mouse.up();
await wait(600);
i = await info();
check('…and so does the chat', i.chatW >= 300, i.chatW);
const narrow = i.split;

// the share survives a redraw and a reload of the dashboard
await renderAll();
await wait(500);
i = await info();
check('a redraw keeps the share', i.split === narrow && i.chatW >= 300 && i.chatW < i.mainW / 2, [i.split, i.chatW]);

// keyboard: the bar is a separator you can focus and move with the arrows
await page.focus('#wsdash-split');
await page.keyboard.press('ArrowRight');
await page.keyboard.press('ArrowRight');
await wait(400);
i = await info();
check('arrow keys move the bar', i.split > narrow, [narrow, i.split]);
await page.dblclick('#wsdash-split');
await wait(600);
i = await info();
check('double-click goes back to half and half', i.split === 0.5 && Math.abs(i.chatW - i.mainW / 2) <= 6, [i.split, i.chatW, i.mainW]);
await page.evaluate((id) => window.__termivin.TM.focusTerminal(id), ids.boss);
await shot('chat-1b-split');
check('TermiAgents are drawn by role, not as "off the bus"', /manager/.test(i.mapText) && /worker/.test(i.mapText) && !/off the bus/.test(i.mapText), i.mapText);
check('the map tells the running manager from a worker that was never started', i.lit.includes('Boss') && i.ghosts.includes('Coder') && !i.ghosts.includes('Boss'), [i.lit, i.ghosts]);
check('no "connect to the bus" note in a TermiAgent workspace', await page.evaluate(() => document.getElementById('wsdash-busnote').classList.contains('hidden')));
await shot('chat-1-docked');

await say('echo ("CHAT_" + (40+2))');
await wait(1500);
check('typing in the panel reaches the manager\'s terminal', /CHAT_42/.test((await info()).preview), (await info()).preview.slice(-200));

// a redraw of the whole UI must not take the keyboard away or lose the pane
await page.keyboard.type('echo ("HALF_');
await renderAll();
await wait(300);
i = await info();
check('after a full redraw the pane is still docked', i.parent === 'wsdash-chat-body' && /docked/.test(i.cls) && !/hidden/.test(i.cls), i.parent + ' ' + i.cls);
check('after a full redraw the terminal still has the keyboard', i.focusIn);
await say('WAY" + (7*6))');
await wait(1500);
check('a line typed across the redraw arrives whole', /HALF_WAY42/.test((await info()).preview), (await info()).preview.slice(-200));

// --- the manager runs its workers from here ------------------------------------------

await say('termivin wake Worker1');
check('termivin wake starts a worker', await until(() => running(ids.w1)), (await info()).preview.slice(-300));
await wait(1200);

// what Claude Code's PostToolUse hook does after a SendMessage call
await say(`'{"tool_name":"SendMessage","tool_input":{"to":"[Chat UI] Worker1","message":"please check the port"}}' | termivin hook`);
const fed = await until(() => page.evaluate(() => /Boss\s*→\s*Worker1/.test(document.getElementById('wsdash-feed').textContent)), 10000);
check('a message between agents shows up under "Agent messages"', fed, await page.evaluate(() => document.getElementById('wsdash-feed').textContent));
check('the hook printed nothing into the terminal', !/termivin:|Error|error/.test((await info()).preview.split('termivin hook').pop() || ''), (await info()).preview.slice(-200));

// The agent bus: not between two Claude Code agents…
const squash = async () => (await info()).preview.replace(/\s+/g, '');
await say('termivin send Worker1 "over the bus"');
const refused = await until(async () => (await squash()).includes('nottheagentbus'), 8000);
check('the bus refuses a message from one Claude Code agent to another, and points to SendMessage', refused, (await info()).preview.slice(-400));

// …but it is how they reach an agent that is not Claude Code.
const dex = await page.evaluate(() => {
  const { S } = window.__termivin;
  const ws = S.activeWorkspace();
  const t = S.addTerminal(ws.id, { name: 'Dex', type: 'codex', cwd: window.termivin.homedir, command: '', restoreCommand: '', autoRestore: false });
  ws.view = 'dashboard';
  return t.id;
});
await renderAll();
await wait(1200);
await page.evaluate((id) => window.__termivin.TM.focusTerminal(id), ids.boss);
await say('termivin send Dex "what does the parser return"');
const sent = await until(async () => /Sentto:Dex/.test(await squash()), 8000);
check('the same manager reaches a Codex terminal over the bus', sent, (await info()).preview.slice(-300));
const dexMail = await until(() => page.evaluate(async (id) => {
  const stats = await window.termivin.busStats();
  const a = stats.agents.find((x) => x.id === id);
  return !!a && a.pending === 1;
}, dex), 8000);
check('…and the message waits in the Codex terminal\'s mailbox', dexMail);
i = await info();
check('the manager is still drawn by its role', /manager/.test(i.mapText), i.mapText);
// the 🔗 button lives on the pane's bar, which the canvas shows
await page.evaluate(() => { window.__termivin.S.activeWorkspace().view = 'canvas'; });
await renderAll();
await wait(600);
const connectBtn = await page.evaluate((id) => {
  const btn = document.querySelector(`.pane[data-term-id="${id}"] .pane-connect`);
  return btn ? btn.classList.contains('hidden') : null;
}, ids.coder);
check('with a Codex terminal in the workspace, a Claude Code agent can connect to the bus', connectBtn === false, String(connectBtn));
await page.evaluate(() => { window.__termivin.S.activeWorkspace().view = 'dashboard'; });
await renderAll();
await wait(600);
await page.evaluate((id) => {
  const { S, TM } = window.__termivin;
  const found = S.findTerminal(id);
  if (found) { TM.disposeTerminal(id, found.meta); S.removeTerminal(id); }
}, dex);
await renderAll();
await wait(800);
await page.evaluate((id) => window.__termivin.TM.focusTerminal(id), ids.boss);

await say('termivin stop Worker1');
check('termivin stop stops the worker', await until(async () => !(await running(ids.w1))), (await info()).preview.slice(-300));
await say('termivin restart Worker1');
check('termivin restart brings it back', await until(() => running(ids.w1)), (await info()).preview.slice(-300));
i = await info();
check('the manager kept the keyboard through all of it', i.focusIn && i.parent === 'wsdash-chat-body');
await say('termivin remove Worker1');
check('termivin remove takes the worker out of the workspace', await until(() => page.evaluate((id) => !window.__termivin.S.findTerminal(id), ids.w1)), (await info()).preview.slice(-300));
await wait(800);
i = await info();
check('the manager\'s pane is still docked after the worker left', i.parent === 'wsdash-chat-body' && /docked/.test(i.cls), i.parent + ' ' + i.cls);
await wait(1800); // one live tick redraws the map
i = await info();
check('the removed worker does not linger on the map as another workspace', !/other workspace/.test(i.mapText) && !/Worker1/.test(i.mapText), i.mapText);
await shot('chat-2-after-commands');

// typing elsewhere is not hijacked by a redraw
await page.click('#wsdash-search');
await page.keyboard.type('bo');
await wait(2200); // two live ticks
check('the filter box keeps the keyboard during live ticks', await page.evaluate(() => document.activeElement && document.activeElement.id === 'wsdash-search'));
await page.fill('#wsdash-search', '');

// --- fold / unfold ----------------------------------------------------------------

const mapBefore = (await info()).mapW;
await page.click('#wsdash-chat-fold');
await wait(400);
i = await info();
check('folding hides the chat', /folded/.test(i.chatCls), i.chatCls);
check('folded: the pane went back to the canvas, hidden', i.parent === 'panes' && /hidden/.test(i.cls) && !/docked|peeked/.test(i.cls), i.parent + ' ' + i.cls);
check('folded: the map takes the room', i.mapW > mapBefore + 200 && i.chatW <= 40, `${mapBefore} -> ${i.mapW}, chat ${i.chatW}`);
check('folded: no bar to drag', !(await bar()).visible);
check('folded state is remembered on the workspace', i.folded === true);
await page.click('#wsdash-chat-fold');
await wait(400);
i = await info();
check('unfolding docks the pane again', i.parent === 'wsdash-chat-body' && /docked/.test(i.cls) && !/hidden/.test(i.cls), i.parent + ' ' + i.cls);
check('unfolded: keyboard is in the terminal', i.focusIn);

// --- canvas and back, Home and back ----------------------------------------------------

await page.click('#wsdash-chat-open');
await wait(600);
i = await info();
check('Open in canvas switches the view', i.view === 'canvas', i.view);
check('in the canvas the pane is a normal pane again', i.parent === 'panes' && !/docked|peeked|hidden/.test(i.cls), i.parent + ' ' + i.cls);
check('in the canvas the pane has its own layout size', i.rect && i.rect.w > 200 && i.rect.h > 150, i.rect);
await say('echo ("CANVAS_" + (50+5))');
await wait(1500);
check('the same terminal keeps working in the canvas', /CANVAS_55/.test((await info()).preview), (await info()).preview.slice(-200));
const connect = await page.evaluate((id) => {
  const btn = document.querySelector(`.pane[data-term-id="${id}"] .pane-connect`);
  return btn ? btn.classList.contains('hidden') : null;
}, ids.coder);
check('a Claude Code TermiAgent among Claude Code agents has no "connect to the bus" button', connect === true, String(connect));
await page.evaluate(() => { window.__termivin.S.activeWorkspace().view = 'dashboard'; });
await renderAll();
await wait(500);
i = await info();
check('back on the dashboard the pane docks again', i.parent === 'wsdash-chat-body' && /docked/.test(i.cls), i.parent + ' ' + i.cls);
check('the earlier conversation is still on screen', /CANVAS_55/.test(i.preview));

await page.evaluate(() => { window.__termivin.S.getState().appView = 'home'; });
await renderAll();
await wait(400);
i = await info();
check('on Home the pane is back in the canvas container, hidden', i.parent === 'panes' && /hidden/.test(i.cls) && !/docked|peeked/.test(i.cls), i.parent + ' ' + i.cls);
await page.evaluate(() => { window.__termivin.S.getState().appView = 'ws'; });
await renderAll();
await wait(400);
check('back from Home it docks again', (await info()).parent === 'wsdash-chat-body');

// --- Remote Control: every agent, or the manager only ---------------------------------

const remote = () => page.evaluate(() => ({
  label: document.getElementById('wsdash-chat-remote').textContent,
  setting: window.__termivin.S.activeWorkspace().agentRemote || null,
  dialog: (() => {
    const d = document.querySelector('.dialog-message');
    const shown = d && d.offsetParent !== null;
    return shown ? d.textContent : null;
  })(),
}));
let rc = await remote();
check('the chat bar says every agent is on the phone, by default', /every agent/.test(rc.label) && rc.setting === null, rc);
await page.click('#wsdash-chat-remote');
await wait(400);
rc = await remote();
check('changing it explains what "manager only" means', !!rc.dialog && /Only the manager/.test(rc.dialog) && /asks you in its own conversation/.test(rc.dialog), rc);
await page.click('.dialog-cancel');
await wait(300);
check('cancel leaves the setting alone', (await remote()).setting === null);
await page.click('#wsdash-chat-remote');
await wait(400);
await page.click('.dialog-ok');
await wait(600);
rc = await remote();
check('"manager only" is stored on the workspace and shown', rc.setting === 'manager' && /manager only/.test(rc.label), rc);
check('the manager\'s pane is still docked after the redraw', (await info()).parent === 'wsdash-chat-body');
await page.click('#wsdash-chat-remote');
await wait(400);
rc = await remote();
check('switching back explains the phone and the notification setting', !!rc.dialog && /Every agent/.test(rc.dialog) && /Push when actions required/.test(rc.dialog) && /\[Chat UI\]/.test(rc.dialog), rc);
await page.click('.dialog-ok');
await wait(600);
rc = await remote();
check('"every agent" again: the default is not stored', rc.setting === null && /every agent/.test(rc.label), rc);
await page.evaluate((id) => window.__termivin.TM.focusTerminal(id), ids.boss);

// --- no manager ---------------------------------------------------------------------

await page.evaluate((id) => { window.__termivin.S.setTerminalRole(id, null); }, ids.boss);
await wait(2000); // the live tick notices the manager is gone
i = await info();
check('without a manager the panel says so', /no-manager/.test(i.chatCls) && /none in this workspace/.test(i.sub || ''), i.chatCls + ' | ' + i.sub);
check('the former manager\'s pane is back in the canvas container', i.parent === 'panes' && !/docked|peeked/.test(i.cls), i.parent + ' ' + i.cls);
const buttons = await page.$$eval('.wsdash-chat-none-actions button', (els) => els.map((e) => e.textContent));
check('it offers a new manager and the existing Claude Code terminal', buttons.length === 2 && /New manager terminal/.test(buttons[0]) && /Coder/.test(buttons[1]), buttons);
await shot('chat-3-none');

await page.click('.wsdash-chat-none-actions button:has-text("Coder")');
await page.waitForSelector('.dialog-overlay:not(.hidden)', { timeout: 5000 });
const msg = await page.$eval('.dialog-overlay .dialog-message', (e) => e.textContent);
check('"Make … the manager" asks first', /Coder/.test(msg) && /manager/.test(msg), msg.slice(0, 120));
await page.click('.dialog-overlay .dialog-cancel');
await wait(300);
check('cancelling leaves the workspace without a manager', await page.evaluate(() => !window.__termivin.S.managerOf(window.__termivin.S.activeWorkspace())));

await page.click('.wsdash-chat-none-actions button:has-text("New manager terminal")');
await page.waitForSelector('#modal-overlay:not(.hidden)', { timeout: 5000 });
const modal = await page.evaluate(() => ({ role: document.getElementById('nt-role').value, mode: document.getElementById('nt-mode').value, type: document.getElementById('nt-type').value, cmd: document.getElementById('nt-command').value }));
check('the new-terminal dialog opens with the manager role chosen', modal.role === 'manager' && modal.type === 'claude', modal);
check('and with auto mode', modal.mode === 'auto' && /--permission-mode auto/.test(modal.cmd), modal);
await page.click('#nt-cancel');
await wait(300);

// one manager per workspace: giving the role to another terminal takes it from the first
const one = await page.evaluate(({ boss, coder }) => {
  const { S } = window.__termivin;
  S.setTerminalRole(boss, 'manager');
  S.setTerminalRole(coder, 'manager');
  const ws = S.activeWorkspace();
  const managers = ws.terminals.filter((t) => t.role === 'manager').map((t) => t.name);
  S.setTerminalRole(coder, 'worker'); // nothing is started from this
  return managers;
}, ids);
check('a workspace never has two managers', one.length === 1 && one[0] === 'Coder', one);

check('no page errors', errors.length === 0, errors);

await page.evaluate(() => {
  const { S, TM } = window.__termivin;
  const st = S.getState();
  for (const ws of st.workspaces) for (const t of ws.terminals) TM.disposeTerminal(t.id, t);
  st.workspaces = [];
  S.addWorkspace('Workspace 1');
  st.appView = 'ws';
  S.saveNowSync();
});
await page.reload();
await cdp.close();
console.log(fails ? `\nMANAGER CHAT: ${fails} FAILURE(S)` : '\nMANAGER CHAT: ALL PASSED');
process.exit(fails ? 1 : 0);
