// The communication map: an SVG "circuit board" shared by the workspace
// dashboard (chips = terminals, bus bars = topics) and the home dashboard
// (chips = workspaces). Nodes sit on a ring around the topic hubs; links are
// glowing traces whose weight follows message volume, and live messages fire
// a signal dot along their trace (pulse()).
//
// Pure view module: callers hand it nodes/hubs/links and callbacks, it owns
// only the SVG. No app state is read here.

const NS = 'http://www.w3.org/2000/svg';

function sel(tag, attrs = {}) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

const STATUS_COLOR = {
  working: '#4e9af5',
  idle: '#3fb26f',
  approval: '#e8a13c',
  exited: '#e05d5d',
  saved: '#5c6773',
  attached: '#b48ce8',
};

// A terminal that runs, whatever it is doing.
const RUNNING = new Set(['working', 'idle', 'approval', 'attached']);

// Chips on an ellipse around the topic hubs. Kept compact: just big enough
// that chips don't collide, never stretched to the container edges — a wide
// window otherwise flings the nodes apart until the map stops reading as one
// network. When a hub sits in the middle, rx is forced large enough that a chip
// at the horizontal midline can't overlap the bus bar, and the start angle
// keeps the 3 and 9 o'clock slots away from the hub whenever it can.
function ringLayout(nodes, hubs, d) {
  const pos = new Map();
  const cx = d.w / 2;
  const cy = d.h / 2;
  const availRx = Math.max(120, d.w / 2 - d.nodeW / 2 - 28);
  const availRy = Math.max(90, d.h / 2 - d.nodeH / 2 - 30);
  const needed = (nodes.length * (d.nodeW + 44)) / (2 * Math.PI);
  const hubClearanceX = hubs.length ? d.hubW / 2 + d.nodeW / 2 + 20 : 0;
  const rx = Math.min(availRx, Math.max(210, needed * 1.35, hubClearanceX));
  const ry = Math.min(availRy, Math.max(140, needed * 0.95));
  // Few nodes read better spread horizontally (two chips side by side, not
  // stacked on the hub); rings only pay off from ~3 nodes up. When a hub is
  // present the ring skips 12 o'clock as the seed and rotates a half-slot,
  // so nodes flank the hub instead of landing on top of it or right beside
  // it at the horizontal midline where labels would collide with the bar.
  let startAngle;
  if (nodes.length <= 2) startAngle = Math.PI;
  else if (hubs.length) startAngle = -Math.PI / 2 + Math.PI / Math.max(3, nodes.length);
  else startAngle = -Math.PI / 2;
  nodes.forEach((n, i) => {
    const angle = (i / Math.max(1, nodes.length)) * Math.PI * 2 + startAngle;
    pos.set(n.id, {
      x: cx + (nodes.length === 1 ? 0 : Math.cos(angle) * rx),
      y: cy + (nodes.length === 1 ? 0 : Math.sin(angle) * ry * 0.86),
    });
  });
  hubs.forEach((t, i) => {
    const n = hubs.length;
    const spread = Math.min(120, (d.h - 160) / Math.max(1, n));
    pos.set(t.id, { x: cx, y: cy + (i - (n - 1) / 2) * (d.hubH + Math.max(18, spread - d.hubH)) });
  });
  return pos;
}

// Does a layout show every chip whole: inside the map, and clear of the other
// chips and of the hubs? (Pins stick out 5px above and below a chip.)
function layoutFits(pos, nodes, hubs, d) {
  const gap = 10;
  const chips = nodes.map((n) => {
    const p = pos.get(n.id);
    return { x0: p.x - d.nodeW / 2, x1: p.x + d.nodeW / 2, y0: p.y - d.nodeH / 2 - 6, y1: p.y + d.nodeH / 2 + 6 };
  });
  if (chips.some((b) => b.x0 < 4 || b.x1 > d.w - 4 || b.y0 < 4 || b.y1 > d.h - 4)) return false;
  const bars = hubs.map((t) => {
    const p = pos.get(t.id);
    return { x0: p.x - d.hubW / 2, x1: p.x + d.hubW / 2, y0: p.y - d.hubH / 2, y1: p.y + d.hubH / 2 + 18 };
  });
  const touch = (a, b) => a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap;
  for (let i = 0; i < chips.length; i++) {
    for (let j = i + 1; j < chips.length; j++) if (touch(chips[i], chips[j])) return false;
    if (bars.some((b) => touch(chips[i], b))) return false;
  }
  return true;
}

