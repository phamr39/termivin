// Sleeping terminals. An idle Claude Code session holds a few hundred MB, and
// a workspace full of them costs gigabytes while doing nothing. So:
//
//   * When the app starts (or a workspace is opened for the first time) only
//     the terminals that are on screen come back. Minimized ones stay asleep
//     until they are opened — restored from the dock, opened from a dashboard
//     or the home map, peeked at.
//   * A minimized terminal that is still working keeps running. Once it has
//     finished — the agent is idle at its prompt, no command is running in the
//     shell — and nothing has happened in it for `sleepAfterMin` minutes
//     (Settings → Terminals, default 30), it is put to sleep: the tail of its
//     screen is saved, the process ends, and opening it resumes it with its
//     restore command, exactly like after a restart of the app.
//   * Terminals marked "Keep awake", and agents with Auto-listen on (they wait
//     for mail by design), never sleep and always come back on start.
//
// While it runs, a Claude Code terminal's session id is remembered
// (meta.claudeSessionId, read from Claude Code's own process registry by the
// main process), so waking — or restarting the app — resumes that terminal's
// own conversation instead of `--continue`'s newest one in the folder.

import * as S from './state.js';
import * as TM from './term-manager.js';

export const DEFAULT_SLEEP_MIN = 30;
const TICK_MS = 60 * 1000;
// Agent CLIs with a prompt of their own: "finished" = idle at that prompt.
// Every other terminal is finished when its shell runs no command.
const PROMPT_AGENTS = new Set(['claude', 'codex']);

// Routed through one object so test/sleep.mjs can drive the logic without a
// DOM, xterm or a main process (same pattern as auto-listen.js).
const deps = {
  getState: () => S.getState(),
  findTerminal: (id) => S.findTerminal(id),
  getStatus: (id) => TM.getStatus(id),
  isRunning: (id) => TM.isRunning(id),
  lastActivityAt: (id) => TM.lastActivityAt(id),
  isPeeked: (id) => {
    const rt = TM.getRuntime(id);
    return !!(rt && rt.pane && rt.pane.classList.contains('peeked'));
  },
  probe: (list) => (window.termivin.ptyProbe ? window.termivin.ptyProbe(list) : Promise.resolve({})),
  saveState: () => S.scheduleSave(),
  sleep: (id) => TM.sleepTerminal(id),
  spawn: (meta) => TM.spawnTerminal(meta, { useRestore: true }),
  now: () => Date.now(),
};

export function __setDepsForTests(overrides) {
  Object.assign(deps, overrides);
}

export function __resetForTests() {
  minimizedAt.clear();
  ticking = false;
}

const minimizedAt = new Map(); // termId -> when it was minimized (this run)
let ticking = false;
let onSlept = () => {};

function allTerminals() {
  const state = deps.getState();
  return state ? state.workspaces.flatMap((ws) => ws.terminals) : [];
}

export function sleepAfterMs() {
  const state = deps.getState();
  const min = state && Number.isFinite(state.sleepAfterMin) ? state.sleepAfterMin : DEFAULT_SLEEP_MIN;
  return min > 0 ? min * 60 * 1000 : 0;
}

export function keepsAwake(meta) {
  return !!(meta && (meta.keepAwake || meta.autoListen));
}

// Started together with its workspace (app start, first visit): on screen,
// or a terminal that never sleeps.
export function restoresWithWorkspace(meta) {
  return !meta.minimized || keepsAwake(meta);
}

// Not running and will resume by itself as soon as it is opened.
export function isAsleep(meta) {
  return !!meta && !meta.external && !!meta.minimized && meta.autoRestore !== false &&
    deps.getStatus(meta.id) === 'saved';
}

export function noteMinimized(termId) {
  minimizedAt.set(termId, deps.now());
}

export function forget(termId) {
  minimizedAt.delete(termId);
}

// Opening a terminal wakes it. Terminals that opted out of auto-restore keep
// their Resume / Fresh start buttons instead.
export async function wake(termId) {
  const found = deps.findTerminal(termId);
  if (!found) return false;
  const { meta } = found;
  if (meta.external || meta.autoRestore === false) return false;
  if (deps.getStatus(termId) !== 'saved') return false;
  await deps.spawn(meta);
  return true;
}

function isClaude(meta) {
  return meta.type === 'claude' || /^\s*claude(\.exe|\.cmd)?\b/i.test(meta.command || '');
}

// Everything that can be told without asking the main process.
function sleepable(meta, now, after) {
  if (!after || meta.external || !meta.minimized || meta.autoRestore === false || keepsAwake(meta)) return false;
  if (!deps.findTerminal(meta.id) || !deps.isRunning(meta.id) || deps.isPeeked(meta.id)) return false;
  if (deps.getStatus(meta.id) !== 'idle') return false; // working, or waiting at an approval
  const since = Math.max(deps.lastActivityAt(meta.id) || 0, minimizedAt.get(meta.id) || 0);
  return now - since >= after;
}

function rememberSession(termId, r) {
  const session = r && r.session;
  if (!session || !session.id) return;
  const found = deps.findTerminal(termId);
  if (found && found.meta.claudeSessionId !== session.id) {
    found.meta.claudeSessionId = session.id;
    deps.saveState();
  }
}

// Read a Claude terminal's current session right now — before a restart, as
// a /clear since the last tick starts a new one.
export async function refreshSession(termId) {
  const found = deps.findTerminal(termId);
  if (!found || found.meta.external || !isClaude(found.meta) || !deps.isRunning(termId)) return null;
  try {
    const res = (await deps.probe([{ termId, claude: true, shell: false }])) || {};
    rememberSession(termId, res[termId]);
  } catch {}
  return found.meta.claudeSessionId || null;
}

// One pass: remember Claude sessions, put finished minimized terminals to sleep.
export async function tick() {
  if (ticking) return [];
  ticking = true;
  try {
    const after = sleepAfterMs();
    const now = deps.now();
    const probe = [];
    const candidates = [];
    for (const meta of allTerminals()) {
      if (meta.external || !deps.isRunning(meta.id)) continue;
      const claude = isClaude(meta);
      const candidate = sleepable(meta, now, after);
      const askShell = candidate && !PROMPT_AGENTS.has(meta.type);
      if (candidate) candidates.push(meta);
      if (claude || askShell) probe.push({ termId: meta.id, claude, shell: askShell });
    }
    if (!probe.length && !candidates.length) return [];

    let res = {};
    if (probe.length) {
      try {
        res = (await deps.probe(probe)) || {};
      } catch {}
      if (res.error) res = {};
    }

    for (const p of probe) rememberSession(p.termId, res[p.termId]);

    const slept = [];
    for (const meta of candidates) {
      // The probe took a moment: anything may have changed meanwhile.
      if (!sleepable(meta, deps.now(), sleepAfterMs())) continue;
      const r = res[meta.id] || {};
      if (PROMPT_AGENTS.has(meta.type)) {
        // Claude Code's own registry says whether it is busy (a tool without
        // a spinner, a background task); unknown → the screen decides.
        if (r.session && r.session.status && r.session.status !== 'idle') continue;
      } else if (r.busy !== false) {
        continue; // a command is running — or it could not be told
      }
      if (deps.sleep(meta.id)) slept.push(meta.id);
    }
    if (slept.length) onSlept(slept);
    return slept;
  } finally {
    ticking = false;
  }
}

export function startSleepWatch(cb) {
  if (cb) onSlept = cb;
  setInterval(() => { tick().catch(() => {}); }, TICK_MS);
}
