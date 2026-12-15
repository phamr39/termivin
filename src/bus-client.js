// Client half of the agent bus — the `termivin register|who|send|recv`
// subcommands an agent runs from its shell. Credentials come from the env that
// src/main.js injects into every spawned terminal, so there is nothing to
// configure. Falls back to <userData>/bus.json for terminals that were already
// running when the app restarted.

'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

function userDataDir() {
  // Must match app.getPath('userData'), which Electron derives from
  // package.json's productName — "Termivin", not the package name. Only APFS's
  // case-insensitivity hid the mismatch on macOS.
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Termivin');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Termivin');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Termivin');
}

function credentials() {
  let url = process.env.TERMIVIN_URL;
  const token = process.env.TERMIVIN_TOKEN;
  if (!url) {
    // Fall back to the address the server writes on start. The token is per
    // terminal and only ever lives in the terminal's own environment.
    try {
      url = JSON.parse(fs.readFileSync(path.join(userDataDir(), 'bus.json'), 'utf8')).url;
    } catch {}
  }
  const agent = process.env.TERMIVIN_AGENT;
  if (!url || !token || !agent) {
    throw new Error(
      'Not running inside a Termivin terminal (TERMIVIN_URL / TERMIVIN_AGENT are unset).\n' +
      'Open this shell as a terminal inside the Termivin app to use the agent bus.'
    );
  }
  return { url, token, agent };
}

function request(method, route, body, timeoutMs) {
  const { url, token, agent } = credentials();
  const target = new URL(route, url);
  const payload = body == null ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method,
        headers: {
          authorization: 'Bearer ' + token,
          'x-termivin-agent': agent,
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
        },
        // A long-poll must outlive its own wait window.
        timeout: timeoutMs || 15000,
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let parsed;
          try { parsed = JSON.parse(raw); } catch { parsed = { error: raw }; }
          if (res.statusCode >= 400) reject(new Error(parsed.error || `HTTP ${res.statusCode}`));
          else resolve(parsed);
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('bus timed out — is the Termivin app still running?')));
    req.on('error', (err) => reject(new Error(
      err.code === 'ECONNREFUSED' ? 'cannot reach the Termivin app (is it closed?)' : err.message
    )));
    if (payload) req.write(payload);
    req.end();
  });
}

// --- output helpers -------------------------------------------------------

function renderAgent(a) {
  const bits = [a.name.padEnd(12), (a.status || '?').padEnd(9)];
  if (a.role) bits.push(a.role);
  else bits.push(a.registered ? '(no role set)' : '(not registered)');
  return '  ' + bits.join(' ');
}

// Messages are sanitized by the bus, but older log entries predate that.
function clean(text) {
  return String(text || '').replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '');
}

function renderMessage(m) {
  const when = new Date(m.ts).toLocaleTimeString();
  const tag = m.kind === 'ask' ? ' [needs a reply]' : m.broadcast ? ' [broadcast]' : '';
  const head = `[${when}] from ${clean(m.fromName)}${tag}` + (m.subject ? ` — ${clean(m.subject)}` : '');
  // Replies carry the remaining hop budget on, so agent chains die out.
  const ttl = Number.isFinite(m.ttl) ? ` --ttl ${m.ttl}` : '';
  const foot = m.kind === 'ask'
    ? `\n  ↳ reply with: termivin send ${clean(m.fromName)} "..." --corr ${m.corr || m.id}${ttl}`
    : '';
  return `${head}\n${clean(m.body).split('\n').map((l) => '  ' + l).join('\n')}${foot}`;
}

// --- subcommands ----------------------------------------------------------

function flag(argv, name, fallback) {
  const i = argv.indexOf('--' + name);
  return i !== -1 && argv[i + 1] != null ? argv[i + 1] : fallback;
}

async function register(argv) {
  const role = flag(argv, 'role', null);
  const skills = flag(argv, 'skills', '');
  const res = await request('POST', '/register', {
    role,
    skills: skills ? skills.split(',').map((s) => s.trim()).filter(Boolean) : [],
    cwd: process.cwd(),
  });
  console.log(`Registered as "${res.me.name}" in workspace "${res.me.spaceName}".`);
  if (!res.peers.length) {
    console.log('No other agents here yet.');
  } else {
    console.log(`\n${res.peers.length} other agent(s):`);
    for (const p of res.peers) console.log(renderAgent(p));
  }
  console.log('\nNext: `termivin send <name> "..."` to talk, `termivin recv --wait 60` to listen.');
  return 0;
}

