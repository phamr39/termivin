// Workspace dashboard: the communication map gets the space (terminals as
// chips, topics as bus bars, traffic as glowing traces), and a slim side
// panel manages the bus — counts, topics + representative, token usage and
// the live activity feed. The old card grid lived here before; the canvas
// already shows all of that, so the dashboard now answers the one question
// the canvas can't: "how are my agents talking to each other?"

import * as S from './state.js';
import * as TM from './term-manager.js';
import * as Sleep from './sleep.js';
import { typeInfo, isAgentType, busMatters } from './presets.js';
import { remoteSetting, REMOTE_ALL } from '../shared/agent-launch.js';
import { BusMap } from './busmap.js';
import {
  getBusStats, getProcStats, getTokens,
  fmtTokens, fmtMem, fmtPct, fmtAgo, normCwd,
} from './dash-data.js';

let map = null;
let hooks = null; // { openInCanvas(termId), switchWorkspace(wsId), uiPrompt, uiConfirm, ... }
let refreshing = false;

// Filter state for the Terminals card — kept in module scope so it survives
// the 1.5s live tick (which never rebuilds the header, only redraws rows).
// Reset when the user leaves the dashboard.
let filterQuery = '';
let filterStatus = 'all';

// Only one row menu open at a time; stored so a second ⋯ click can toggle it
// and outside clicks can close it.
let rowMenuTermId = null;
let rowMenuOutside = null;

// The manager chat: the dashboard borrows the manager's live pane (the same
// way the peek overlay does) so the one agent you talk to sits next to the map.
// dockedId is the terminal whose pane is in the panel right now; chatManagerId
// is the manager the panel was drawn for (null: the workspace has none).
let dockedId = null;
let chatManagerId = null;
let lastStats = null; // the bus stats of the last refresh, to redraw the map while its width changes

