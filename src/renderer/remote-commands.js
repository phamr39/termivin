// Commands from the phone that change the workspace model. The renderer owns
// that model (state.js + the live panes), so main forwards these here and
// waits for the result. Kept free of confirm dialogs: the phone asks its own
// questions before sending.

import * as S from './state.js';
import * as TM from './term-manager.js';
import * as Sleep from './sleep.js';
import { TYPES, typeInfo, randomTerminalName, withPermissionMode, supportsPermissionMode } from './presets.js';
import { renderAll } from './ui.js';
import * as WsSync from './ws-sync.js';
import * as AutoListen from './auto-listen.js';

function need(termId) {
  const found = S.findTerminal(termId);
  if (!found) throw new Error('no such terminal');
  if (found.meta.external) throw new Error('external windows cannot be controlled remotely');
  return found;
}

const handlers = {
  async 'term.restore'({ termId }) {
    const { meta } = need(termId);
    if (TM.isRunning(termId)) return { running: true };
    await TM.spawnTerminal(meta, { useRestore: !!(meta.restoreCommand) });
    renderAll();
    return { running: TM.isRunning(termId) };
  },

  // A message from the phone to a sleeping agent wakes it (main queues the
  // message and types it once the agent is idle). Only terminals that would
  // wake by themselves when opened on the PC.
  async 'term.wake'({ termId }) {
    need(termId);
    if (TM.isRunning(termId)) return { running: true };
    const woke = await Sleep.wake(termId);
    if (woke) renderAll();
    return { running: TM.isRunning(termId), woke };
  },

  async 'term.stop'({ termId }) {
    need(termId);
    TM.stopTerminal(termId);
    renderAll();
    return {};
  },

  async 'term.restart'({ termId }) {
    need(termId);
    await Sleep.refreshSession(termId);
    const res = await TM.restartTerminal(termId);
    renderAll();
    if (res && res.ok === false) throw new Error(res.error || 'restart failed');
    return { command: TM.restartCommand(S.findTerminal(termId).meta) };
  },

  // `termivin remove <worker>` from the workspace's manager. Workers only: the
  // owner approved it in the manager's session (a Claude Code "ask" rule).
  async 'term.remove'({ termId }) {
    const { ws, meta } = need(termId);
    if (meta.role !== 'worker') throw new Error('only a worker can be removed this way');
    TM.disposeTerminal(termId);
    S.removeTerminal(termId);
    AutoListen.forgetTerminal(termId);
    Sleep.forget(termId);
    await window.termivin.saveState(S.getState()); // main must know before the next command
    WsSync.syncSoon(ws.id);
    renderAll();
    return { removed: true };
  },

  async 'term.rename'({ termId, name }) {
    need(termId);
    const clean = String(name || '').trim().slice(0, 28);
    if (!clean) throw new Error('name is empty');
    S.renameTerminal(termId, clean);
    renderAll();
    return { name: clean };
  },

  // Change a Claude Code terminal's permission mode. It takes effect on the
  // next (re)start; pass restart: true to apply it right away.
  async 'term.mode'({ termId, mode, restart }) {
    const { meta } = need(termId);
    if (!supportsPermissionMode(meta.type)) throw new Error('only Claude Code terminals have a permission mode');
    const m = ['', 'auto', 'acceptEdits', 'plan'].includes(mode || '') ? (mode || '') : null;
    if (m === null) throw new Error('unknown mode');
    meta.command = withPermissionMode(meta.command || typeInfo(meta.type).command, m);
    meta.restoreCommand = withPermissionMode(meta.restoreCommand || typeInfo(meta.type).restoreCommand, m);
    S.scheduleSave();
    if (restart && TM.isRunning(termId)) await TM.restartTerminal(termId);
    renderAll();
    return { command: meta.command, restoreCommand: meta.restoreCommand };
  },

  // role / spawnedBy: a worker opened by the workspace's manager agent
  // (`termivin spawn`, see src/termiagent.js). It is added to the workspace
  // without taking the screen away from whatever the owner is looking at.
  async 'term.create'({ spaceId, type = 'claude', name, cwd, mode, role, spawnedBy }) {
    const ws = spaceId ? S.getWorkspace(spaceId) : S.activeWorkspace();
    if (!ws) throw new Error('no such workspace');
    if (!TYPES[type] || type === 'custom') throw new Error('unsupported terminal type');
    if (role && role !== 'worker') throw new Error('only workers can be created this way');
    if (role && type !== 'claude') throw new Error('a TermiAgent is a Claude Code terminal');
    const info = typeInfo(type);
    const names = S.getState().workspaces.flatMap((w) => w.terminals.map((t) => t.name));
    let command = info.command || '';
    let restoreCommand = info.restoreCommand || '';
    if (supportsPermissionMode(type) && mode) {
      command = withPermissionMode(command, mode);
      restoreCommand = withPermissionMode(restoreCommand, mode);
    }
    const lookingAt = ws.activeTerminalId;
    const meta = S.addTerminal(ws.id, {
      name: String(name || '').trim().slice(0, 28) || randomTerminalName(names),
      type,
      shell: info.shell || null,
      cwd: cwd || undefined,
      command,
      restoreCommand,
      autoRestore: true,
      role: role || null,
      spawnedBy: spawnedBy || null,
    });
    if (role && lookingAt) ws.activeTerminalId = lookingAt;
    renderAll();
    await new Promise((r) => requestAnimationFrame(r));
    const res = await TM.spawnTerminal(meta, { useRestore: false });
    renderAll();
    if (role) {
      // Main must know the new worker before the manager's next command
      // (a second `termivin spawn` for the same folder returns this one).
      await window.termivin.saveState(S.getState());
      WsSync.syncSoon(ws.id);
      if (res && res.ok === false) throw new Error(res.error || 'the worker did not start');
    }
    return { termId: meta.id, name: meta.name };
  },
};

export function initRemoteCommands() {
  if (!window.termivin.onRemoteCmd) return;
  window.termivin.onRemoteCmd(async ({ id, op, args }) => {
    const fn = handlers[op];
    try {
      if (!fn) throw new Error('unknown_op');
      const data = await fn(args || {});
      window.termivin.remoteCmdResult({ id, ok: true, data });
    } catch (err) {
      window.termivin.remoteCmdResult({ id, ok: false, error: String(err && err.message ? err.message : err) });
    }
  });
}