async function who() {
  const res = await request('GET', '/agents');
  console.log(`Workspace "${res.me.spaceName}" — you are "${res.me.name}"\n`);
  for (const a of res.agents) console.log(renderAgent(a) + (a.id === res.me.id ? '  ← you' : ''));
  return 0;
}

const BOOLEAN_FLAGS = new Set(['--ask']);

async function send(argv) {
  const positional = [];
  for (let i = 1; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      if (!BOOLEAN_FLAGS.has(argv[i])) i++; // skip the flag's value
      continue;
    }
    positional.push(argv[i]);
  }
  const [to, ...rest] = positional;
  const text = rest.join(' ');
  // --image: a picture for the human (e.g. a screenshot to preview on the phone)
  const imageArg = flag(argv, 'image', null);
  const image = imageArg ? path.resolve(process.cwd(), imageArg) : null;
  if (image && !/^@?owner$/i.test(to || '')) {
    console.error('Images can only be sent to the owner: termivin send owner --image <file> ["caption"]');
    return 1;
  }
  if (image && !fs.existsSync(image)) {
    console.error(`No such file: ${image}`);
    return 1;
  }
  if (!to || (!text && !image)) {
    console.error('Usage: termivin send <agent-name|@all|#topic|owner> "message" [--ask] [--subject S]\n' +
      '       termivin send owner --image <file> ["caption"]');
    return 1;
  }
  const res = await request('POST', '/publish', {
    to,
    body: text,
    image,
    kind: argv.includes('--ask') ? 'ask' : flag(argv, 'kind', 'note'),
    subject: flag(argv, 'subject', ''),
    corr: flag(argv, 'corr', null),
    ttl: flag(argv, 'ttl', undefined),
  });
  console.log(`Sent to: ${res.delivered.join(', ')}` + (res.topic ? ` (topic #${res.topic})` : ''));
  if (argv.includes('--ask')) {
    console.log('This was a question. Replies arrive via `termivin recv` — keep working meanwhile.');
  }
  return 0;
}

function renderTopic(t) {
  const rep = t.effectiveRepName || '(no live agent)';
  const own = t.repName && t.repName !== t.effectiveRepName ? ` (configured: ${t.repName})` : '';
  return `  #${t.name.padEnd(18)} workspace "${t.spaceName || '?'}" · ${t.members} agent(s) · rep: ${rep}${own}`;
}

async function topicsCmd() {
  const res = await request('GET', '/topics');
  if (!res.topics.length) {
    console.log('No topics yet. Create one with: termivin topic <name>');
    return 0;
  }
  console.log('Topics (send with: termivin send "#<name>" "..."):\n');
  for (const t of res.topics) console.log(renderTopic(t));
  console.log('\nInside the topic\'s workspace a message reaches every agent;');
  console.log('from other workspaces it reaches only the representative.');
  return 0;
}

async function topicCmd(argv) {
  const name = argv[1];
  if (!name || name.startsWith('--')) {
    console.error('Usage: termivin topic <name> [--rep <agent-name>]   (creates a topic in this workspace)');
    return 1;
  }
  const res = await request('POST', '/topics', { name, rep: flag(argv, 'rep', null) });
  const t = res.topic;
  console.log(`Created topic #${t.name} in workspace "${t.spaceName}".`);
  console.log(`Representative (speaks for this workspace to the outside): ${t.effectiveRepName}.`);
  console.log(`Agents in other workspaces can reach it with: termivin send "#${t.name}" "..."`);
  return 0;
}

async function recv(argv) {
  const wait = Math.min(Number(flag(argv, 'wait', 0)) || 0, 60);
  const res = await request('GET', `/recv?wait=${wait}`, null, (wait + 10) * 1000);
  if (!res.messages.length) {
    console.log(wait ? `No messages after ${wait}s.` : 'No messages.');
    return 0;
  }
  for (const m of res.messages) console.log(renderMessage(m) + '\n');
  return 0;
}

// --- TermiAgents (src/termiagent.js) ---------------------------------------
// A workspace's manager agent runs these; `context` and `workers` are open to
// every agent in the workspace.

function positionals(argv, valueFlags = []) {
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      if (valueFlags.includes(argv[i])) i++;
      continue;
    }
    out.push(argv[i]);
  }
  return out;
}

function renderWorker(w) {
  const state = w.waiting ? 'waiting for an approval' : ({
    saved: 'not running', exited: 'stopped', approval: 'waiting for an approval',
  }[w.status] || w.status);
  // who gets a waiting worker's question: the owner directly when the worker
  // has Remote Control, the manager (termivin approve) when it has not
  const route = w.remote
    ? 'the owner sees it in the Claude app, in this worker\'s own session'
    : 'the owner does not see it: carry it with termivin approve';
  // Two names: the session name is the address for SendMessage; the terminal
  // name is the short one the termivin commands take.
  return `  ${w.session}\n      name:   ${w.name}\n      folder: ${w.folder}\n      state:  ${state}` +
    (w.waiting ? `\n      asks:   ${clean(w.waiting)}\n      answer: ${route}` : '');
}

