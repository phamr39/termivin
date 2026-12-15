// Entry point: load state, wire everything, run periodic refresh & autosave.

import * as S from './state.js';
import * as TM from './term-manager.js';
import * as UI from './ui.js';
import { initRemoteCommands } from './remote-commands.js';
import * as Sleep from './sleep.js';
import * as WsSync from './ws-sync.js';

import { applyThemeToDom } from './themes.js';

async function main() {
  await S.loadState();
  applyThemeToDom(S.getState().theme); // before any terminal/DOM renders

  // Debug/testing hook (harmless in production)
  window.__termivin = { S, TM, Sleep, WsSync };

  TM.initPtyEvents();
  initRemoteCommands();
  TM.onStatusChange((termId) => UI.onTerminalStatusChanged(termId));

  const verEl = document.getElementById('app-version');
  if (verEl) verEl.textContent = 'Termivin v' + (window.termivin.version || '?');

  UI.setupModal();
  UI.setupChrome();
  UI.renderAll();

  await readoptEmbeddedWindows();
  await migrateLostExternals();
  // No click needed: the open workspace restores itself; others restore on
  // first visit (see autoRestoreWorkspace in ui.js). Minimized terminals stay
  // asleep until opened, and finished ones fall asleep again (sleep.js).
  await UI.autoRestoreWorkspace(S.getState().activeWorkspaceId);
  // The one exception to "nothing starts by itself": every workspace's manager
  // agent, so the owner can reach it from outside (docs/TERMIAGENT.md).
  if ((await Sleep.startManagers()).length) UI.renderAll();
  Sleep.startSleepWatch(() => UI.onTerminalsSlept());
  // Workspaces kept in a folder (.termivin/): pick up what changed there.
  WsSync.start({ render: () => UI.renderAll(), confirm: UI.uiConfirm });

  // Live status refresh (tab dots, badges, dashboard previews)
  setInterval(() => UI.updateLive(), 1500);

  // Detect externally-attached windows being closed by the user
  setInterval(() => UI.checkExternalAlive(), 5000);

  // Periodically snapshot terminal output so a crash/quit keeps recent context
  setInterval(() => TM.saveAllTails(), 15000);

  // Final synchronous save on close
  window.addEventListener('beforeunload', () => {
    TM.saveAllTails();
    S.saveNowSync();
  });
}

// After a renderer reload (Ctrl+R), external windows may still be physically
// embedded in our window — re-adopt them instead of showing "not attached".
async function readoptEmbeddedWindows() {
  if (window.termivin.platform !== 'win32') return;
  let changed = false;
  for (const ws of S.getState().workspaces) {
    for (const t of ws.terminals) {
      if (t.external && t.external.hwnd != null && !TM.isAttached(t.id)) {
        try {
          if (await window.termivin.externalIsAttached(t.external.hwnd)) {
            TM.ensureRuntime(t);
            TM.markAttached(t.id, true);
            changed = true;
          }
        } catch {}
      }
    }
  }
  if (changed) {
    UI.renderAll();
    UI.syncExternalRects();
  }
}

// External windows that are no longer embedded (app was closed) can't come
// back as-is — recreate them automatically as managed terminals at their last
// known working directory: Claude sessions get "claude --continue", anything
// else gets a plain shell.
async function migrateLostExternals() {
  if (window.termivin.platform !== 'win32') return;
  const toSpawn = [];
  for (const ws of S.getState().workspaces) {
    for (const t of ws.terminals) {
      if (!t.external || TM.isAttached(t.id)) continue;
      const looksClaude = /✳|claude/i.test(t.name) || /✳|claude/i.test(t.external.title || '');
      TM.disposeTerminal(t.id); // drop the external-flavored pane, keep the meta
      t.type = looksClaude ? 'claude' : 'shell';
      t.shell = null;
      t.command = looksClaude ? 'claude --model opus --continue' : '';
      t.restoreCommand = looksClaude ? 'claude --model opus --continue' : '';
      t.external = null;
      t.autoRestore = true;
      toSpawn.push(t);
    }
  }
  if (!toSpawn.length) return;
  // Converted entries are now in the "saved" state — the per-workspace
  // auto-restore spawns them when their workspace is opened.
  S.scheduleSave();
  UI.renderAll();
}


main();
