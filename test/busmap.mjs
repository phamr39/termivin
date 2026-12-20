// The map's layout (src/renderer/busmap.js → placeNodes): a ring when every
// chip fits on one, rows when not. Whatever the size of the map and the number
// of terminals, no chip may overlap another or a topic bar, or leave the map —
// a chip that cannot be seen whole is a terminal whose state cannot be read.
// Headless: the layout is pure.
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { placeNodes } = await import(pathToFileURL(path.join(ROOT, 'src', 'renderer', 'busmap.js')).href);

let failed = 0;
const check = (name, ok, detail) => {
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok || detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
  if (!ok) failed++;
};

const WS = { nodeW: 156, nodeH: 56, hubW: 168, hubH: 34 }; // a workspace's map
const HOME = { nodeW: 188, nodeH: 84, hubW: 150, hubH: 34 }; // the home map
const nodesOf = (n) => Array.from({ length: n }, (_, i) => ({ id: 'n' + i }));
const hubsOf = (n) => Array.from({ length: n }, (_, i) => ({ id: 'h' + i }));

// What is wrong with a placement, or null.
function problem(nodes, hubs, d, out) {
  const chips = nodes.map((n) => {
    const p = out.pos.get(n.id);
    return p && { id: n.id, x0: p.x - d.nodeW / 2, x1: p.x + d.nodeW / 2, y0: p.y - d.nodeH / 2 - 5, y1: p.y + d.nodeH / 2 + 5 };
  });
  if (chips.some((c) => !c)) return 'a chip has no position';
  const bars = hubs.map((t) => {
    const p = out.pos.get(t.id);
    return p && { id: t.id, x0: p.x - d.hubW / 2, x1: p.x + d.hubW / 2, y0: p.y - d.hubH / 2, y1: p.y + d.hubH / 2 };
  });
  if (bars.some((b) => !b)) return 'a hub has no position';
  for (const c of chips) {
    if (c.x0 < 0 || c.x1 > d.w) return `${c.id} leaves the map sideways`;
    if (c.y0 < 0 || c.y1 > out.height) return `${c.id} leaves the map vertically`;
  }
  const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
  for (let i = 0; i < chips.length; i++) {
    for (let j = i + 1; j < chips.length; j++) if (hit(chips[i], chips[j])) return `${chips[i].id} overlaps ${chips[j].id}`;
    for (const b of bars) if (hit(chips[i], b)) return `${chips[i].id} overlaps ${b.id}`;
  }
  return null;
}

// --- every size, every count ----------------------------------------------------------
let cases = 0;
const bad = [];
for (const [kind, base, minW] of [['workspace', WS, 240], ['home', HOME, 260]]) {
  for (const w of [minW, 300, 370, 444, 520, 718, 960, 1280, 1700]) {
    for (const h of [260, 420, 688, 900]) {
      for (const hubs of [0, 1, 3]) {
        for (let n = 0; n <= 40; n++) {
          const d = { w, h, ...base };
          const nodes = nodesOf(n);
          const bars = hubsOf(hubs);
          const out = placeNodes(nodes, bars, d);
          cases++;
          const p = problem(nodes, bars, d, out);
          if (p) bad.push({ kind, w, h, hubs, n, layout: out.layout, p });
          else if (out.height < h) bad.push({ kind, w, h, hubs, n, p: 'the map got shorter than its container' });
          else if (out.layout === 'ring' && out.height !== h) bad.push({ kind, w, h, hubs, n, p: 'a ring must not scroll' });
        }
      }
    }
  }
}
check(`no chip overlaps or leaves the map, in ${cases} combinations of size and count`, bad.length === 0, bad.slice(0, 4));

// --- which layout, when -----------------------------------------------------------------
const at = (n, w, h, hubs = 0) => placeNodes(nodesOf(n), hubsOf(hubs), { w, h, ...WS });
check('a wide map with a few terminals keeps the ring', at(5, 900, 700).layout === 'ring');
check('one terminal sits in the middle', (() => {
  const o = at(1, 600, 400);
  const p = o.pos.get('n0');
  return o.layout === 'ring' && p.x === 300 && p.y === 200;
})());
check('a narrow half falls back to rows', at(7, 370, 688).layout === 'grid');
check('too many terminals for a ring fall back to rows', at(30, 900, 700).layout === 'grid');

// --- rows ---------------------------------------------------------------------------------
const rowsOf = (out, n) => {
  const ys = [...new Set(nodesOf(n).map((x) => Math.round(out.pos.get(x.id).y)))].sort((a, b) => a - b);
  return ys.map((y) => nodesOf(n).filter((x) => Math.round(out.pos.get(x.id).y) === y).length);
};
check('rows are evened out: 7 chips in a map four wide make 4 + 3', JSON.stringify(rowsOf(at(7, 718, 300), 7)) === '[4,3]', rowsOf(at(7, 718, 300), 7));
check('a narrow half takes two chips a row', JSON.stringify(rowsOf(at(7, 370, 688), 7)) === '[2,2,2,1]', rowsOf(at(7, 370, 688), 7));
check('the narrowest map takes one a row', rowsOf(at(4, 240, 688), 4).every((c) => c === 1));
const tall = at(31, 370, 688);
check('rows that do not fit make the map taller (it scrolls), not smaller', tall.layout === 'grid' && tall.height > 688, tall.height);
const short = at(7, 370, 688);
check('rows that fit keep the map its own height, centered', short.height === 688 && (() => {
  const ys = nodesOf(7).map((x) => short.pos.get(x.id).y);
  const above = Math.min(...ys) - WS.nodeH / 2;
  const below = 688 - (Math.max(...ys) + WS.nodeH / 2);
  return Math.abs(above - below) <= 12; // the top keeps a little more room, for the arcs of the first row
})());
check('the order of the terminals is the order of reading', (() => {
  const o = at(7, 370, 688);
  const order = nodesOf(7).map((x) => o.pos.get(x.id)).map((p) => p.y * 10000 + p.x);
  return order.every((v, i) => i === 0 || v > order[i - 1]);
})());
check('topic bars sit above the rows', (() => {
  const o = at(6, 370, 688, 2);
  const hubY = Math.max(o.pos.get('h0').y, o.pos.get('h1').y);
  return o.layout === 'grid' && nodesOf(6).every((x) => o.pos.get(x.id).y > hubY + 34);
})());
check('the same input gives the same layout', JSON.stringify([...at(9, 520, 500).pos]) === JSON.stringify([...at(9, 520, 500).pos]));

console.log(failed ? `\nBUSMAP: ${failed} FAILED` : '\nBUSMAP: ALL PASSED');
process.exit(failed ? 1 : 0);