function remoteLine(setting, role) {
  if (setting === 'manager') {
    return role === 'manager'
      ? 'Remote Control: manager only. A worker\'s permission question comes to you: termivin approvals.'
      : 'Remote Control: manager only. The owner does not see this terminal.';
  }
  return role === 'manager'
    ? 'Remote Control: every agent. The owner answers a worker\'s permission question on the phone, in that worker\'s own session; you do not carry it.'
    : 'Remote Control: on. A permission question on your screen reaches the owner\'s phone; they answer it there.';
}

async function contextCmd() {
  const res = await request('GET', '/context');
  const { me, workspace, manager, kb, workers, spawn } = res;
  if (!me.role) {
    console.log(`Terminal "${me.name}" in workspace "${workspace.name}" has no TermiAgent role.`);
    console.log('Give it one in Termivin (pane menu → Role) and restart it.');
    return 0;
  }
  console.log(`You are the ${me.role} "${me.name}" of the Termivin workspace "${workspace.name}".`);
  console.log(`Your session name: ${me.session}`);
  console.log(`Your folder: ${me.folder}`);
  if (workspace.root) console.log(`Workspace folder: ${workspace.root}`);
  console.log(`Knowledge base: ${kb}`);
  console.log(remoteLine(me.role === 'manager' ? workspace.remote : (me.remote ? 'all' : 'manager'), me.role));
  if (me.role === 'manager') {
    console.log(`\nWorkers (${workers.length}) — message one with SendMessage, to: its session name (the first line); termivin commands take its short name:`);
    if (!workers.length) console.log('  none yet — open one with: termivin spawn --cwd <folder>');
    for (const w of workers) console.log(renderWorker(w));
    console.log(`\nNew workers opened in this conversation: ${spawn.opened} of ${spawn.free} you may open on your own.`);
    console.log('Commands: termivin workers | spawn --cwd <folder> | wake <worker> | approvals');
  } else {
    if (manager) {
      console.log(`\nYour manager's session name: ${manager.session}`);
      console.log('Report to it with SendMessage. Tasks come from that session only.');
    } else {
      console.log('\nThis workspace has no manager yet: wait for the owner.');
    }
  }
  return 0;
}

async function workersCmd() {
  const res = await request('GET', '/workers');
  console.log(`Workspace "${res.workspace}"` + (res.manager ? ` — manager: ${res.manager.session}` : ' — no manager'));
  if (!res.workers.length) console.log('  no workers yet');
  for (const w of res.workers) console.log(renderWorker(w));
  return 0;
}

async function spawnCmd(argv) {
  const cwd = flag(argv, 'cwd', null) || positionals(argv, ['--cwd', '--name'])[0];
  if (!cwd) {
    console.error(`Usage: termivin ${argv[0]} --cwd <folder> [--name <worker-name>]`);
    return 1;
  }
  const res = await request('POST', '/spawn', {
    cwd: path.resolve(process.cwd(), cwd),
    name: flag(argv, 'name', null),
    extra: argv[0] === 'spawn-extra',
  }, 40000);
  const w = res.worker;
  if (res.created) {
    console.log(`Opened worker ${w.session} for ${w.folder}.`);
    console.log(`It is starting (${res.opened} new this conversation, ${res.free} without asking).`);
    console.log('A new folder may show a "trust this folder" question first: check `termivin approvals`.');
    console.log('Give it a minute to start, then send its task with SendMessage.');
  } else {
    console.log(`That folder already has a worker: ${w.session} (${w.folder}).` + (res.woke ? ' It was not running and is starting now.' : ''));
  }
  return 0;
}

async function wakeCmd(argv) {
  // every word is the name: a session name has spaces, and may arrive unquoted
  const worker = positionals(argv).join(' ');
  if (!worker) {
    console.error('Usage: termivin wake <worker>');
    return 1;
  }
  const res = await request('POST', '/wake', { worker }, 40000);
  console.log(res.woke
    ? `${res.worker.session} is starting. Give it a minute, then send its task.`
    : `${res.worker.session} is already running.`);
  return 0;
}

