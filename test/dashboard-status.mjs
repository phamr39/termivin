// E2E: what the workspace dashboard shows at a glance, against a dev instance.
//   npm run start:dev        (CDP on :9223, its own profile — wiped by this suite)
//   node test/dashboard-status.mjs 9223 [screenshot dir]
//
// Shell terminals stand in for the agents (no model is called): one per state
// a terminal can be in. Checks: a chip on the map says whether its terminal
// runs (lit, or a ghost outline) and in which state, in a word; chips never
// overlap, in a narrow half or with many terminals; "Agent messages" is the
// first card of the side column and shows who wrote to whom and what; the
// agent bus is folded where only Claude Code agents work, and opens where
// another kind of agent makes it matter.

import { chromium } from 'playwright-core';

const [, , port = '9223', SHOTS] = process.argv;
const cdp = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const ctx = cdp.contexts()[0];
const page = ctx.pages().find((p) => p.url().includes('index.html')) || ctx.pages()[0];
const ready = () => page.waitForFunction(() => window.__termivin && window.__termivin.WsSync, null, { timeout: 15000 });
await ready();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

let fails = 0;
const check = (name, ok, extra) => {
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok || extra === undefined ? '' : '  → ' + (typeof extra === 'string' ? extra : JSON.stringify(extra))));
  if (!ok) fails++;
};
const wait = (ms) => page.waitForTimeout(ms);
const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : null);
const keys = (id, text) => page.evaluate(([id, text]) => window.__termivin.TM.sendKeys(id, text), [id, text]);
async function until(fn, ms = 12000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await wait(300);
  }
  return false;
}
const isWin = process.platform === 'win32';

// --- a workspace with one terminal per state -----------------------------------------
const ids = await page.evaluate(() => {
  const { S, TM } = window.__termivin;
  const st = S.getState();
  for (const ws of st.workspaces) for (const t of ws.terminals) TM.disposeTerminal(t.id, t);
  st.workspaces = [];
  const ws = S.addWorkspace('Ocean Park');
  st.appView = 'ws';
  st.autoStartOnOpen = false;
  const add = (name, extra) => S.addTerminal(ws.id, { name, type: 'shell', cwd: window.termivin.homedir, command: '', restoreCommand: '', autoRestore: true, ...extra });
  const out = {
    ws: ws.id,
    boss: add('Boss', { role: 'manager' }).id, // starts by itself: idle
    api: add('Api', { role: 'worker' }).id, // will keep printing: working
    web: add('Web', { role: 'worker' }).id, // will show a permission question: approval
    docs: add('Docs', { role: 'worker' }).id, // never started: off
    mobile: add('Mobile', { role: 'worker' }).id, // minimized, not running: asleep
    infra: add('Infra', { role: 'worker' }).id, // started, then exits: exited
    notes: add('Notes').id, // a plain terminal, never started: off
  };
  S.findTerminal(out.mobile).meta.minimized = true;
  ws.view = 'dashboard';
  S.saveNowSync();
  return out;
});
await page.reload();
await ready();
await page.waitForFunction((id) => window.__termivin.TM.isRunning(id), ids.boss, { timeout: 20000 });
for (const k of ['api', 'web', 'infra']) {
  await page.evaluate(async (id) => {
    const { S, TM } = window.__termivin;
    await TM.spawnTerminal(S.findTerminal(id).meta, { useRestore: false });
  }, ids[k]);
}
await wait(3500);