export function initWorkspaceDashboard(uiHooks) {
  hooks = uiHooks;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// Full rebuild — on entering the view or when the terminal set changes.
export function renderWorkspaceDashboard() {
  const dash = document.getElementById('dashboard');
  const ws = S.activeWorkspace();
  if (!ws || ws.view !== 'dashboard') return;

  // The borrowed pane must be out of the tree before it is rebuilt. Typing is
  // not interrupted: if the pane had the keyboard, it gets it back below.
  const typing = dockedId && paneHasFocus(dockedId);
  const firstDock = !dockedId;
  releaseManagerChat();

  dash.innerHTML = `
    <div class="wsdash">
     <div class="wsdash-main" id="wsdash-main">
      <section class="wsdash-chat" id="wsdash-chat">
        <div class="wsdash-chat-bar">
          <span class="dot" id="wsdash-chat-dot"></span>
          <span class="wsdash-chat-title" id="wsdash-chat-title"></span>
          <span class="role-tag role-manager" id="wsdash-chat-tag">manager</span>
          <span class="wsdash-chat-sub" id="wsdash-chat-sub"></span>
          <span class="pane-spacer"></span>
          <button class="btn btn-ghost btn-sm" id="wsdash-chat-remote"></button>
          <button class="pane-btn" id="wsdash-chat-open" title="Open this terminal in the canvas">⤢</button>
          <button class="pane-btn" id="wsdash-chat-fold"></button>
        </div>
        <div class="wsdash-chat-body" id="wsdash-chat-body"></div>
      </section>
      <div class="wsdash-split" id="wsdash-split" role="separator" aria-orientation="vertical"
           aria-label="Width of the chat and the map" tabindex="0"
           title="Drag to resize · double-click for half and half"></div>
      <div class="wsdash-map">
        <div class="wsdash-map-canvas" id="wsmap-canvas"></div>
        <div class="wsdash-legend">
          <span class="lg"><span class="dot st-working"></span>working</span>
          <span class="lg"><span class="dot st-idle"></span>idle</span>
          <span class="lg"><span class="dot st-approval"></span>approval</span>
          <span class="lg"><span class="lg-off"></span>not running</span>
          <span class="lg"><span class="lg-trace"></span>messages</span>
          <span class="lg hidden" id="wsdash-lg-topic"><span class="lg-listen"></span>topic representative</span>
        </div>
        <div class="wsdash-map-empty hidden" id="wsmap-empty"></div>
      </div>
     </div>
      <aside class="wsdash-side">
        <section class="side-card side-card-feed" id="wsdash-feed-card">
          <div class="side-title"><span class="side-title-live"><span class="feed-live" id="wsdash-feed-live"></span>Agent messages</span>
            <span class="side-title-count" id="wsdash-feed-count"></span>
          </div>
          <div class="side-feed" id="wsdash-feed"></div>
        </section>
        <section class="side-card">
          <div class="side-title">Terminals
            <span class="side-title-count" id="wsdash-terms-shown"></span>
          </div>
          <div class="side-tiles" id="wsdash-tiles"></div>
          <div class="wsdash-filter">
            <input type="search" id="wsdash-search" class="side-search"
              placeholder="Filter by name or role…" spellcheck="false" />
            <div class="side-chips" id="wsdash-chips">
              <button class="side-chip active" data-f="all">All</button>
              <button class="side-chip" data-f="working">Working</button>
              <button class="side-chip" data-f="idle">Idle</button>
              <button class="side-chip" data-f="approval">Approval</button>
              <button class="side-chip" data-f="off-bus">Off bus</button>
              <button class="side-chip" data-f="exited">Exited</button>
              <button class="side-chip" data-f="saved">Saved</button>
            </div>
          </div>
          <div class="side-rows" id="wsdash-terms"></div>
          <div class="side-empty hidden" id="wsdash-terms-empty">
            No terminals match this filter.
          </div>
          <div class="side-bulk" id="wsdash-bulk"></div>
        </section>
        <section class="side-card">
          <div class="side-title">Tokens today</div>
          <div class="side-tokens" id="wsdash-tokens"></div>
        </section>
        <section class="side-card side-fold" id="wsdash-bus">
          <button type="button" class="side-title side-fold-head" id="wsdash-bus-toggle" aria-expanded="false" aria-controls="wsdash-bus-body">
            <span class="side-fold-name"><span class="side-fold-chev" aria-hidden="true">▸</span>Agent bus</span>
            <span class="side-fold-sub" id="wsdash-bus-sub"></span>
            <span class="side-title-count" id="wsdash-bus-count"></span>
          </button>
          <div class="side-fold-body" id="wsdash-bus-body">
            <div class="side-subtitle">Awaiting reply
              <span class="side-title-count" id="wsdash-asks-count"></span>
            </div>
            <div class="side-rows" id="wsdash-asks"></div>
            <div class="side-hint">Push types <code>termivin recv --wait 60</code> into the agent — press Enter yourself to run it.</div>
            <div class="side-subtitle">Topics
              <button class="btn btn-ghost btn-sm side-title-btn" id="wsdash-newtopic">+ New</button>
            </div>
            <div class="side-note hidden" id="wsdash-busnote">No agent is on the bus yet — press 🔗 on an agent pane to connect it.</div>
            <div class="side-rows" id="wsdash-topics"></div>
            <div class="side-hint">A topic reaches every agent here; other workspaces reach only its representative.</div>
          </div>
        </section>
      </aside>
    </div>`;

  map = new BusMap(document.getElementById('wsmap-canvas'), {
    mode: 'workspace',
    onNodeClick: (id) => {
      if (id.startsWith('ext:')) hooks.switchWorkspace(id.slice(4));
      else hooks.openInCanvas(id);
    },
  });

  // Wire the Terminals card's search + status chips once. Row rebuilds run on
  // the 1.5s live tick without touching the header, so handlers here survive.
  const search = document.getElementById('wsdash-search');
  search.value = filterQuery;
  search.addEventListener('input', () => {
    filterQuery = search.value.trim().toLowerCase();
    refreshWorkspaceDashboard(true);
  });
  const chipRow = document.getElementById('wsdash-chips');
  for (const chip of chipRow.querySelectorAll('.side-chip')) {
    chip.classList.toggle('active', chip.dataset.f === filterStatus);
    chip.addEventListener('click', () => {
      filterStatus = chip.dataset.f;
      for (const c of chipRow.querySelectorAll('.side-chip')) {
        c.classList.toggle('active', c.dataset.f === filterStatus);
      }
      refreshWorkspaceDashboard(true);
    });
  }

  document.getElementById('wsdash-newtopic').addEventListener('click', async () => {
    const name = await hooks.uiPrompt(
      'Topic name (agents everywhere can reach it as #name):',
      { title: 'New topic', okLabel: 'Create' });
    if (!name) return;
    const res = await window.termivin.busTopicCreate({ name, spaceId: ws.id });
    if (!res.ok) await hooks.uiAlert(res.error, { title: 'Could not create topic' });
    refreshWorkspaceDashboard(true);
  });

  document.getElementById('wsdash-bus-toggle').addEventListener('click', () => {
    ws.dashBusOpen = document.getElementById('wsdash-bus').classList.contains('folded');
    S.scheduleSave();
    if (lastStats) drawBusCard(ws, lastStats);
  });

  document.getElementById('wsdash-chat-open').addEventListener('click', () => {
    if (chatManagerId) hooks.openInCanvas(chatManagerId);
  });
  document.getElementById('wsdash-chat-remote').addEventListener('click', () => {
    const cur = S.activeWorkspace();
    if (cur) hooks.setAgentRemote(cur.id);
  });
  document.getElementById('wsdash-chat-fold').addEventListener('click', () => {
    ws.dashChatFolded = !ws.dashChatFolded;
    S.scheduleSave();
    renderWorkspaceDashboard();
  });
  wireChatSplit(ws);
  drawManagerChat(ws, { focus: typing || firstDock });

  refreshWorkspaceDashboard(true);
}

// --- chat | map: two halves, with a bar to drag between them --------------------

const SPLIT_DEFAULT = 0.5; // the chat's share of the width
const CHAT_MIN_PX = 320;
const MAP_MIN_PX = 240;

function chatSplit(ws) {
  const v = Number(ws.dashChatSplit);
  return v >= 0.15 && v <= 0.85 ? v : SPLIT_DEFAULT;
}

function wireChatSplit(ws) {
  const split = document.getElementById('wsdash-split');
  const main = document.getElementById('wsdash-main');
  const chat = document.getElementById('wsdash-chat');
  if (!split || !main || !chat) return;

  // The share goes through a CSS variable, so the folded and the no-manager
  // states can still give the chat their own width.
  const show = (frac) => {
    chat.style.setProperty('--chat-split', (frac * 100).toFixed(1) + '%');
    split.setAttribute('aria-valuenow', String(Math.round(frac * 100)));
  };
  // Neither half may be dragged away: the limits follow the room there is.
  const clamp = (frac) => {
    const w = main.getBoundingClientRect().width || 1;
    const lo = Math.min(SPLIT_DEFAULT, CHAT_MIN_PX / w);
    const hi = Math.max(SPLIT_DEFAULT, 1 - MAP_MIN_PX / w);
    return Math.min(hi, Math.max(lo, frac));
  };
  const keep = (frac) => {
    ws.dashChatSplit = Math.round(clamp(frac) * 1000) / 1000;
    show(ws.dashChatSplit);
    S.scheduleSave();
    if (dockedId) TM.fitTerminal(dockedId);
    refreshWorkspaceDashboard(true);
  };
  show(chatSplit(ws));

  split.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    split.setPointerCapture(e.pointerId);
    main.classList.add('resizing');
    const rect = main.getBoundingClientRect();
    let frac = chatSplit(ws);
    let raf = 0;
    const move = (ev) => {
      frac = clamp((ev.clientX - rect.left) / (rect.width || 1));
      show(frac);
      // the map follows the bar; the terminal refits by itself (it watches its size)
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (lastStats) drawMap(ws, lastStats); });
    };
    const done = () => {
      split.removeEventListener('pointermove', move);
      split.removeEventListener('pointerup', done);
      split.removeEventListener('pointercancel', done);
      main.classList.remove('resizing');
      keep(frac);
    };
    split.addEventListener('pointermove', move);
    split.addEventListener('pointerup', done);
    split.addEventListener('pointercancel', done);
  });
  split.addEventListener('dblclick', () => keep(SPLIT_DEFAULT));
  split.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    keep(chatSplit(ws) + (e.key === 'ArrowLeft' ? -0.02 : 0.02));
  });
}

// --- manager chat -----------------------------------------------------------

function paneHasFocus(termId) {
  const rt = TM.getRuntime(termId);
  return !!(rt && rt.pane && rt.pane.contains(document.activeElement));
}

// Give the borrowed pane back to the canvas. Called before every rebuild and
// by the UI whenever the dashboard is not what is on screen.
export function releaseManagerChat() {
  const id = dockedId;
  dockedId = null;
  if (!id) return;
  const rt = TM.getRuntime(id);
  if (!rt || !rt.pane.classList.contains('docked')) return;
  rt.pane.classList.remove('docked');
  // the peek overlay may have taken the pane since — then it is its to return
  if (rt.pane.parentElement && rt.pane.parentElement.id === 'peek-body') return;
  rt.pane.classList.remove('peeked');
  rt.pane.classList.add('hidden'); // the canvas decides when it shows again
  document.getElementById('panes').appendChild(rt.pane);
}