// Rows of chips under the hubs, for a map too narrow or too full for a ring.
// Rows are evened out (4 + 3, not 6 + 1) and centered; when they need more
// height than the map has, the map grows and scrolls rather than squeezing.
const GRID = { padX: 12, padTop: 36, padBottom: 26, gapX: 16, gapY: 46, hubGap: 30 };
function gridLayout(nodes, hubs, d) {
  const n = nodes.length;
  const maxCols = Math.max(1, Math.floor((d.w - 2 * GRID.padX + GRID.gapX) / (d.nodeW + GRID.gapX)));
  const rows = Math.max(1, Math.ceil(n / maxCols));
  const cols = Math.max(1, Math.ceil(n / rows));
  const hubsH = hubs.length ? hubs.length * (d.hubH + GRID.hubGap) + 6 : 0;
  const need = GRID.padTop + GRID.padBottom + hubsH + rows * d.nodeH + (rows - 1) * GRID.gapY;
  const height = Math.max(d.h, need);
  const top = GRID.padTop + (height - need) / 2;
  const pos = new Map();
  hubs.forEach((t, i) => pos.set(t.id, { x: d.w / 2, y: top + i * (d.hubH + GRID.hubGap) + d.hubH / 2 }));
  nodes.forEach((node, i) => {
    const r = Math.floor(i / cols);
    const inRow = r === rows - 1 ? n - r * cols : cols;
    const rowW = inRow * d.nodeW + (inRow - 1) * GRID.gapX;
    pos.set(node.id, {
      x: (d.w - rowW) / 2 + (i - r * cols) * (d.nodeW + GRID.gapX) + d.nodeW / 2,
      y: top + hubsH + r * (d.nodeH + GRID.gapY) + d.nodeH / 2,
    });
  });
  return { pos, height, firstRowY: top + hubsH + d.nodeH / 2 };
}

// Where every chip and hub goes: a ring when all of it fits on one, rows when
// not. Chips must never overlap or leave the map — a chip you cannot see whole
// is a terminal whose state you cannot read. Pure: no DOM.
//   d: { w, h, nodeW, nodeH, hubW, hubH }  →  { layout, pos, height, firstRowY }
export function placeNodes(nodes, hubs, d) {
  const ring = ringLayout(nodes, hubs, d);
  if (layoutFits(ring, nodes, hubs, d)) return { layout: 'ring', pos: ring, height: d.h, firstRowY: null };
  return { layout: 'grid', ...gridLayout(nodes, hubs, d) };
}

// Stable key for a link regardless of direction (traces are undirected; the
// signal dot supplies the direction).
export function linkKey(a, b) {
  return a < b ? a + '|' + b : b + '|' + a;
}

// Two maps live in the page at once (a workspace's and the home one), and one
// of them is usually hidden. Their SVG filters need ids of their own: with a
// shared id, url(#…) resolves to the first map's filter, and when that map is
// the hidden one the shapes that use it are not drawn at all.
let mapSeq = 0;

export class BusMap {
  // opts: { mode: 'workspace'|'global', onNodeClick(id), onHubClick(id) }
  constructor(container, opts = {}) {
    this.container = container;
    this.opts = opts;
    this.svg = null;
    this.pos = new Map(); // nodeId/hubId -> {x, y}
    this.paths = new Map(); // linkKey -> path element
    this.nodeEls = new Map();
    this.lastSignature = '';
    this.uid = 'bm' + (++mapSeq);
    this.glow = `url(#${this.uid}-glow)`;
    this.soft = `url(#${this.uid}-soft)`;
  }

