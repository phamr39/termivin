const { contextBridge, ipcRenderer } = require('electron');
const os = require('os');

contextBridge.exposeInMainWorld('termivin', {
  platform: process.platform,
  homedir: os.homedir(),
  version: require('../package.json').version,

  ptyCreate: (opts) => ipcRenderer.invoke('pty:create', opts),
  ptyWrite: (id, data) => ipcRenderer.send('pty:write', id, data),
  ptyResize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  ptyKill: (id) => ipcRenderer.send('pty:kill', id),

  onPtyData: (cb) => ipcRenderer.on('pty:data', (e, id, data) => cb(id, data)),
  onPtyExit: (cb) => ipcRenderer.on('pty:exit', (e, id, code) => cb(id, code)),

  busInfo: () => ipcRenderer.invoke('bus:info'),
  busAgentToken: (termId) => ipcRenderer.invoke('bus:agent-token', termId),
  busRoster: (list) => ipcRenderer.send('bus:roster', list),
  busPending: (termId) => ipcRenderer.invoke('bus:pending', termId),
  busStats: () => ipcRenderer.invoke('bus:stats'),
  busTopicCreate: (opts) => ipcRenderer.invoke('bus:topic-create', opts),
  busTopicUpdate: (id, patch) => ipcRenderer.invoke('bus:topic-update', id, patch),
  busTopicDelete: (id) => ipcRenderer.invoke('bus:topic-delete', id),
  onBusEvent: (cb) => ipcRenderer.on('bus:event', (e, evt) => cb(evt)),

  statsSample: (terms) => ipcRenderer.invoke('stats:sample', terms),
  tokenUsage: () => ipcRenderer.invoke('usage:tokens'),

  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (state) => ipcRenderer.invoke('state:save', state),
  saveStateSync: (state) => ipcRenderer.sendSync('state:save-sync', state),

  pickFolder: (defaultPath) => ipcRenderer.invoke('dialog:pick-folder', defaultPath),

  openFolder: (dir) => ipcRenderer.invoke('os:open-folder', dir),
  openInEditor: (dir) => ipcRenderer.invoke('os:open-editor', dir),
  openExternal: (url) => ipcRenderer.send('os:open-external', url),

  clipboardRead: () => ipcRenderer.invoke('clipboard:read'),
  clipboardWrite: (text) => ipcRenderer.send('clipboard:write', text),

  externalList: (all) => ipcRenderer.invoke('external:list', all),
  externalAttach: (opts) => ipcRenderer.invoke('external:attach', opts),
  externalMove: (opts) => ipcRenderer.send('external:move', opts),
  externalShow: (opts) => ipcRenderer.send('external:show', opts),
  externalAlive: (hwnd) => ipcRenderer.invoke('external:alive', hwnd),
  externalDetach: (opts) => ipcRenderer.invoke('external:detach', opts),
  externalClose: (hwnd) => ipcRenderer.invoke('external:close', hwnd),
  externalCwds: (pid) => ipcRenderer.invoke('external:cwds', pid),
  externalIsAttached: (hwnd) => ipcRenderer.invoke('external:is-attached', hwnd),
  claudeRecentProjects: () => ipcRenderer.invoke('claude:recent-projects'),
  claudeHasSession: (cwd, sessionId) => ipcRenderer.invoke('claude:has-session', cwd, sessionId || null),
  ptyProbe: (list) => ipcRenderer.invoke('pty:probe', list),

  // Remote (self-hosted relay + phone) — docs/REMOTE.md
  remoteStatus: () => ipcRenderer.invoke('remote:status'),
  remoteEnroll: (opts) => ipcRenderer.invoke('remote:enroll', opts),
  remoteEnable: (on) => ipcRenderer.invoke('remote:enable', on),
  remoteForget: () => ipcRenderer.invoke('remote:forget'),
  remotePair: (opts) => ipcRenderer.invoke('remote:pair', opts),
  remoteDevices: () => ipcRenderer.invoke('remote:devices'),
  remoteRevoke: (deviceId) => ipcRenderer.invoke('remote:revoke', deviceId),
  onRemoteState: (cb) => ipcRenderer.on('remote:state', (e, info) => cb(info)),
  // Commands the phone sends that change the workspace model run here.
  onRemoteCmd: (cb) => ipcRenderer.on('remote:cmd', (e, req) => cb(req)),
  remoteCmdResult: (res) => ipcRenderer.send('remote:cmd-result', res),
  onExternalDropped: (cb) => ipcRenderer.on('external:dropped', (e, info) => cb(info)),

  // TermiAgents (manager + workers) — docs/TERMIAGENT.md
  agentLaunchInfo: (opts) => ipcRenderer.invoke('termiagent:launch-info', opts),
  isDir: (dir) => ipcRenderer.invoke('fs:is-dir', dir),
  // A workspace kept in a folder (.termivin/), synced through git
  wsFilesRead: (root) => ipcRenderer.invoke('wsfiles:read', root),
  wsFilesLink: (root, opts) => ipcRenderer.invoke('wsfiles:link', root, opts),
  wsFilesApply: (root, changes) => ipcRenderer.invoke('wsfiles:apply', root, changes),
  wsFilesLocalInfo: (root, cwds) => ipcRenderer.invoke('wsfiles:local-info', root, cwds),
  wsFilesNewId: (kind, name) => ipcRenderer.invoke('wsfiles:new-id', kind, name),
  wsFilesWatch: (roots) => ipcRenderer.send('wsfiles:watch', roots),
  onWsFilesChanged: (cb) => ipcRenderer.on('wsfiles:changed', (e, root) => cb(root)),
});
