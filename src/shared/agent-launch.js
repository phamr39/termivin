// TermiAgents: a Claude Code terminal with a role — the workspace's manager,
// or a worker that owns one repo/folder. The role is not a different program,
// only a handful of launch flags added when the terminal starts. Pure helpers,
// shared by the renderer, the main process and the tests. See docs/TERMIAGENT.md.

export const ROLES = ['manager', 'worker'];

export function isRole(role) {
  return ROLES.includes(role);
}

// The session name is the address other Claude Code sessions message
// (SendMessage), and it travels on a shell command line — so it is reduced to
// letters, digits, dot, underscore and hyphen, which need no quoting anywhere.
export function sessionName(workspaceName, terminalName) {
  const clean = (s) => String(s || '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  const ws = clean(workspaceName) || 'workspace';
  const t = clean(terminalName) || 'agent';
  return `${ws}-${t}`.slice(0, 60);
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
//                (the knowledge base)
// A manager also gets Remote Control: the owner chats with it from the phone.
export function withRoleFlags(command, { role, name, roleFile, settingsFile, addDirs = [], shell } = {}) {
  const base = String(command || '').trim();
  if (!isRole(role) || !isClaudeCommand(base)) return base;
  const q = (v) => quoteArg(v, shell);
  const parts = [base];
  // --add-dir takes a list: keep it ahead of another flag so it ends there.
  const dirs = addDirs.filter(Boolean);
  if (dirs.length) parts.push('--add-dir ' + dirs.map(q).join(' '));
  if (roleFile) parts.push('--append-system-prompt-file ' + q(roleFile));
  if (settingsFile) parts.push('--settings ' + q(settingsFile));
  if (name) parts.push('--name ' + q(name));
  if (role === 'manager' && name) parts.push('--remote-control ' + q(name));
  return parts.join(' ');
}