  // nodes: [{ id, label, sub, icon, color, status, state, stopped, badge, dim, title }]
  //   status   colours the LED and, for a running chip, its border
  //   state    the word shown on the chip ("working", "off", "asleep"…)
  //   stopped  the terminal does not run: the chip is drawn as a ghost
  // hubs:  [{ id, label, sub, title }]  (topics / relays — drawn as bus bars)
  // links: [{ a, b, count, kind: 'traffic'|'listen' }]
  render(nodes, hubs, links) {
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 500;
    // Skip the rebuild when nothing structural changed — pulses survive and
    // the DOM stays stable under the 1.5s refresh tick.
    const signature = JSON.stringify([
      w, h,
      nodes.map((n) => [n.id, n.label, n.sub, n.status, n.state, n.stopped, n.badge, n.dim]),
      hubs.map((t) => [t.id, t.label, t.sub]),
      links.map((l) => [l.a, l.b, l.count, l.kind]),
    ]);
    if (signature === this.lastSignature && this.svg) return;
    this.lastSignature = signature;

    this.container.innerHTML = '';
    this.pos.clear();
    this.paths.clear();
    this.nodeEls.clear();

    const isGlobal = this.opts.mode === 'global';
    const nodeW = isGlobal ? 188 : 156;
    const nodeH = isGlobal ? 84 : 56;
    const hubW = isGlobal ? 150 : 168;
    const hubH = 34;

    // --- layout: a ring when every chip fits on it, rows when not ----------
    const placed = placeNodes(nodes, hubs, { w, h, nodeW, nodeH, hubW, hubH });
    const mapH = placed.height;
    this.layout = placed.layout;
    this.firstRowY = placed.firstRowY;
    for (const [id, p] of placed.pos) this.pos.set(id, p);

    const svg = sel('svg', { viewBox: `0 0 ${w} ${mapH}`, class: 'busmap-svg bm-' + this.layout });
    if (mapH > h) svg.style.height = mapH + 'px'; // the container scrolls
    this.svg = svg;
    this.container.appendChild(svg);

    const defs = sel('defs');
    defs.innerHTML = `
      <filter id="${this.uid}-glow" x="-60%" y="-60%" width="220%" height="220%">
        <feGaussianBlur stdDeviation="3.5" result="b"/>
        <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
      <filter id="${this.uid}-soft" x="-40%" y="-40%" width="180%" height="180%">
        <feDropShadow dx="0" dy="3" stdDeviation="6" flood-color="#000" flood-opacity="0.45"/>
      </filter>`;
    svg.appendChild(defs);

    const gTraces = sel('g', { class: 'bm-traces' });
    const gPulses = sel('g', { class: 'bm-pulses' });
    const gNodes = sel('g', { class: 'bm-nodes' });
    svg.append(gTraces, gPulses, gNodes);
    this.gPulses = gPulses;

    // --- traces -----------------------------------------------------------
    this.nodeIds = new Set(nodes.map((n) => n.id));
    for (const l of links) {
      const pa = this.pos.get(l.a);
      const pb = this.pos.get(l.b);
      if (!pa || !pb) continue;
      // arc gently away from the center so parallel traces don't stack
      const mx = (pa.x + pb.x) / 2;
      const my = (pa.y + pb.y) / 2;
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const len = Math.hypot(dx, dy) || 1;
      const bend = l.kind === 'traffic' ? Math.min(46, len * 0.16) : 0;
      const nx = (-dy / len) * bend;
      const ny = (dx / len) * bend;
      let d = `M ${pa.x} ${pa.y} Q ${mx + nx} ${my + ny} ${pb.x} ${pb.y}`;
      let labelAt = { x: mx + nx * 0.75, y: my + ny * 0.75 - 4 };
      if (this.layout === 'grid' && this.nodeIds.has(l.a) && this.nodeIds.has(l.b)) {
        // Centre to centre, a trace between neighbours would hide behind the
        // chips. Leave by the edges instead and travel in the gap between rows.
        const edge = nodeH / 2 + 5;
        if (Math.abs(dy) < nodeH / 2) {
          // Same row: an arc between the facing quarters of the two chips.
          // The top row arcs upward, into the free band above it; the others
          // dip into the gap below.
          const side = Math.sign(dx) || 1;
          const ax = pa.x + side * nodeW * 0.24;
          const bx = pb.x - side * nodeW * 0.24;
          const dir = Math.abs(pa.y - this.firstRowY) < 1 ? -1 : 1;
          const y = pa.y + dir * edge;
          const room = dir < 0 ? GRID.padTop - 12 : GRID.gapY - 16;
          const bow = Math.min(room, 14 + Math.abs(bx - ax) * 0.05);
          d = `M ${ax} ${y} C ${ax} ${y + dir * bow * 1.35} ${bx} ${y + dir * bow * 1.35} ${bx} ${y}`;
          labelAt = { x: (ax + bx) / 2, y: y + dir * bow + (dir < 0 ? -3 : 10) };
        } else {
          // Different rows: from the lower edge of the higher chip to the upper
          // edge of the lower one, each end shifted toward the other chip so
          // links to different neighbours don't leave from the same point.
          const up = dy < 0 ? pb : pa;
          const down = dy < 0 ? pa : pb;
          const lean = Math.max(-nodeW * 0.3, Math.min(nodeW * 0.3, (down.x - up.x) * 0.3));
          const top = { x: up.x + lean, y: up.y + edge };
          const bottom = { x: down.x - lean, y: down.y - edge };
          const midY = (top.y + bottom.y) / 2;
          const first = dy < 0 ? bottom : top; // drawn a → b, like every trace
          const last = dy < 0 ? top : bottom;
          // Straight below each other: bow a little. A dead-straight vertical
          // path has no width, and SVG drops a filtered shape without one —
          // the glowing trace would not be drawn at all.
          const bow = Math.abs(down.x - up.x) < 4 ? 12 : 0;
          d = `M ${first.x} ${first.y} C ${first.x + bow} ${midY} ${last.x + bow} ${midY} ${last.x} ${last.y}`;
          labelAt = { x: (top.x + bottom.x) / 2 + (bow ? 18 : 0), y: midY + 3 };
          if (bow && Math.abs(dy) > nodeH + GRID.gapY + 4) {
            // Same column with chips in between: pass beside them, from side
            // to side, instead of disappearing behind the ones on the way.
            const x = pa.x + nodeW / 2;
            const out = GRID.gapX + 4; // the curve reaches three quarters of this
            d = `M ${x} ${pa.y} C ${x + out} ${pa.y} ${x + out} ${pb.y} ${x} ${pb.y}`;
            labelAt = { x: x + out * 0.75 + 7, y: (pa.y + pb.y) / 2 + 3 };
          }
        }
      }
      let cls = 'bm-trace';
      let width = 1;
      if (l.kind === 'rep') {
        cls += ' bm-rep';
        width = 1.4;
      } else if (l.kind === 'listen') {
        cls += ' bm-listen';
        width = 1;
      } else {
        width = Math.min(5, 1.4 + Math.log2(1 + (l.count || 0)));
        if ((l.count || 0) > 0) cls += ' bm-active';
      }
      const path = sel('path', { d, class: cls, 'stroke-width': width });
      if (l.kind === 'traffic' && (l.count || 0) > 0) path.setAttribute('filter', this.glow);
      gTraces.appendChild(path);
      this.paths.set(linkKey(l.a, l.b), { el: path, from: l.a, to: l.b });
      if (l.kind === 'traffic' && l.count > 1) {
        const label = sel('text', { x: labelAt.x, y: labelAt.y, class: 'bm-trace-count', 'text-anchor': 'middle' });
        label.textContent = l.count;
        gTraces.appendChild(label);
      }
    }

    // --- hubs (topics) as bus bars ---------------------------------------
    for (const t of hubs) {
      const p = this.pos.get(t.id);
      const g = sel('g', { class: 'bm-hub', transform: `translate(${p.x - hubW / 2}, ${p.y - hubH / 2})` });
      g.appendChild(sel('rect', { width: hubW, height: hubH, rx: 17, class: 'bm-hub-body', filter: this.soft }));
      // bus-bar stripes on both ends
      for (const x of [10, hubW - 22]) {
        for (let i = 0; i < 3; i++) {
          g.appendChild(sel('rect', { x: x + i * 5, y: hubH / 2 - 5, width: 2.5, height: 10, class: 'bm-hub-pin' }));
        }
      }
      const label = sel('text', { x: hubW / 2, y: hubH / 2 + 4, 'text-anchor': 'middle', class: 'bm-hub-label' });
      label.textContent = '#' + t.label;
      g.appendChild(label);
      if (t.sub) {
        const sub = sel('text', { x: hubW / 2, y: hubH + 14, 'text-anchor': 'middle', class: 'bm-hub-sub' });
        sub.textContent = t.sub;
        g.appendChild(sub);
      }
      if (t.title) {
        const tt = sel('title');
        tt.textContent = t.title;
        g.appendChild(tt);
      }
      g.addEventListener('click', () => this.opts.onHubClick && this.opts.onHubClick(t.id));
      gNodes.appendChild(g);
    }

    // --- nodes as chips ---------------------------------------------------
    for (const n of nodes) {
      const p = this.pos.get(n.id);
      // The chip itself says whether its terminal runs: lit and filled when it
      // does, a ghost outline without pins when it does not. The LED, the
      // border colour and the state word then say which kind of either.
      const status = n.status || 'saved';
      const stopped = n.stopped === undefined ? false : !!n.stopped;
      let cls = 'bm-node bm-st-' + status;
      if (stopped) cls += ' bm-stopped';
      else if (RUNNING.has(status)) cls += ' bm-running';
      if (n.dim) cls += ' bm-dim';
      const g = sel('g', {
        class: cls,
        transform: `translate(${p.x - nodeW / 2}, ${p.y - nodeH / 2})`,
      });
      // IC pins along top and bottom edges — the chip-city signature
      const pinN = Math.floor(nodeW / 26);
      for (let i = 0; i < pinN; i++) {
        const px = 14 + i * ((nodeW - 28) / Math.max(1, pinN - 1));
        g.appendChild(sel('rect', { x: px - 1.5, y: -5, width: 3, height: 5, class: 'bm-pin' }));
        g.appendChild(sel('rect', { x: px - 1.5, y: nodeH, width: 3, height: 5, class: 'bm-pin' }));
      }
      const body = sel('rect', { width: nodeW, height: nodeH, rx: 9, class: 'bm-node-body' });
      if (!stopped) body.setAttribute('filter', this.soft);
      g.appendChild(body);
      // status LED: a glowing dot when the terminal runs, an empty ring when not
      const ledColor = STATUS_COLOR[status] || STATUS_COLOR.saved;
      if (stopped) {
        g.appendChild(sel('circle', { cx: 15, cy: 16, r: 4, class: 'bm-led bm-led-off', fill: 'none', stroke: ledColor, 'stroke-width': 1.6 }));
      } else {
        g.appendChild(sel('circle', { cx: 15, cy: 16, r: 8, class: 'bm-led-halo', fill: ledColor }));
        const led = sel('circle', { cx: 15, cy: 16, r: 4.5, class: 'bm-led', fill: ledColor });
        if (status === 'working' || status === 'approval') led.classList.add('bm-led-pulse');
        g.appendChild(led);
      }
      // type icon
      const icon = sel('text', { x: 28, y: 20, class: 'bm-node-icon' });
      icon.textContent = n.icon || '';
      // (a stopped chip greys its icon in CSS, which wins over this attribute)
      if (n.color) icon.setAttribute('fill', n.color);
      g.appendChild(icon);
      // Reserve the badge's slot when truncating the name, otherwise the
      // badge lands on top of half the label ("GlobalMonito…" underneath "3").
      const badgeTxt = n.badge ? String(n.badge) : '';
      const badgeW = badgeTxt ? Math.max(18, 8 + badgeTxt.length * 7) : 0;
      const nameAvail = nodeW - 44 - (badgeW ? badgeW + 12 : 8);
      // ~7px per glyph in the mono face at 12px — err on the tighter side.
      const nameMax = Math.max(4, Math.floor(nameAvail / 7));
      const nameTxt = n.label.length > nameMax ? n.label.slice(0, nameMax - 1) + '…' : n.label;
      const name = sel('text', { x: 44, y: 20, class: 'bm-node-name' });
      name.textContent = nameTxt;
      g.appendChild(name);
      // the state in a word, bottom right: colour alone must not carry it
      const stateTxt = n.state ? String(n.state).toUpperCase() : '';
      if (stateTxt) {
        const state = sel('text', { x: nodeW - 12, y: isGlobal ? 42 : 40, 'text-anchor': 'end', class: 'bm-node-state' });
        state.textContent = stateTxt;
        g.appendChild(state);
      }
      // sub line (role / counts), in the room the state word leaves
      if (n.sub) {
        const sub = sel('text', { x: 15, y: isGlobal ? 42 : 40, class: 'bm-node-sub' });
        const subMax = Math.max(4, Math.floor((nodeW - 30 - (stateTxt ? stateTxt.length * 6.4 + 10 : 0)) / 6.2));
        sub.textContent = n.sub.length > subMax ? n.sub.slice(0, subMax - 1) + '…' : n.sub;
        g.appendChild(sub);
      }
      if (isGlobal && n.sub2) {
        const sub2 = sel('text', { x: 15, y: 62, class: 'bm-node-sub2' });
        sub2.textContent = n.sub2;
        g.appendChild(sub2);
      }
      // mail / count badge in the corner (width follows the text)
      if (badgeTxt) {
        const bg = sel('g', { transform: `translate(${nodeW - badgeW - 6}, 7)` });
        bg.appendChild(sel('rect', { width: badgeW, height: 15, rx: 7.5, class: 'bm-badge' }));
        const bt = sel('text', { x: badgeW / 2, y: 11, 'text-anchor': 'middle', class: 'bm-badge-text' });
        bt.textContent = badgeTxt;
        bg.appendChild(bt);
        g.appendChild(bg);
      }
      if (n.title) {
        const tt = sel('title');
        tt.textContent = n.title;
        g.appendChild(tt);
      }
      g.addEventListener('click', () => this.opts.onNodeClick && this.opts.onNodeClick(n.id));
      gNodes.appendChild(g);
      this.nodeEls.set(n.id, g);
    }
  }