const CHAT_STATUS = {
  working: 'working…',
  idle: 'ready — type below',
  approval: 'is asking you something',
  saved: 'not started',
  exited: 'stopped',
};

function drawChatHead(ws) {
  const title = document.getElementById('wsdash-chat-title');
  if (!title) return;
  // Which agents are on the owner's phone (Remote Control): every agent, or
  // only the manager.
  const remote = document.getElementById('wsdash-chat-remote');
  const all = remoteSetting(ws) === REMOTE_ALL;
  remote.textContent = all ? '📱 every agent' : '📱 manager only';
  remote.title = (all
    ? 'Remote Control is on for every agent of this workspace: each one is in the Claude app as "[' + ws.name + '] <terminal>", and you answer its permission questions there.'
    : 'Remote Control is on for the manager only: a worker\'s permission question goes to the manager, which asks you in its own conversation.')
    + '\nClick to change.';
  const m = S.managerOf(ws);
  const dot = document.getElementById('wsdash-chat-dot');
  const sub = document.getElementById('wsdash-chat-sub');
  if (!m) {
    dot.className = 'dot st-saved';
    title.textContent = 'Manager';
    sub.textContent = 'none in this workspace yet';
    return;
  }
  const status = TM.getStatus(m.id);
  dot.className = 'dot st-' + status;
  title.textContent = m.name;
  const parts = [CHAT_STATUS[status] || status];
  // the name this conversation has in the Claude app (Remote Control)
  if (TM.isRunning(m.id) && m.agentSession) parts.push(`in the Claude app: “${m.agentSession}”`);
  sub.textContent = parts.join(' · ');
  sub.title = sub.textContent;
}

function drawManagerChat(ws, { focus = false } = {}) {
  const box = document.getElementById('wsdash-chat');
  const body = document.getElementById('wsdash-chat-body');
  if (!box || !body) return;
  const m = S.managerOf(ws);
  chatManagerId = m ? m.id : null;
  const folded = !!m && !!ws.dashChatFolded;
  box.classList.toggle('no-manager', !m);
  box.classList.toggle('folded', folded);
  document.getElementById('wsdash-chat-tag').classList.toggle('hidden', !m);
  document.getElementById('wsdash-chat-open').classList.toggle('hidden', !m);
  const fold = document.getElementById('wsdash-chat-fold');
  fold.classList.toggle('hidden', !m);
  fold.textContent = folded ? '▸' : '◂';
  fold.title = folded ? 'Show the chat with the manager' : 'Hide the chat (the map gets the room)';
  drawChatHead(ws);

  if (!m) {
    body.replaceChildren(noManagerNote(ws));
    return;
  }
  if (folded) return;

  const rt = TM.ensureRuntime(m);
  if (rt.pane.parentElement && rt.pane.parentElement.id === 'peek-body') return; // the peek overlay has it
  rt.pane.classList.add('peeked', 'docked');
  rt.pane.classList.remove('hidden', 'fullscreen');
  body.appendChild(rt.pane);
  dockedId = m.id;
  requestAnimationFrame(() => {
    if (dockedId !== m.id) return;
    TM.fitTerminal(m.id);
    if (focus) TM.focusTerminal(m.id);
  });
  if (focus) Sleep.wakeOnOpen(m.id).catch(() => {}); // a manager that has not started yet starts when you look at it
}

function noManagerNote(ws) {
  const box = el('div', 'wsdash-chat-none');
  box.appendChild(el('div', 'wsdash-chat-none-text',
    'Give one Claude Code terminal the manager role and this panel becomes your chat with it: '
    + 'you talk to the manager here (or in the Claude app), and it runs the other terminals. '
    + 'A manager starts as soon as it has the role, and again every time Termivin opens.'));
  const row = el('div', 'wsdash-chat-none-actions');
  const add = el('button', 'btn btn-primary btn-sm', '＋ New manager terminal');
  add.addEventListener('click', () => hooks.newManager());
  row.appendChild(add);
  for (const t of ws.terminals.filter((x) => x.type === 'claude' && !x.external).slice(0, 4)) {
    const b = el('button', 'btn btn-ghost btn-sm', `Make “${t.name}” the manager`);
    b.addEventListener('click', () => hooks.makeManager(t.id));
    row.appendChild(b);
  }
  box.appendChild(row);
  return box;
}

// Light refresh — called from the 1.5s live tick while the view is open.
export async function refreshWorkspaceDashboard(force = false) {
  const ws = S.activeWorkspace();
  if (!ws || ws.view !== 'dashboard') return;
  if (!document.getElementById('wsmap-canvas')) return renderWorkspaceDashboard();
  // the manager changed (role given, taken away, terminal closed): redraw the chat
  const manager = S.managerOf(ws);
  if ((manager ? manager.id : null) !== chatManagerId) return renderWorkspaceDashboard();
  drawChatHead(ws);
  if (refreshing && !force) return;
  refreshing = true;
  try {
    const [stats, proc, tok] = await Promise.all([getBusStats(), getProcStats(), getTokens()]);
    lastStats = stats;
    drawMap(ws, stats);
    drawTiles(ws, proc);
    drawTermRows(ws, proc, tok, stats);
    drawBulkActions(ws, stats);
    drawFeed(ws, stats);
    drawBusCard(ws, stats);
    drawAwaitingReply(ws, stats);
    drawTopics(ws, stats);
    drawTokens(ws, tok);
  } finally {
    refreshing = false;
  }
}

// A terminal that runs, whatever it is doing (see TM.getStatus).
const RUNNING = new Set(['working', 'idle', 'approval', 'attached']);

function agentInfo(stats, termId) {
  return stats.agents.find((a) => a.id === termId) || null;
}

// "Connected" for the map and the filters. A TermiAgent always is: it talks to
// the other Claude Code agents through Claude Code's own messages, whether or
// not it also uses the bus (which is for Codex and other agents).
function onBusOf(t, a) {
  if (t.role) return true;
  const traffic = a ? a.traffic : { sent: 0, recv: 0 };
  return !!(a && (a.registered || a.pending || traffic.sent + traffic.recv > 0));
}

