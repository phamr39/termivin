// Three-way merge between the app's agents, the agent files of the folder a
// workspace is linked to (src/workspace-files.js), and what both sides agreed
// on at the last sync (the base). The base is what tells "added over there"
// from "removed here" — two lists alone cannot. Pure functions: no DOM, no
// Node, and the inputs are never modified, so main and the renderer can both
// call this and simply apply the returned actions.

const FIELDS = ['name', 'role', 'type', 'folder', 'remote', 'mode'];

// A missing field and an empty one are the same thing: the files leave empty
// fields out, and a base that went through JSON loses undefined values.
const str = (value) => (value === undefined || value === null ? '' : String(value));

export function snapshotOf(agent) {
  const a = agent || {};
  const snap = {};
  for (const field of FIELDS) snap[field] = str(a[field]);
  return snap;
}

// local: [{ id, name, role, type, folder, remote, mode, running }]
// files: [{ id, name, role, type, folder, remote, mode }]
// base:  { [id]: snapshot }   ({} before the first sync)
// skip:  [id]                 optional: agents to leave exactly as they are
export function reconcile({ local = [], files = [], base = {}, skip = [] } = {}) {
  const byId = (list) => {
    const map = new Map();
    for (const agent of list || []) if (agent && agent.id && !map.has(agent.id)) map.set(agent.id, agent);
    return map;
  };
  const here = byId(local);
  const disk = byId(files);
  const before = base || {};
  const known = (id) => Object.prototype.hasOwnProperty.call(before, id);
  const untouched = new Set(skip || []);

  const out = {
    addLocal: [],
    removeLocal: [],
    updateLocal: [],
    writeFiles: [],
    removeFiles: [],
    base: {},
    conflicts: [],
  };

  for (const id of new Set([...here.keys(), ...disk.keys(), ...Object.keys(before)])) {
    const mine = here.get(id);
    const theirs = disk.get(id);
    const old = known(id) ? snapshotOf(before[id]) : null;

    // A file that exists but cannot be read (merge conflict, half-written
    // checkout) says nothing about its agent. Treating it as "gone from disk"
    // would close a terminal over a typo, so nothing moves until it reads.
    if (untouched.has(id)) {
      if (old) out.base[id] = old;
      continue;
    }

    if (mine && theirs) {
      const a = snapshotOf(mine);
      const b = snapshotOf(theirs);
      const merged = {};
      const patch = {};
      const clash = [];
      let write = false;
      for (const field of FIELDS) {
        if (a[field] === b[field]) {
          merged[field] = a[field];
        } else if (old && b[field] === old[field]) {
          merged[field] = a[field]; // only changed here
          write = true;
        } else {
          // Changed on disk — or on both sides, or never synced: the file is
          // what the team shares, so it wins.
          merged[field] = b[field];
          patch[field] = b[field];
          if (old && a[field] !== old[field]) clash.push(field);
        }
      }
      if (Object.keys(patch).length) out.updateLocal.push({ id, patch });
      // The whole agent, with the fields the disk just won already in it:
      // writing the stale local value back would undo the other side's edit.
      if (write) out.writeFiles.push({ id, ...merged });
      if (clash.length) out.conflicts.push({ id, fields: clash });
      out.base[id] = merged;
    } else if (mine) {
      if (old) {
        out.removeLocal.push({ id, running: !!mine.running }); // removed over there
      } else {
        const snap = snapshotOf(mine); // new here
        out.writeFiles.push({ id, ...snap });
        out.base[id] = snap;
      }
    } else if (theirs) {
      if (old) {
        out.removeFiles.push(id); // removed here
      } else {
        out.addLocal.push({ ...theirs }); // added over there
        out.base[id] = snapshotOf(theirs);
      }
    }
    // Known only to the base: both sides dropped it, so the base forgets it.
  }
  return out;
}