  // Fire a signal dot from a→b along their trace (falls back to a straight
  // line when the pair has no drawn trace yet).
  pulse(a, b) {
    if (!this.svg) return;
    const entry = this.paths.get(linkKey(a, b));
    let path = entry ? entry.el : null;
    let temp = null;
    if (!path) {
      const pa = this.pos.get(a);
      const pb = this.pos.get(b);
      if (!pa || !pb) return;
      temp = sel('path', { d: `M ${pa.x} ${pa.y} L ${pb.x} ${pb.y}`, class: 'bm-trace' });
      temp.style.opacity = '0.35';
      this.svg.querySelector('.bm-traces').appendChild(temp);
      path = temp;
    }
    // animateMotion follows the path's own draw direction; flip via keyPoints
    // when the stored trace was drawn b→a.
    const reversed = entry ? entry.from !== a : false;
    const dot = sel('circle', { r: 4, class: 'bm-signal', filter: this.glow });
    const anim = sel('animateMotion', {
      dur: '0.9s',
      fill: 'freeze',
      keyPoints: reversed ? '1;0' : '0;1',
      keyTimes: '0;1',
      calcMode: 'linear',
    });
    const mpath = sel('mpath');
    mpath.setAttributeNS('http://www.w3.org/1999/xlink', 'href', '#' + this.ensurePathId(path));
    anim.appendChild(mpath);
    dot.appendChild(anim);
    this.gPulses.appendChild(dot);
    try { anim.beginElement(); } catch {}
    path.classList.add('bm-hot');
    setTimeout(() => {
      dot.remove();
      if (temp) temp.remove();
      else path.classList.remove('bm-hot');
    }, 1000);
  }

  // Point at a pair from outside the map (a row in a list): light the trace
  // between the two and ring both chips.
  highlight(a, b, on) {
    const entry = this.paths.get(linkKey(a, b));
    if (entry) entry.el.classList.toggle('bm-hot', !!on);
    for (const id of [a, b]) {
      const g = this.nodeEls.get(id);
      if (g) g.classList.toggle('bm-pick', !!on);
    }
  }

  ensurePathId(path) {
    if (!path.id) path.id = 'bmp_' + Math.random().toString(36).slice(2, 9);
    return path.id;
  }
}