function drawMap(ws, stats) {
  const termIds = new Set(ws.terminals.map((t) => t.id));
  const nodes = ws.terminals.map((t) => {
    const info = typeInfo(t.external ? 'external' : t.type);
    const a = agentInfo(stats, t.id);
    const traffic = a ? a.traffic : { sent: 0, recv: 0 };
    const role = a && a.role;
    // "On the bus" is anything the bus has actually touched: a registered
    // role, past traffic, or mail waiting. Every Termivin terminal hears
    // topic broadcasts, so a node with traces must never read as offline.
    const onBus = onBusOf(t, a);
    // a Claude Code terminal with no other kind of agent around: the bus has
    // nothing for it, so "off the bus" would be a false alarm
    const noBus = (t.type === 'claude' || !!t.role) && !busMatters(ws, t);
    // Whether it runs is what the chip shows first (lit, or a ghost outline);
    // the word on it says which kind: working / idle / approval when it
    // runs, off / asleep / exited when it does not.
    const status = TM.getStatus(t.id);
    const stopped = !RUNNING.has(status);
    const asleep = stopped && Sleep.isAsleep(t);
    const state = status === 'saved' ? (asleep ? 'asleep' : 'off') : status;
    const runs = stopped
      ? 'not running' + (asleep ? ' — asleep, starts when you open it' : status === 'exited' ? ' — the process exited' : '')
      : 'running — ' + (status === 'approval' ? 'waiting for an approval' : status);
    // The bus is only worth a word where it is in use (another kind of agent
    // in the workspace, or traces of this terminal on it).
    const busWord = onBus ? 'on the bus' : t.external ? 'external window' : busMatters(ws, t) ? 'off the bus'
      : noBus ? 'no role' : info.label;
    return {
      id: t.id,
      label: t.name,
      icon: info.icon,
      color: info.color,
      status,
      state,
      stopped,
      sub: t.role || role || busWord,
      badge: a && a.pending ? '✉ ' + a.pending : null,
      title: `${t.name} — ${runs}\n${info.label}${t.role ? '\nTermiAgent ' + t.role + ' — talks through Claude Code messages' : role ? '\nrole: ' + role : ''}\nsent ${traffic.sent} · received ${traffic.recv}\n${onBus ? '' : noBus ? '(give it a TermiAgent role from its ⋯ menu to let it talk to the other Claude Code agents)\n' : '(not on the bus — press 🔗 on the pane to connect)\n'}click to open in canvas`,
    };
  });

  // aggregate cross-workspace traffic into one dim chip per other workspace
  const extLinks = new Map(); // spaceId -> { name, count, peer }
  const links = [];
  const seenPairs = new Set();
  for (const l of stats.links) {
    const aIn = termIds.has(l.from);
    const bIn = termIds.has(l.to);
    if (aIn && bIn) {
      const k = l.from < l.to ? l.from + '|' + l.to : l.to + '|' + l.from;
      if (seenPairs.has(k)) {
        const existing = links.find((x) => (x.a + '|' + x.b === k) || (x.b + '|' + x.a === k));
        if (existing) existing.count += l.count;
      } else {
        seenPairs.add(k);
        links.push({ a: l.from, b: l.to, count: l.count, kind: 'traffic' });
      }
    } else if (aIn || bIn) {
      const local = aIn ? l.from : l.to;
      const remote = aIn ? l.to : l.from;
      const rInfo = stats.agents.find((x) => x.id === remote);
      // The other end is a terminal that no longer exists (closed, or removed
      // by the manager), or one of ours the roster has not caught up on: that
      // is not another workspace, and there is nothing to draw.
      if (!rInfo || rInfo.space === ws.id) continue;
      const spaceId = rInfo.space;
      const cur = extLinks.get(spaceId) || {
        name: rInfo.spaceName, count: 0, locals: new Map(),
      };
      cur.count += l.count;
      cur.locals.set(local, (cur.locals.get(local) || 0) + l.count);
      extLinks.set(spaceId, cur);
    }
  }
  for (const [spaceId, x] of extLinks) {
    const id = 'ext:' + spaceId;
    nodes.push({
      id,
      label: x.name,
      icon: '⇄',
      color: '#b48ce8',
      status: 'attached',
      stopped: false,
      sub: 'other workspace',
      dim: true,
      title: `Cross-workspace traffic with "${x.name}"\nclick to switch there`,
    });
    for (const [local, count] of x.locals) {
      links.push({ a: local, b: id, count, kind: 'traffic' });
    }
  }

  // topics of this workspace as central bus bars; the hub itself signals "every
  // agent here hears it", so no dashed listen line per agent is drawn — a
  // full-mesh of dashed lines converging on one hub turns the map into
  // spaghetti even with only a handful of agents. The only per-topic wire we
  // still draw is a single subtle "rep" line so the representative is visible
  // without having to read the sub-text.
  const hubs = stats.topics
    .filter((t) => t.spaceId === ws.id)
    .map((t) => ({
      id: 'topic:' + t.id,
      label: t.name,
      sub: t.effectiveRepName ? 'rep: ' + t.effectiveRepName : 'no representative',
      title: `#${t.name}\nEvery agent here hears it; outside workspaces reach ${t.effectiveRepName || '(nobody)'}.`,
    }));
  for (const t of stats.topics.filter((t) => t.spaceId === ws.id)) {
    if (t.effectiveRepId && termIds.has(t.effectiveRepId)) {
      links.push({ a: t.effectiveRepId, b: 'topic:' + t.id, count: 0, kind: 'rep' });
    }
  }

  map.render(nodes, hubs, links);
  const topicLegend = document.getElementById('wsdash-lg-topic');
  if (topicLegend) topicLegend.classList.toggle('hidden', !hubs.length);
  map.topicByName = Object.fromEntries(
    stats.topics.filter((t) => t.spaceId === ws.id).map((t) => [t.name, 'topic:' + t.id]));

  // The centered overlay only appears when the map is truly empty (nothing it
  // could cover); the "nobody on the bus" nudge lives in the side panel.
  const empty = document.getElementById('wsmap-empty');
  if (!ws.terminals.length) {
    empty.classList.remove('hidden');
    empty.textContent = 'No terminals yet — create one to see it on the map.';
  } else {
    empty.classList.add('hidden');
  }
  const note = document.getElementById('wsdash-busnote');
  if (note) {
    const anyOnBus = stats.agents.some((a) => a.space === ws.id &&
      (a.registered || a.pending || (a.traffic && a.traffic.sent + a.traffic.recv > 0)));
    note.classList.toggle('hidden', anyOnBus || !ws.terminals.some((t) => busMatters(ws, t)));
  }
}