// --- reading the dashboard ---------------------------------------------------------------
const chips = () => page.evaluate(() => {
  const box = document.getElementById('wsmap-canvas');
  const m = box.getBoundingClientRect();
  const list = [...box.querySelectorAll('.bm-node')].map((g) => {
    const body = g.querySelector('.bm-node-body');
    const r = body.getBoundingClientRect();
    const pin = g.querySelector('.bm-pin');
    const css = getComputedStyle(body);
    return {
      name: g.querySelector('.bm-node-name').textContent,
      cls: g.getAttribute('class').replace('bm-node ', ''),
      state: g.querySelector('.bm-node-state') ? g.querySelector('.bm-node-state').textContent : '',
      sub: g.querySelector('.bm-node-sub') ? g.querySelector('.bm-node-sub').textContent : '',
      title: g.querySelector('title') ? g.querySelector('title').textContent : '',
      pins: pin ? getComputedStyle(pin).display !== 'none' : false,
      dashed: css.strokeDasharray !== 'none',
      ledFilled: !g.querySelector('.bm-led-off'),
      x: r.x, y: r.y, w: r.width, h: r.height,
    };
  });
  let overlaps = 0;
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlaps++;
  }
  return {
    by: Object.fromEntries(list.map((c) => [c.name, c])),
    n: list.length,
    overlaps,
    outside: list.filter((c) => c.x < m.left - 1 || c.x + c.w > m.right + 1).length,
    layout: box.querySelector('svg').getAttribute('class'),
    viewH: Math.round(m.height),
    scrollH: box.scrollHeight,
    oldClasses: box.querySelectorAll('.bm-off').length,
  };
});
const side = () => page.evaluate(() => {
  const cards = [...document.querySelectorAll('.wsdash-side > .side-card')];
  const titleOf = (c) => (c.querySelector('.side-title, .side-fold-head') || c).textContent.replace(/\s+/g, ' ').trim();
  const bus = document.getElementById('wsdash-bus');
  const shown = (el) => !!el && el.getClientRects().length > 0;
  return {
    order: cards.map(titleOf),
    busFolded: bus.classList.contains('folded'),
    busBodyShown: shown(document.getElementById('wsdash-bus-body')),
    busExpanded: document.getElementById('wsdash-bus-toggle').getAttribute('aria-expanded'),
    busSub: document.getElementById('wsdash-bus-sub').textContent,
    busH: Math.round(bus.getBoundingClientRect().height),
    offBusChip: shown(document.querySelector('#wsdash-chips [data-f="off-bus"]')),
    bulk: document.getElementById('wsdash-bulk').textContent,
    legend: document.querySelector('.wsdash-legend').textContent.replace(/\s+/g, ' ').trim(),
    topicLegend: shown(document.getElementById('wsdash-lg-topic')),
    feedCount: document.getElementById('wsdash-feed-count').textContent,
    feed: [...document.querySelectorAll('#wsdash-feed .msg')].map((r) => ({
      cls: r.className,
      who: [...r.querySelectorAll('.msg-who')].map((w) => w.textContent),
      manager: [...r.querySelectorAll('.msg-who.is-manager')].map((w) => w.textContent),
      text: r.querySelector('.msg-text') ? r.querySelector('.msg-text').textContent : '',
      when: r.querySelector('.msg-when').textContent,
    })),
    feedEmpty: document.querySelector('#wsdash-feed .side-empty') ? document.querySelector('#wsdash-feed .side-empty').textContent : '',
  };
});

let s = await side();
check('"Agent messages" is the first card of the side column, the agent bus the last',
  /^Agent messages/.test(s.order[0]) && /^Terminals/.test(s.order[1]) && /Agent bus/.test(s.order[s.order.length - 1]), s.order);
check('with no message yet the card says what will show there', /No messages yet/.test(s.feedEmpty) && s.feed.length === 0, s.feedEmpty);

// --- states -------------------------------------------------------------------------------
const hook = (to, msg) => `'{"tool_name":"SendMessage","tool_input":{"to":"[Ocean Park] ${to}","message":"${msg}"}}' | termivin hook\r`;
await keys(ids.boss, hook('Api', 'Add the /health endpoint and report back when the tests pass'));
await wait(1200);
await keys(ids.boss, hook('Web', 'Rebase the login page on main, then run the e2e suite'));
await wait(1200);
await keys(ids.api, hook('Boss (manager)', 'Done: /health is in, 42 tests pass'));
await wait(1200);
await keys(ids.web, hook('Api', 'Which port does the dev server use now?'));
await wait(1500);
await keys(ids.boss, (isWin ? 'cls' : 'clear') + '\r');
if (isWin) {
  await keys(ids.api, 'cls; while ($true) { Get-Date -Format HH:mm:ss.fff; Start-Sleep -Milliseconds 400 }\r');
  await keys(ids.web, 'cls; Write-Host "Bash command"; Write-Host ""; Write-Host "  npm run e2e"; Write-Host ""; Write-Host "Do you want to proceed?"; Write-Host "$([char]0x276F) 1. Yes"; Write-Host "  2. No"; Start-Sleep 900\r');
} else {
  await keys(ids.api, 'clear; while true; do date +%T.%N; sleep 0.4; done\r');
  await keys(ids.web, "clear; printf 'Bash command\\n\\n  npm run e2e\\n\\nDo you want to proceed?\\n\\xe2\\x9d\\xaf 1. Yes\\n  2. No\\n'; sleep 900\r");
}
await keys(ids.infra, 'exit\r');
const status = (id) => page.evaluate((id) => window.__termivin.TM.getStatus(id), id);
check('the stand-ins reach their states', await until(async () =>
  (await status(ids.boss)) === 'idle' && (await status(ids.api)) === 'working' && (await status(ids.web)) === 'approval' && (await status(ids.infra)) === 'exited', 20000),
  [await status(ids.boss), await status(ids.api), await status(ids.web), await status(ids.infra)]);
