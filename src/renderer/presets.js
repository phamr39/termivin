// Terminal type presets and approval-prompt detection patterns.

const isWin = window.termivin.platform === 'win32';

export function defaultShell() {
  if (isWin) return 'powershell.exe';
  return window.termivin.platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
}

export const TYPES = {
  claude: {
    label: 'Claude Code',
    command: 'claude --model opus',
    restoreCommand: 'claude --model opus --continue',
    color: '#d97757',
    icon: '✳',
  },
  codex: {
    label: 'Codex',
    command: 'codex',
    restoreCommand: 'codex resume --last',
    color: '#19c37d',
    icon: '◆',
  },
  shell: {
    label: isWin ? 'PowerShell' : 'Shell',
    command: '',
    restoreCommand: '',
    color: '#5ea0ef',
    icon: '❯',
  },
  ...(isWin
    ? {
        cmd: {
          label: 'CMD',
          shell: 'cmd.exe',
          command: '',
          restoreCommand: '',
          color: '#c7cdd6',
          icon: '❯',
        },
      }
    : {}),
  custom: {
    label: 'Custom command',
    command: '',
    restoreCommand: '',
    color: '#b48ce8',
    icon: '▸',
  },
};

// Terminal types that run an AI agent rather than a bare shell. Only these get
// the agent-bus connect button and count as peers: typing a prompt into a
// plain shell just executes it as a command.
const AGENT_TYPES = ['claude', 'codex', 'custom'];

export function isAgentType(type) {
  return AGENT_TYPES.includes(type);
}

// The agent bus carries messages to and from agents that are not Claude Code
// (Codex, a custom agent CLI). Claude Code agents talk to each other with
// Claude Code's own messages, so for a Claude Code terminal the bus only
// matters when its workspace has another kind of agent to talk to.
export function busMatters(ws, t) {
  // a TermiAgent role is only ever given to a Claude Code terminal
  const claude = (x) => x.type === 'claude' || !!x.role;
  if (!t || t.external) return false;
  if (!claude(t)) return isAgentType(t.type);
  return !!ws && ws.terminals.some((x) => !x.external && !claude(x) && isAgentType(x.type));
}

export function typeInfo(type) {
  if (type === 'external') {
    return { label: 'External window', command: '', restoreCommand: '', color: '#e8a13c', icon: '⧉' };
  }
  return TYPES[type] || TYPES.custom;
}

// --- Claude Code permission modes -----------------------------------------
// Inside a session Shift+Tab cycles these, but reaching auto mode that way
// costs three keystrokes and a confirmation dialog every single time, and the
// choice is forgotten when the session is restored. Passing the mode on the
// command line instead makes it part of the terminal's saved command, so a
// restored terminal comes back in the same mode. Values are exactly what
// `claude --permission-mode` accepts.
export const PERMISSION_MODES = [
  { value: '', label: 'Ask each time (default)' },
  { value: 'auto', label: 'Auto — Claude vets each call' },
  { value: 'acceptEdits', label: 'Accept file edits' },
  { value: 'plan', label: 'Plan only' },
];

// Only Claude Code takes this flag. Codex spells its equivalent differently, so
// it keeps using a hand-written startup command.
export function supportsPermissionMode(type) {
  return type === 'claude';
}

const MODE_FLAG = /\s*--permission-mode(?:=|\s+)[A-Za-z]+/g;

// Rewrite a startup/restore command to carry exactly one --permission-mode flag
// (or none). Editing the command by hand still works — this only ever touches
// that flag.
export function withPermissionMode(command, mode) {
  const bare = String(command || '').replace(MODE_FLAG, '').trim();
  if (!bare || !mode) return bare;
  return bare + ' --permission-mode ' + mode;
}

// What the mode dropdown should show for an existing command (clone / edit).
export function readPermissionMode(command) {
  const m = /--permission-mode(?:=|\s+)([A-Za-z]+)/.exec(String(command || ''));
  const found = m ? m[1] : '';
  return PERMISSION_MODES.some((p) => p.value === found) ? found : '';
}

// --- Name generators ------------------------------------------------------

export const WORKSPACE_NAMES = [
  'Riverside', 'The Harmony', 'Symphony', 'Green Villas', 'Green Bay',
  'Skylake', 'Smart City', 'West Point', 'Metropolis', 'Gardenia',
  'Times City', 'Royal City', 'Ocean Park', 'Olympic', 'Global Gate',
  'HaLongXanh',
];

const TERMI_SUFFIXES = [
  'Mec', 'School', 'Uni', 'Space', 'Fast', 'Wonder', 'Safari',
  'Homes', 'Pearl', 'Film', 'City', 'Eco', 'Com',
];

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// Random workspace name not already in use; falls back to a numbered variant.
export function randomWorkspaceName(existingNames) {
  const used = new Set(existingNames.map((n) => n.toLowerCase()));
  const free = WORKSPACE_NAMES.filter((n) => !used.has(n.toLowerCase()));
  if (free.length) return pick(free);
  const base = pick(WORKSPACE_NAMES);
  let i = 2;
  while (used.has(`${base} ${i}`.toLowerCase())) i++;
  return `${base} ${i}`;
}

// Random terminal name like "TermiFast"; avoids duplicates when possible.
export function randomTerminalName(existingNames = []) {
  const used = new Set(existingNames.map((n) => n.toLowerCase()));
  const free = TERMI_SUFFIXES.map((s) => 'Termi' + s).filter((n) => !used.has(n.toLowerCase()));
  if (free.length) return pick(free);
  const base = 'Termi' + pick(TERMI_SUFFIXES);
  let i = 2;
  while (used.has(`${base} ${i}`.toLowerCase())) i++;
  return `${base} ${i}`;
}

// --- Approval prompt detection -------------------------------------------
// Shared with the main process (session hub → remote), so both sides agree on
// what counts as a waiting prompt.
export { detectApproval, approvalKeys, optionKeys, summarize } from '../shared/approval.js';