function drawTiles(ws, proc) {
  const box = document.getElementById('wsdash-tiles');
  let working = 0, idle = 0, approval = 0, off = 0;
  for (const t of ws.terminals) {
    const st = TM.getStatus(t.id);
    if (st === 'working') working++;
    else if (st === 'idle' || st === 'attached') idle++;
    else if (st === 'approval') approval++;
    else off++;
  }
  let cpu = 0, mem = 0;
  for (const t of ws.terminals) {
    const s = proc.byKey[t.id];
    if (s) { cpu += s.cpu; mem += s.mem; }
  }
  box.innerHTML = '';
  const tile = (label, value, cls = '') => {
    const d = el('div', 'side-tile ' + cls);
    d.append(el('div', 'side-tile-v', String(value)), el('div', 'side-tile-l', label));
    box.appendChild(d);
  };
  tile('total', ws.terminals.length);
  tile('working', working, working ? 'tile-working' : '');
  tile('idle', idle, idle ? 'tile-idle' : '');
  tile('approval', approval, approval ? 'tile-approval' : '');
  tile('off', off);
  tile('CPU', fmtPct(cpu), '');
  tile('RAM', fmtMem(mem), '');
}

// Does a terminal pass the current search + status filter? Kept separate so
// bulk actions can reuse it — "Stop all idle" respects the filter chip.
function matchesFilter(t, agentInfoMap) {
  const st = TM.getStatus(t.id);
  const a = agentInfoMap.get(t.id) || null;
  const traffic = a ? a.traffic : { sent: 0, recv: 0 };
  const onBus = onBusOf(t, a);
  if (filterStatus !== 'all') {
    if (filterStatus === 'off-bus') {
      if (t.external || onBus || !busMatters(S.activeWorkspace(), t)) return false;
    } else if (filterStatus !== st) {
      return false;
    }
  }
  if (filterQuery) {
    const hay = (t.name + ' ' + (a && a.role ? a.role : '')).toLowerCase();
    if (!hay.includes(filterQuery)) return false;
  }
  return true;
}

function drawTermRows(ws, proc, tok, stats) {
  const box = document.getElementById('wsdash-terms');
  const empty = document.getElementById('wsdash-terms-empty');
  const countEl = document.getElementById('wsdash-terms-shown');
  box.innerHTML = '';
  const agentInfoMap = new Map((stats.agents || []).map((a) => [a.id, a]));
  const filtered = ws.terminals.filter((t) => matchesFilter(t, agentInfoMap));

  if (countEl) {
    // "3 of 12" when a filter is on; just the total when nothing is filtered.
    const showing = filtered.length;
    const total = ws.terminals.length;
    countEl.textContent = (filterQuery || filterStatus !== 'all') && showing !== total
      ? `${showing} of ${total}` : total ? String(total) : '';
  }

  if (!filtered.length) {
    empty.classList.remove('hidden');
    empty.textContent = ws.terminals.length
      ? 'No terminals match this filter.'
      : 'No terminals yet — create one to see it here.';
    return;
  }
  empty.classList.add('hidden');

  for (const t of filtered) {
    const info = typeInfo(t.external ? 'external' : t.type);
    const st = TM.getStatus(t.id);
    const s = proc.byKey[t.id];
    const a = agentInfoMap.get(t.id);
    const traffic = a ? a.traffic : { sent: 0, recv: 0 };
    const onBus = onBusOf(t, a);

    const row = el('div', 'side-row');
    const dot = el('span', 'dot st-' + st);
    const icon = el('span', 'side-row-icon', info.icon);
    icon.style.color = info.color;
    const name = el('span', 'side-row-name', t.name);
    const metrics = el('span', 'side-row-metrics',
      s ? `${fmtPct(s.cpu)} · ${fmtMem(s.mem)}` : '—');
    row.append(dot, icon, name);
    if (t.autoListen && isAgentType(t.type) && !t.external) {
      const listenMark = el('span', 'side-row-listen', '🎧');
      listenMark.title = 'Auto-listen for mail is on';
      row.append(listenMark);
    }
    if (Sleep.isAsleep(t)) {
      const zz = el('span', 'side-row-listen', '💤');
      zz.title = 'Asleep — starts again when you open it';
      row.append(zz);
    }
    row.append(metrics);

    if (st === 'approval') {
      // quick approve/deny without leaving the map
      const yes = el('button', 'btn btn-approve btn-sm side-approve', '✓');
      yes.title = 'Approve';
      yes.addEventListener('click', (e) => {
        e.stopPropagation();
        TM.approve(t.id, true);
        refreshWorkspaceDashboard(true);
      });
      const no = el('button', 'btn btn-deny btn-sm side-approve', '✗');
      no.title = 'Deny';
      no.addEventListener('click', (e) => {
        e.stopPropagation();
        TM.approve(t.id, false);
        refreshWorkspaceDashboard(true);
      });
      row.append(yes, no);
      row.classList.add('side-row-approval');
    }

    // Per-row ⋯ button — opens a menu with all the pane-level actions so the
    // dashboard is enough to manage many agents without opening each pane.
    const more = el('button', 'side-row-more', '⋯');
    more.title = 'Actions';
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      openAgentRowMenu(t.id, more, { onBus, isRunning: TM.isRunning(t.id), meta: t, agent: a });
    });
    row.append(more);

    const tips = [
      t.name,
      info.label + (a && a.role ? ' · ' + a.role : ''),
      onBus
        ? `sent ${traffic.sent} · received ${traffic.recv}` + (a && a.pending ? ` · ${a.pending} unread` : '')
        : (isAgentType(t.type) && !t.external ? 'not on the bus' : ''),
      'click to open in canvas',
    ].filter(Boolean);
    row.title = tips.join('\n');
    row.addEventListener('click', () => hooks.openInCanvas(t.id));
    box.appendChild(row);
  }
}