await until(async () => {
  const by = (await chips()).by;
  return by.Boss.state === 'IDLE' && by.Web.state === 'APPROVAL' && by.Api.state === 'WORKING' && by.Infra.state === 'EXITED';
}, 8000);
await shot('status-1-states');

let c = await chips();
const B = c.by;
check('every terminal has a chip', c.n === 7 && Object.keys(B).length === 7, Object.keys(B));
check('running chips are lit: filled, solid border, pins in, glowing LED',
  ['Boss', 'Api', 'Web'].every((n) => /bm-running/.test(B[n].cls) && !/bm-stopped/.test(B[n].cls) && B[n].pins && !B[n].dashed && B[n].ledFilled),
  ['Boss', 'Api', 'Web'].map((n) => [n, B[n].cls, B[n].pins, B[n].dashed, B[n].ledFilled]));
check('chips that do not run are ghosts: dashed outline, no pins, an empty ring for the LED',
  ['Docs', 'Mobile', 'Infra', 'Notes'].every((n) => /bm-stopped/.test(B[n].cls) && !/bm-running/.test(B[n].cls) && !B[n].pins && B[n].dashed && !B[n].ledFilled),
  ['Docs', 'Mobile', 'Infra', 'Notes'].map((n) => [n, B[n].cls, B[n].pins, B[n].dashed, B[n].ledFilled]));
const states = Object.fromEntries(Object.entries(B).map(([k, v]) => [k, v.state]));
check('the state is on the chip in a word',
  JSON.stringify(states) === JSON.stringify({ Boss: 'IDLE', Api: 'WORKING', Web: 'APPROVAL', Docs: 'OFF', Mobile: 'ASLEEP', Infra: 'EXITED', Notes: 'OFF' }), states);
check('the state colours the chip: one class per state',
  /bm-st-idle/.test(B.Boss.cls) && /bm-st-working/.test(B.Api.cls) && /bm-st-approval/.test(B.Web.cls) && /bm-st-exited/.test(B.Infra.cls) && /bm-st-saved/.test(B.Docs.cls),
  Object.fromEntries(Object.entries(B).map(([k, v]) => [k, v.cls])));
check('the role stays next to it, and the bus is not mentioned where it is not in use',
  B.Boss.sub === 'manager' && B.Api.sub === 'worker' && !/bus/.test(Object.values(B).map((v) => v.sub).join(' ')) && c.oldClasses === 0,
  Object.fromEntries(Object.entries(B).map(([k, v]) => [k, v.sub])));
check('the tooltip says it in full', /^Boss — running — idle/.test(B.Boss.title) && /^Web — running — waiting for an approval/.test(B.Web.title) &&
  /^Mobile — not running — asleep/.test(B.Mobile.title) && /^Infra — not running — the process exited/.test(B.Infra.title) && /^Docs — not running\n/.test(B.Docs.title),
  [B.Boss.title, B.Web.title, B.Mobile.title, B.Infra.title, B.Docs.title].map((t) => t.split('\n')[0]));
check('no chip overlaps another or leaves the map', c.overlaps === 0 && c.outside === 0, [c.overlaps, c.outside, c.layout]);
s = await side();
check('the legend explains the ghost chip', /not running/.test(s.legend) && !s.topicLegend, s.legend);

// A terminal that starts changes from ghost to lit, one that stops goes back.
await page.evaluate(async (id) => {
  const { S, TM } = window.__termivin;
  await TM.spawnTerminal(S.findTerminal(id).meta, { useRestore: false });
}, ids.docs);
check('a terminal that starts lights up', await until(async () => /bm-running/.test((await chips()).by.Docs.cls)), (await chips()).by.Docs);
await page.evaluate((id) => window.__termivin.TM.stopTerminal(id), ids.docs);
check('a terminal that stops goes back to a ghost', await until(async () => /bm-stopped/.test((await chips()).by.Docs.cls)), (await chips()).by.Docs);

