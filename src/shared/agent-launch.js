// TermiAgents: a Claude Code terminal with a role — the workspace's manager,
// or a worker that owns one repo/folder. The role is not a different program,
// only a handful of launch flags added when the terminal starts. Pure helpers,
// shared by the renderer, the main process and the tests. See docs/TERMIAGENT.md.

export const ROLES = ['manager', 'worker'];

export function isRole(role) {
  return ROLES.includes(role);
}

// The session name is three things at once: the line the owner reads in the
// Claude app's session list (Remote Control), the address other Claude Code
// sessions message (SendMessage), and an argument on a shell command line.
// So it leads with the workspace — "[Ocean Park] Api", the manager marked
// "[Ocean Park] Boss (manager)" — which keeps a workspace's agents together in
// a list, and each part keeps only letters, digits, space, dot, underscore and
// hyphen: nothing that means something inside quotes in any shell (quoteArg).
// Claude Code delivers to such a name as it is (checked on 2.1.347).
const PART_MAX = 28;

export function sessionName(workspaceName, terminalName, role) {
  const clean = (s) => String(s || '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N} ._-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PART_MAX)
    .trim();
  const ws = clean(workspaceName) || 'workspace';
  const t = clean(terminalName) || 'agent';
  return `[${ws}] ${t}${role === 'manager' ? ' (manager)' : ''}`;
}

// Which agents of a workspace get Remote Control. The manager always does: it
// is the one the owner talks to. Workers do unless the workspace says
// "manager only" — with it, a worker's permission question reaches the owner's
// phone in that worker's own session, instead of going round by the manager.
export const REMOTE_ALL = 'all';
export const REMOTE_MANAGER = 'manager';

export function remoteSetting(workspace) {
  return workspace && workspace.agentRemote === REMOTE_MANAGER ? REMOTE_MANAGER : REMOTE_ALL;
}

export function hasRemoteControl(role, workspace) {
  if (!isRole(role)) return false;
  return role === 'manager' || remoteSetting(workspace) === REMOTE_ALL;
}

export function shellKind(shell) {
  const s = String(shell || '').toLowerCase();
  if (/(^|[\\/])(powershell|pwsh)(\.exe)?$/.test(s)) return 'powershell';
  if (/(^|[\\/])cmd(\.exe)?$/.test(s)) return 'cmd';
  return 'posix';
}

// One argument, quoted for the shell the command is typed into. Single quotes
// are literal in PowerShell and in POSIX shells (no $ or backtick expansion);
// cmd.exe only knows double quotes.
export function quoteArg(value, shell) {
  const v = String(value);
  const kind = shellKind(shell);
  if (kind === 'cmd') return '"' + v.replace(/"/g, '') + '"';
  if (kind === 'powershell') return "'" + v.replace(/'/g, "''") + "'";
  return "'" + v.replace(/'/g, "'\\''") + "'";
}

// A folder as the path of a Claude Code permission rule: everything below it.
// Rules write an absolute path as //<path>, a Windows drive as //c/<path>.
// Returns null where the path cannot be written as a rule without a doubt
// (a network share, a relative path, characters that mean something in a
// pattern or would end the rule early).
export function folderRule(dir) {
  const raw = String(dir || '').trim();
  let p = null;
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(raw);
  if (drive) p = '//' + drive[1].toLowerCase() + '/' + drive[2].replace(/\\/g, '/');
  else if (/^\/[^/]/.test(raw) && !raw.includes('\\')) p = '/' + raw;
  if (!p) return null;
  p = p.replace(/\/+$/, '');
  if (/[*?[\]{}(),]/.test(p) || p.length < 4) return null;
  return p + '/**';
}

const CLAUDE_CMD = /^\s*claude(\.exe|\.cmd)?(\s|$)/i;

export function isClaudeCommand(command) {
  return CLAUDE_CMD.test(String(command || ''));
}

// Add the role's flags to a `claude …` command. Computed at every start rather
// than stored in the terminal's command, so a renamed terminal or workspace, or
// a workspace that was linked to a folder since, takes effect on the next start.
//   name         session name (see sessionName)
//   roleFile     instructions appended to the system prompt
//   settingsFile permission rules for agents (who may message whom, what asks)
//   addDirs      folders outside the terminal's own that it may read and write
//                (the knowledge base). Granted as Read/Edit rules, not with
//                --add-dir: Claude Code asks "do you trust this folder?" for
//                an added folder at every start, because it would load that
//                folder's skills, commands and git settings. A rule gives the
//                file tools access and loads nothing, so there is nothing to
//                ask. --add-dir remains for a path that cannot be a rule.
//   remote       start with Remote Control, under the same name: the owner
//                chats with a manager, and answers any agent's permission
//                questions, from the Claude app (see hasRemoteControl). A
//                manager gets it whatever is passed.
export function withRoleFlags(command, { role, name, roleFile, settingsFile, addDirs = [], shell, remote = false } = {}) {
  const base = String(command || '').trim();
  if (!isRole(role) || !isClaudeCommand(base)) return base;
  const q = (v) => quoteArg(v, shell);
  const parts = [base];
  const rules = [];
  const added = [];
  for (const d of addDirs.filter(Boolean)) {
    const rule = folderRule(d);
    if (rule) rules.push(`Read(${rule})`, `Edit(${rule})`);
    else added.push(d);
  }
  // Both flags take a list: keep them ahead of another flag so it ends there.
  if (added.length) parts.push('--add-dir ' + added.map(q).join(' '));
  if (rules.length) parts.push('--allowedTools ' + rules.map(q).join(' '));
  if (roleFile) parts.push('--append-system-prompt-file ' + q(roleFile));
  if (settingsFile) parts.push('--settings ' + q(settingsFile));
  if (name) parts.push('--name ' + q(name));
  if ((role === 'manager' || remote) && name) parts.push('--remote-control ' + q(name));
  return parts.join(' ');
}