// Small action menu anchored under the ⋯ button on a terminal row. Same
// closing dance as the pane's ⋯ menu — a second click on the same anchor
// toggles, any outside click dismisses.
function openAgentRowMenu(termId, anchor, ctx) {
  const reopening = rowMenuTermId === termId;
  closeRowMenu();
  if (reopening) return;

  // Distinct class from ui.js's .pane-menu so closeRowMenu() below never rips
  // an open pane menu off the DOM as a side effect. Styling piggybacks on
  // .pane-menu via a shared selector in styles.css.
  const menu = el('div', 'pane-menu dash-row-menu');
  const add = (label, fn, danger = false) => {
    const item = el('button', 'pane-menu-item' + (danger ? ' pane-menu-danger' : ''), label);
    item.addEventListener('click', () => {
      closeRowMenu();
      fn();
    });
    menu.appendChild(item);
  };

  const meta = ctx.meta;
  add('👁   Open in canvas', () => hooks.openInCanvas(termId));
  add('✎   Rename…', () => hooks.renameTerm(termId));
  if (!meta.external && isAgentType(meta.type)) {
    if (ctx.agent && ctx.agent.pending) {
      add(`📬   Push (${ctx.agent.pending} unread)`, () => hooks.nudgeAgent(termId));
    } else {
      add('📬   Push recv into pane', () => hooks.nudgeAgent(termId));
    }
    if (!ctx.onBus && busMatters(S.activeWorkspace(), meta)) add('🔗   Connect to bus', () => hooks.connectAgent(termId));
    const listening = hooks.isAutoListen(termId);
    add(listening
      ? '🎧   Auto-listen: ON — click to turn off'
      : '🎧   Auto-listen for mail…',
      () => hooks.toggleAutoListen(termId, !listening));
  }
  menu.appendChild(el('div', 'pane-menu-sep'));
  if (!meta.external) {
    if (ctx.isRunning) {
      add('■   Stop process', () => hooks.stopTerm(termId));
    } else {
      add('↻   Restart', () => hooks.restartTerm(termId));
    }
  }
  const cwd = meta.cwd;
  if (cwd) add('📁   Open folder', () => hooks.revealFolder(cwd));
  menu.appendChild(el('div', 'pane-menu-sep'));
  add('✕   Remove terminal', () => hooks.removeTerm(termId), true);

  document.body.appendChild(menu);
  rowMenuTermId = termId;

  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth;
  menu.style.left = Math.max(6, Math.min(r.right - w, window.innerWidth - w - 6)) + 'px';
  menu.style.top = Math.min(r.bottom + 4, window.innerHeight - menu.offsetHeight - 6) + 'px';

  rowMenuOutside = (e) => {
    if (menu.contains(e.target) || e.target === anchor) return;
    closeRowMenu();
  };
  window.addEventListener('mousedown', rowMenuOutside, true);
}

function closeRowMenu() {
  document.querySelectorAll('.dash-row-menu').forEach((m) => m.remove());
  rowMenuTermId = null;
  if (rowMenuOutside) {
    window.removeEventListener('mousedown', rowMenuOutside, true);
    rowMenuOutside = null;
  }
}

// Common one-click ops surfaced at the bottom of the Terminals card. Only
// buttons whose target set is non-empty are drawn — a "Restore 0 saved" would
// just be noise. Every bulk button is gated on a uiConfirm so a stray click
// on an eleven-agent workspace never nukes work by accident.
function drawBulkActions(ws, stats) {
  const box = document.getElementById('wsdash-bulk');
  if (!box) return;
  box.innerHTML = '';
  const agentInfoMap = new Map((stats.agents || []).map((a) => [a.id, a]));
  const isAgent = (t) => !t.external && isAgentType(t.type);

  // Minimized ones are asleep on purpose (sleep.js) — they start when opened.
  const savedAgents = ws.terminals.filter((t) => isAgent(t) && !t.minimized && !TM.isRunning(t.id));
  const mailAgents = ws.terminals.filter((t) => {
    const a = agentInfoMap.get(t.id);
    return isAgent(t) && TM.isRunning(t.id) && a && a.pending > 0;
  });
  const offBusAgents = ws.terminals.filter((t) => {
    const a = agentInfoMap.get(t.id);
    const traffic = a ? a.traffic : { sent: 0, recv: 0 };
    const onBus = onBusOf(t, a);
    return isAgent(t) && TM.isRunning(t.id) && !onBus && busMatters(ws, t);
  });

  const btn = (label, cls, onClick) => {
    const b = el('button', 'btn btn-sm side-bulk-btn ' + cls, label);
    b.addEventListener('click', onClick);
    return b;
  };

  if (savedAgents.length) {
    box.appendChild(btn(`⚡ Restore ${savedAgents.length} saved`, 'btn-primary',
      async () => {
        const ok = await hooks.uiConfirm(
          `Restore ${savedAgents.length} saved terminal(s) with their restore command?`,
          { title: 'Restore all saved', okLabel: 'Restore' });
        if (!ok) return;
        for (const t of savedAgents) await TM.spawnTerminal(t, { useRestore: true });
        hooks.renderAll();
      }));
  }
  if (mailAgents.length) {
    box.appendChild(btn(`📬 Push ${mailAgents.length} with mail`, 'btn-primary',
      async () => {
        const ok = await hooks.uiConfirm(
          `Type "termivin recv --wait 60" into ${mailAgents.length} agent pane(s)? The command is typed but not submitted — press Enter yourself in each pane.`,
          { title: 'Push all with unread mail', okLabel: 'Push all' });
        if (!ok) return;
        for (const t of mailAgents) await hooks.nudgeAgent(t.id);
      }));
  }
  if (offBusAgents.length) {
    box.appendChild(btn(`🔗 Connect ${offBusAgents.length} off-bus`, 'btn-ghost',
      async () => {
        const ok = await hooks.uiConfirm(
          `Type the bus connect prompt into ${offBusAgents.length} agent pane(s) that aren't registered yet? The prompt is typed but not submitted.`,
          { title: 'Connect all off-bus', okLabel: 'Connect all' });
        if (!ok) return;
        for (const t of offBusAgents) await hooks.connectAgent(t.id);
      }));
  }
  // auto-listen polls the bus: nothing to offer a Claude Code terminal that
  // has no other kind of agent to talk to
  const listenCandidates = ws.terminals.filter(
    (t) => isAgent(t) && TM.isRunning(t.id) && !t.autoListen && busMatters(ws, t));
  if (listenCandidates.length) {
    box.appendChild(btn(`🎧 Auto-listen on ${listenCandidates.length}`, 'btn-ghost',
      async () => {
        const ok = await hooks.uiConfirm(
          `Turn on auto-listen for ${listenCandidates.length} agent(s)? Whenever mail arrives and the pane is safely idle, Termivin will type \`termivin recv --wait 60\` AND press Enter for each. Use this only when you're sure the agents come back to a clean prompt.`,
          { title: 'Enable auto-listen everywhere', okLabel: 'Turn it on' });
        if (!ok) return;
        for (const t of listenCandidates) hooks.setAutoListen(t.id, true);
        hooks.renderAll();
      }));
  }
}