// --- agent messages -------------------------------------------------------------------------
s = await side();
check('the list shows who wrote to whom, newest first', s.feed.length === 4 &&
  JSON.stringify(s.feed.map((m) => m.who.join('>'))) === JSON.stringify(['Web>Api', 'Api>Boss', 'Boss>Web', 'Boss>Api']), s.feed.map((m) => m.who.join('>')));
check('…with the first line of what was said', s.feed[0].text === 'Which port does the dev server use now?' &&
  s.feed[3].text === 'Add the /health endpoint and report back when the tests pass', s.feed.map((m) => m.text));
check('…and when', s.feed.every((m) => /^\d+[smh]$|now|just/.test(m.when)), s.feed.map((m) => m.when));
check('the kind of message is told apart: work handed out, a report, agents asking each other',
  /msg-peer/.test(s.feed[0].cls) && /msg-report/.test(s.feed[1].cls) && /msg-task/.test(s.feed[2].cls) && /msg-task/.test(s.feed[3].cls), s.feed.map((m) => m.cls));
check('the manager is marked in a row', s.feed[1].manager.join() === 'Boss' && s.feed[2].manager.join() === 'Boss' && s.feed[0].manager.length === 0, s.feed.map((m) => m.manager));
check('the count is in the card\'s title', s.feedCount === '4', s.feedCount);
check('a message announces itself once: the mark is gone when the animation is over',
  await until(async () => (await side()).feed.every((m) => !/msg-new/.test(m.cls)), 5000), s.feed.map((m) => m.cls));

// hover points at the map
await page.hover('#wsdash-feed .msg:nth-child(2)'); // Api → Boss
const picked = await page.evaluate(() => [...document.querySelectorAll('#wsmap-canvas .bm-node.bm-pick .bm-node-name')].map((e) => e.textContent).sort());
const hot = await page.evaluate(() => document.querySelectorAll('#wsmap-canvas .bm-trace.bm-hot').length);
check('hovering a message rings its two chips and lights the trace between them', JSON.stringify(picked) === '["Api","Boss"]' && hot === 1, [picked, hot]);
await page.hover('#wsdash-search');
check('…and lets go when the pointer leaves', await page.evaluate(() => document.querySelectorAll('#wsmap-canvas .bm-pick, #wsmap-canvas .bm-trace.bm-hot').length) === 0);

// a new message comes in on top, once
await keys(ids.boss, hook('Api', 'One more thing: bump the version'));
check('a new message appears on top and announces itself', await until(async () => {
  const f = (await side()).feed;
  return f.length === 5 && f[0].text === 'One more thing: bump the version' && /msg-new/.test(f[0].cls) && f.slice(1).every((m) => !/msg-new/.test(m.cls));
}, 10000), (await side()).feed.map((m) => [m.text.slice(0, 20), m.cls]));
const topRow = await page.evaluateHandle(() => document.querySelector('#wsdash-feed .msg'));
await wait(3500); // two refresh ticks
check('the list is not rebuilt while nothing changes (a scrolled list stays put)',
  await page.evaluate((el) => document.querySelector('#wsdash-feed .msg') === el, topRow));
await shot('status-2-messages');

// --- the agent bus: folded where only Claude Code agents work ---------------------------------
s = await side();
check('the agent bus is one folded line in a workspace of Claude Code agents',
  s.busFolded && !s.busBodyShown && s.busExpanded === 'false' && /Codex/.test(s.busSub) && s.busH < 48, [s.busFolded, s.busBodyShown, s.busExpanded, s.busSub, s.busH]);
check('bus-only controls are out of the way there', !s.offBusChip && !/Auto-listen/.test(s.bulk) && !/Connect/.test(s.bulk), [s.offBusChip, s.bulk]);
await page.click('#wsdash-bus-toggle');
s = await side();
check('a click opens it: mail waiting and topics', !s.busFolded && s.busBodyShown && s.busExpanded === 'true' &&
  await page.isVisible('#wsdash-asks') && await page.isVisible('#wsdash-topics') && await page.isVisible('#wsdash-newtopic'), [s.busFolded, s.busBodyShown]);