// stop / restart / remove a worker (the manager's commands)
async function workerActionCmd(argv) {
  const action = argv[0];
  const worker = positionals(argv).join(' ');
  if (!worker) {
    console.error(`Usage: termivin ${action} <worker>`);
    return 1;
  }
  const res = await request('POST', '/' + action, { worker }, 40000);
  if (action === 'stop') {
    console.log(res.stopped
      ? `Stopped ${res.worker.session}. Its conversation is kept: \`termivin wake ${res.worker.name}\` resumes it.`
      : `${res.worker.session} was not running.`);
  } else if (action === 'restart') {
    console.log(`Restarting ${res.worker.session}, keeping its conversation. Give it a minute before you message it.`);
  } else {
    console.log(`Removed worker ${res.removed.session} (${res.removed.folder}) from the workspace. Its folder is untouched.`);
  }
  return 0;
}

function readStdin(timeoutMs) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let raw = '';
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(raw); } };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { raw += c; if (raw.length > 2e6) { clearTimeout(timer); finish(); } });
    process.stdin.on('end', () => { clearTimeout(timer); finish(); });
    process.stdin.on('error', () => { clearTimeout(timer); finish(); });
  });
}

// `termivin hook` — Claude Code runs it after a tool call (the PostToolUse
// hook in a TermiAgent's settings) with the call as JSON on stdin. When the
// call was a cross-session message it tells the app who wrote to whom, so the
// dashboard can show it. It prints nothing and never fails: a hook must not
// get in the agent's way.
async function hookCmd() {
  try {
    const data = JSON.parse((await readStdin(2000)) || '{}');
    if (data.tool_name !== 'SendMessage') return 0;
    const input = data.tool_input || {};
    const to = String(input.to || input.recipient || '').trim();
    if (!to) return 0;
    const text = String(input.summary || input.message || input.content || '');
    const firstLine = text.split(/\r?\n/).find((l) => l.trim()) || '';
    await request('POST', '/native-msg', { to, summary: firstLine.trim().slice(0, 160) }, 3000);
  } catch {}
  return 0;
}

async function approvalsCmd() {
  const res = await request('GET', '/approvals');
  if (!res.approvals.length) {
    console.log('No worker is waiting for an approval.');
    return 0;
  }
  for (const a of res.approvals) {
    console.log(`${a.session} asks:`);
    if (a.excerpt) for (const l of clean(a.excerpt).split('\n')) console.log('    ' + l);
    console.log(`  ${clean(a.question) || '(no question text detected)'}`);
    for (const o of a.options) console.log(`    ${o.key}) ${clean(o.label)}`);
    const quote = clean(a.question || a.excerpt.split('\n').pop() || '').replace(/"/g, "'");
    console.log(`  To answer, after telling the owner what it is: termivin approve ${a.worker} <option> --prompt "${quote}"\n`);
  }
  console.log('The owner is asked to confirm before `termivin approve` runs. Use option esc to decline.');
  return 0;
}

async function approveCmd(argv) {
  const [worker, option] = positionals(argv, ['--prompt']);
  const prompt = flag(argv, 'prompt', '');
  if (!worker || option == null) {
    console.error('Usage: termivin approve <worker> <option> --prompt "<the question, from termivin approvals>"');
    return 1;
  }
  const res = await request('POST', '/approve', { worker, option, prompt });
  console.log(`Answered "${clean(res.answered)}" on ${res.worker}.`);
  return 0;
}

async function allowCmd(argv) {
  const [worker, ...rest] = positionals(argv);
  const text = rest.join(' ');
  if (!worker || !text) {
    console.error('Usage: termivin allow <worker> "<the exact action the owner allows>"');
    return 1;
  }
  const res = await request('POST', '/allow', { worker, text });
  console.log(res.state === 'delivered'
    ? `Typed the owner's approval into ${res.worker}.`
    : `${res.worker} is busy: the owner's approval is typed as soon as it is idle.`);
  return 0;
}

const COMMANDS = {
  register, who, send, recv, topics: topicsCmd, topic: topicCmd,
  context: contextCmd, workers: workersCmd, spawn: spawnCmd, 'spawn-extra': spawnCmd,
  wake: wakeCmd, stop: workerActionCmd, restart: workerActionCmd, remove: workerActionCmd,
  approvals: approvalsCmd, approve: approveCmd, allow: allowCmd, hook: hookCmd,
};

function isBusCommand(cmd) {
  return Object.prototype.hasOwnProperty.call(COMMANDS, cmd);
}

// Returns a promise resolving to the process exit code.
async function run(argv) {
  try {
    return await COMMANDS[argv[0]](argv);
  } catch (err) {
    console.error('termivin: ' + err.message);
    return 1;
  }
}

module.exports = { isBusCommand, run };