// Open asks (kind='ask' the recipient hasn't replied to yet) + agents with
// unread mail waiting in their bus queue. Every row has a Push button that
// types `termivin recv --wait 60` into the recipient's pane — the fix for the
// "agent stops responding after a while" problem, which really is "the agent
// forgot to poll and the message is sitting in its queue unread".
function drawAwaitingReply(ws, stats) {
  const box = document.getElementById('wsdash-asks');
  const countEl = document.getElementById('wsdash-asks-count');
  if (!box) return;
  box.innerHTML = '';
  const termIds = new Set(ws.terminals.map((t) => t.id));
  const asks = (stats.openAsks || []).filter(
    (a) => termIds.has(a.to) || termIds.has(a.from));
  // Roll in "has unread mail but no explicit ask waiting" so the same panel
  // covers both cases: an outright question, and a note that just piled up.
  const seenAgents = new Set(asks.map((a) => a.to));
  const mailOnly = stats.agents.filter(
    (a) => a.space === ws.id && a.pending > 0 && !seenAgents.has(a.id));

  const total = asks.length + mailOnly.length;
  if (countEl) countEl.textContent = total ? String(total) : '';
  const folded = document.getElementById('wsdash-bus-count');
  if (folded) folded.textContent = total ? String(total) : '';
  if (!total) {
    box.appendChild(el('div', 'side-empty', 'No pending questions or unread messages.'));
    return;
  }

  const nudgeableInWorkspace = (termId) => termIds.has(termId);

  for (const a of asks) {
    const row = el('div', 'side-ask');
    const dot = el('span', 'dot ask-dot');
    const who = el('div', 'side-ask-who');
    who.append(
      el('span', 'side-ask-from', a.fromName || '?'),
      el('span', 'side-ask-arrow', ' → '),
      el('span', 'side-ask-to', a.toName || '?'));
    const meta = el('div', 'side-ask-meta',
      (a.subject ? a.subject + ' · ' : '') + 'waiting ' + fmtAgo(a.ts));
    if (a.body) meta.title = a.body;
    const info = el('div', 'side-ask-info');
    info.append(who, meta);
    row.append(dot, info);
    if (nudgeableInWorkspace(a.to)) {
      const push = el('button', 'btn btn-primary btn-sm side-ask-push', '📬 Push');
      push.title = `Type 'termivin recv --wait 60' into ${a.toName || 'the agent'}'s pane`;
      push.addEventListener('click', (e) => {
        e.stopPropagation();
        hooks.nudgeAgent(a.to);
      });
      row.append(push);
    } else {
      row.append(el('span', 'side-ask-remote', 'other workspace'));
    }
    box.appendChild(row);
  }

  for (const a of mailOnly) {
    const row = el('div', 'side-ask');
    const dot = el('span', 'dot ask-dot ask-dot-mail');
    const who = el('div', 'side-ask-who');
    who.append(
      el('span', 'side-ask-to', a.name || '?'),
      el('span', 'side-ask-arrow', ' has '),
      el('span', 'side-ask-from', String(a.pending) + ' unread'));
    const meta = el('div', 'side-ask-meta', 'message(s) sitting in their bus queue');
    const info = el('div', 'side-ask-info');
    info.append(who, meta);
    row.append(dot, info);
    const push = el('button', 'btn btn-primary btn-sm side-ask-push', '📬 Push');
    push.title = `Type 'termivin recv --wait 60' into ${a.name}'s pane`;
    push.addEventListener('click', (e) => {
      e.stopPropagation();
      hooks.nudgeAgent(a.id);
    });
    row.append(push);
    box.appendChild(row);
  }
}

function drawTopics(ws, stats) {
  const box = document.getElementById('wsdash-topics');
  box.innerHTML = '';
  const agents = ws.terminals.filter((t) => !t.external && isAgentType(t.type));
  const topics = stats.topics.filter((t) => t.spaceId === ws.id);
  if (!topics.length) {
    box.appendChild(el('div', 'side-empty', 'No topics yet.'));
    return;
  }
  for (const t of topics) {
    const row = el('div', 'side-topic');
    const name = el('span', 'side-topic-name', '#' + t.name);
    const repSel = document.createElement('select');
    repSel.className = 'side-topic-rep';
    repSel.title = 'Representative — speaks for this workspace to the outside';
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = 'rep: auto' + (t.repId ? '' : t.effectiveRepName ? ` (${t.effectiveRepName})` : '');
    repSel.appendChild(auto);
    for (const a of agents) {
      const o = document.createElement('option');
      o.value = a.id;
      o.textContent = 'rep: ' + a.name;
      if (t.repId === a.id) o.selected = true;
      repSel.appendChild(o);
    }
    repSel.addEventListener('change', async () => {
      await window.termivin.busTopicUpdate(t.id, { repId: repSel.value || null });
      refreshWorkspaceDashboard(true);
    });
    const del = el('button', 'side-topic-del', '×');
    del.title = 'Delete topic';
    del.addEventListener('click', async () => {
      if (await hooks.uiConfirm(`Delete topic #${t.name}?`, { title: 'Delete topic', okLabel: 'Delete', danger: true })) {
        await window.termivin.busTopicDelete(t.id);
        refreshWorkspaceDashboard(true);
      }
    });
    row.append(name, repSel, del);
    box.appendChild(row);
  }
}

function drawTokens(ws, tok) {
  const box = document.getElementById('wsdash-tokens');
  box.innerHTML = '';
  if (!tok) {
    box.appendChild(el('div', 'side-empty', 'No usage data.'));
    return;
  }
  const cwds = new Set(ws.terminals.map((t) => normCwd(t.cwd)).filter(Boolean));
  let claude = null;
  let codex = null;
  for (const [cwd, u] of Object.entries(tok.claude?.byCwd || {})) {
    if (cwds.has(cwd)) claude = addU(claude, u);
  }
  for (const [cwd, u] of Object.entries(tok.codex?.byCwd || {})) {
    if (cwds.has(cwd)) codex = addU(codex, u);
  }
  const row = (label, cls, u) => {
    const r = el('div', 'side-token-row');
    r.append(el('span', 'side-token-brand ' + cls, label));
    if (!u || !u.total) {
      r.append(el('span', 'side-token-val', 'no usage today'));
    } else {
      r.append(el('span', 'side-token-val',
        `${fmtTokens(u.total)} total · ${fmtTokens(u.output)} out · ${fmtTokens(u.cacheRead)} cached`));
    }
    box.appendChild(r);
  };
  row('✳ Claude', 'brand-claude', claude);
  row('◆ Codex', 'brand-codex', codex);
  box.appendChild(el('div', 'side-hint', 'From this workspace\'s project folders, today.'));
}

function addU(acc, u) {
  if (!acc) acc = { total: 0, output: 0, cacheRead: 0 };
  acc.total += u.total || 0;
  acc.output += u.output || 0;
  acc.cacheRead += u.cacheRead || 0;
  return acc;
}