check('the choice is remembered for the workspace', await page.evaluate(() => window.__termivin.S.activeWorkspace().dashBusOpen) === true);
await wait(2000); // a refresh tick must not fold it again
check('…and holds across refreshes', !(await side()).busFolded);
await page.click('#wsdash-bus-toggle');
check('a second click folds it', (await side()).busFolded && await page.evaluate(() => window.__termivin.S.activeWorkspace().dashBusOpen) === false);

// another kind of agent: the bus matters, so it opens by itself (when the owner has not chosen)
await page.evaluate((wsId) => {
  const { S } = window.__termivin;
  const ws = S.getWorkspace(wsId);
  delete ws.dashBusOpen;
  S.addTerminal(ws.id, { name: 'Dex', type: 'codex', cwd: window.termivin.homedir, command: 'codex', restoreCommand: 'codex', autoRestore: false });
}, ids.ws);
check('with a Codex terminal in the workspace the bus card opens by itself',
  await until(async () => { const x = await side(); return !x.busFolded && x.busBodyShown && x.busSub === ''; }, 8000), await side());
s = await side();
check('…and the bus controls are back', s.offBusChip, [s.offBusChip, s.bulk]);
c = await chips();
check('…and chips say where they stand on the bus again', c.by.Dex && c.by.Dex.sub === 'off the bus' && c.by.Dex.state === 'OFF', c.by.Dex);
await shot('status-3-bus');

// --- many terminals: rows, a scrolling map, still no overlap ------------------------------------
await page.evaluate((wsId) => {
  const { S } = window.__termivin;
  for (let i = 1; i <= 24; i++) S.addTerminal(wsId, { name: 'Svc' + i, type: 'shell', cwd: window.termivin.homedir, command: '', restoreCommand: '', autoRestore: false, role: 'worker' });
}, ids.ws);
check('32 terminals: every chip whole, none on top of another',
  await until(async () => { const x = await chips(); return x.n === 32 && x.overlaps === 0 && x.outside === 0; }, 8000), await chips().then((x) => [x.n, x.overlaps, x.outside]));
c = await chips();
check('…in rows, and the map scrolls instead of shrinking the chips', /bm-grid/.test(c.layout) && c.scrollH > c.viewH && Math.round(c.by.Boss.w) === 156, [c.layout, c.scrollH, c.viewH, c.by.Boss.w]);
check('the running ones still stand out among them',
  Object.values(c.by).filter((v) => /bm-running/.test(v.cls)).map((v) => v.name).sort().join() === 'Api,Boss,Web', Object.values(c.by).filter((v) => /bm-running/.test(v.cls)).map((v) => v.name));
await shot('status-4-many');

// --- the home map speaks the same language --------------------------------------------------------
await page.evaluate((wsId) => {
  const { S } = window.__termivin;
  const quiet = S.addWorkspace('Quiet');
  S.addTerminal(quiet.id, { name: 'Idle one', type: 'shell', cwd: window.termivin.homedir, command: '', restoreCommand: '', autoRestore: false });
  S.getState().activeWorkspaceId = wsId;
}, ids.ws);
await page.click('#home-item'); // no reload: the running terminals stay as they are
await wait(2500);
const home = async () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#home-map-canvas .bm-node')].map((g) =>
  [g.querySelector('.bm-node-name').textContent, g.getAttribute('class')])));
check('on the home map a workspace where nothing runs is a ghost too, one with running terminals is lit',
  await until(async () => { const h = await home(); return /bm-stopped/.test(h.Quiet || '') && /bm-running/.test(h['Ocean Park'] || ''); }, 20000), await home());
// Both maps are in the page now, the workspace's one hidden. A filter id they
// shared would resolve to the hidden map's, and the lit chips here would lose
// their body.
const filters = await page.evaluate(() => [...document.querySelectorAll('#home-map-canvas [filter]')].map((el) => {
  const id = (el.getAttribute('filter').match(/#([^)]+)/) || [])[1];
  const def = id && document.getElementById(id);
  return !!def && def.closest('svg') === el.closest('svg');
}));
check('each map uses its own filters: a hidden map cannot blank the chips of the visible one', filters.length > 0 && filters.every(Boolean), filters);
await shot('status-5-home');

check('no page errors', errors.length === 0, errors);

// leave the dev profile clean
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
console.log(fails ? `\nDASHBOARD STATUS: ${fails} FAILURE(S)` : '\nDASHBOARD STATUS: ALL PASSED');
process.exit(fails ? 1 : 0);