// The agent bus carries mail for Codex and other agents that are not Claude
// Code. Where a workspace has none of them its sections (mail waiting, topics)
// stay empty, so the card is folded to one line; it opens by itself where the
// bus is in use, and the owner's own choice wins either way. Folded, it still
// shows how much mail is waiting.
function busInUse(ws, stats) {
  return ws.terminals.some((t) => busMatters(ws, t)) ||
    !!(stats && (stats.topics || []).some((t) => t.spaceId === ws.id));
}

function drawBusCard(ws, stats) {
  const card = document.getElementById('wsdash-bus');
  if (!card) return;
  const inUse = busInUse(ws, stats);
  const open = typeof ws.dashBusOpen === 'boolean' ? ws.dashBusOpen : inUse;
  card.classList.toggle('folded', !open);
  const head = document.getElementById('wsdash-bus-toggle');
  head.setAttribute('aria-expanded', String(open));
  head.title = open
    ? 'Fold the agent bus'
    : 'The agent bus: mail waiting for agents, and topics. Claude Code agents do not use it — they message each other directly.';
  document.getElementById('wsdash-bus-sub').textContent = inUse ? '' : 'for Codex and other agents';
  // the "Off bus" filter only means something where the bus is in use
  const chip = document.querySelector('#wsdash-chips [data-f="off-bus"]');
  if (chip) {
    chip.classList.toggle('hidden', !inUse);
    if (!inUse && filterStatus === 'off-bus') {
      filterStatus = 'all';
      for (const c of document.querySelectorAll('#wsdash-chips .side-chip')) c.classList.toggle('active', c.dataset.f === 'all');
    }
  }
}

// --- agent messages -------------------------------------------------------------------
// Who wrote to whom, newest first, with the first line of what was said. The
// list is rebuilt only when it changes — the 1.5s tick just refreshes the ages
// — so a new message announces itself once and a scrolled list stays put.
const FEED_MAX = 40;
let feedSig = '';
const feedSeen = new Map(); // workspace id -> ts of the newest message already shown

function drawFeed(ws, stats) {
  const box = document.getElementById('wsdash-feed');
  if (!box) return;
  const all = (stats.recent || []).filter((m) => m.fromSpace === ws.id || m.toSpace === ws.id);
  const rows = all.slice(-FEED_MAX).reverse();
  const count = document.getElementById('wsdash-feed-count');
  if (count) count.textContent = all.length ? String(all.length) : '';
  const live = document.getElementById('wsdash-feed-live');
  if (live) live.classList.toggle('on', !!rows.length && Date.now() - rows[0].ts < 15000);

  const manager = S.managerOf(ws);
  const managerId = manager ? manager.id : null;
  const sig = [ws.id, managerId, rows.map((m) => m.ts + ':' + m.from + ':' + m.to).join(',')].join('|');
  if (sig === feedSig && box.childElementCount) {
    for (const w of box.querySelectorAll('.msg-when')) w.textContent = fmtAgo(Number(w.dataset.ts));
    return;
  }
  feedSig = sig;
  box.innerHTML = '';
  if (!rows.length) {
    box.appendChild(el('div', 'side-empty',
      'No messages yet. When agents write to each other, it shows here: who, to whom, and the first line.'));
    return;
  }
  const seen = feedSeen.get(ws.id);
  feedSeen.set(ws.id, rows[0].ts);
  const termIds = new Set(ws.terminals.map((t) => t.id));
  // an end outside this workspace is its workspace's chip on the map
  const onMap = (id, space) => (termIds.has(id) ? id : space && space !== ws.id ? 'ext:' + space : null);

  for (const m of rows) {
    // manager → worker hands out work, worker → manager reports, the rest is
    // agents asking each other: three colours on the row's edge
    const kind = managerId && m.from === managerId ? 'task' : managerId && m.to === managerId ? 'report' : 'peer';
    const row = el('div', 'msg msg-' + kind);
    if (seen !== undefined && m.ts > seen) {
      // announces itself once: the mark goes when the animation is over
      row.classList.add('msg-new');
      row.addEventListener('animationend', () => row.classList.remove('msg-new'), { once: true });
    }
    const head = el('div', 'msg-head');
    const who = (id, name) => el('span', 'msg-who' + (id && id === managerId ? ' is-manager' : ''), name || '?');
    head.append(who(m.from, m.fromName), el('span', 'msg-arrow', '→'), who(m.to, m.toName));
    if (m.topic) head.append(el('span', 'msg-tag', '#' + m.topic));
    if (m.fromSpace !== m.toSpace) head.append(el('span', 'msg-tag', 'other workspace'));
    if (m.kind !== 'native') head.append(el('span', 'msg-tag', 'bus'));
    const when = el('span', 'msg-when', fmtAgo(m.ts));
    when.dataset.ts = String(m.ts);
    head.append(when);
    row.append(head);
    if (m.subject) {
      const text = el('div', 'msg-text', m.subject);
      text.title = m.subject;
      row.append(text);
    }
    // the list points at the map: hover lights the trace between the two
    // chips, a click sends the signal down it again
    const a = onMap(m.from, m.fromSpace);
    const b = onMap(m.to, m.toSpace);
    if (a && b && a !== b) {
      row.classList.add('msg-linked');
      row.title = 'Click to replay it on the map';
      row.addEventListener('mouseenter', () => map && map.highlight(a, b, true));
      row.addEventListener('mouseleave', () => map && map.highlight(a, b, false));
      row.addEventListener('click', () => map && map.pulse(a, b));
    }
    box.appendChild(row);
  }
}

// Live pulse from a bus event (wired by ui.js).
export function pulseWorkspaceMap(evt) {
  const ws = S.activeWorkspace();
  // 'msg' is bus mail; 'native' is a Claude Code message between TermiAgents
  if (!ws || ws.view !== 'dashboard' || !map || (evt.type !== 'msg' && evt.type !== 'native') || !evt.to) return;
  const termIds = new Set(ws.terminals.map((t) => t.id));
  let a = evt.from;
  let b = evt.to;
  if (!termIds.has(a) && evt.fromSpace) a = 'ext:' + evt.fromSpace;
  if (!termIds.has(b) && evt.toSpace) b = 'ext:' + evt.toSpace;
  if (!termIds.has(evt.from) && !termIds.has(evt.to)) return;
  // topic messages route visually through their bus bar
  const hubId = evt.topic && map.topicByName ? map.topicByName[evt.topic] : null;
  if (hubId && map.pos.has(hubId)) {
    map.pulse(a, hubId);
    setTimeout(() => map.pulse(hubId, b), 450);
  } else {
    map.pulse(a, b);
  }
}
