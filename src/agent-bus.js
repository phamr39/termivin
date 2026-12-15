// Agent bus: a loopback HTTP server that lets the AI agents running in one
// workspace discover each other and exchange messages. Design notes and the
// security rationale live in docs/AGENT-BUS.md.
//
// Agents have no event loop, so there is no real subscribe: delivery is a
// long-poll (`GET /recv?wait=N`) that blocks inside the agent's shell tool.
// Everything else is a plain request/response.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_WAIT_MS = 60000; // cap: Claude Code kills bash calls at ~2 minutes
const RATE_LIMIT = 20; // messages per agent per minute
const RATE_WINDOW_MS = 60000;
const DEFAULT_TTL = 3;

let server = null;
let token = null;
let url = null;
let dataDir = null;
let onEvent = () => {};

// termId -> { role, skills, cwd, registeredAt }
const profiles = new Map();
// termId -> Message[] awaiting delivery
const pending = new Map();
// termId -> { resolve, timer }
const waiters = new Map();
// termId -> { count, resetAt }
const rate = new Map();
// Live view of the renderer's state: termId -> { termId, spaceId, spaceName,
// name, type, status }. Pushed on every render/status change.
let roster = new Map();

// --- topics ---------------------------------------------------------------
// A topic belongs to one workspace. Inside that workspace, a message to the
// topic is a broadcast every agent hears; from any OTHER workspace it is
// delivered to the topic's representative agent only — the one terminal that
// speaks for the workspace to the outside. Persisted in <dataDir>/topics.json.
// topicId -> { id, name, spaceId, repId, createdAt }
const topics = new Map();

// --- traffic stats (drive the dashboard maps; reset on app start) ----------
const linkCounts = new Map(); // 'fromId>toId' -> count
const agentTraffic = new Map(); // termId -> { sent, recv }
const spaceLinks = new Map(); // 'fromSpaceId>toSpaceId' -> count (cross-space only)
const recentMessages = []; // ring buffer of the last RECENT_MAX deliveries
const RECENT_MAX = 200;

// Asks waiting for a reply — key is `corr || msgId`. The dashboard shows these
// as "N is still waiting for a reply from M" and offers a Nudge button. An entry
// is cleared as soon as any message tagged with the matching `corr` is
// delivered, and expires after ASK_TTL_MS so a forgotten ask doesn't stay red
// forever. Reset on app start; rebuilt when logs replay.
const outstandingAsks = new Map();
const ASK_TTL_MS = 60 * 60 * 1000;

function askKeyFor(msg) {
  return msg.corr || msg.id;
}

// The receiver's `to` isn't on the msg passed to bumpTraffic-style helpers,
// so callers pass the fully-resolved (msg, toId, toName) triple.
function recordAsk(msg, toId, toName, fromSpace, toSpace) {
  const key = askKeyFor(msg);
  if (!key) return;
  outstandingAsks.set(key, {
    key,
    corr: msg.corr || msg.id,
    from: msg.from,
    fromName: msg.fromName,
    fromSpace,
    to: toId,
    toName,
    toSpace,
    subject: msg.subject || '',
    body: (msg.body || '').slice(0, 400),
    ts: msg.ts,
  });
}

function clearAsk(corr) {
  if (corr && outstandingAsks.has(corr)) outstandingAsks.delete(corr);
}

function pruneAsks() {
  const cutoff = Date.now() - ASK_TTL_MS;
  for (const [k, a] of outstandingAsks) if (a.ts < cutoff) outstandingAsks.delete(k);
}

function bumpTraffic(fromId, toId, fromSpace, toSpace) {
  const key = fromId + '>' + toId;
  linkCounts.set(key, (linkCounts.get(key) || 0) + 1);
  const f = agentTraffic.get(fromId) || { sent: 0, recv: 0 };
  f.sent++;
  agentTraffic.set(fromId, f);
  const t = agentTraffic.get(toId) || { sent: 0, recv: 0 };
  t.recv++;
  agentTraffic.set(toId, t);
  if (fromSpace && toSpace && fromSpace !== toSpace) {
    const sk = fromSpace + '>' + toSpace;
    spaceLinks.set(sk, (spaceLinks.get(sk) || 0) + 1);
  }
}

function topicsFile() {
  return path.join(dataDir, 'topics.json');
}

// Temp file + rename: a crash mid-write must not leave a truncated file that
// the loader then silently treats as empty (and the next save persists).
function writeJsonAtomic(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

// Message text ends up printed in agents' terminals — drop control characters
// (ANSI/OSC escapes could retitle windows, write the clipboard, fake prompts).
function stripControl(text) {
  return String(text).replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, '');
}

function saveTopics() {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    writeJsonAtomic(topicsFile(), [...topics.values()]);
  } catch (err) {
    console.error('[bus] topics save failed:', err.message);
  }
}

function loadTopics() {
  try {
    for (const t of JSON.parse(fs.readFileSync(topicsFile(), 'utf8'))) {
      if (t && t.id && t.name && t.spaceId) topics.set(t.id, t);
    }
  } catch {}
}

function findTopicByName(name) {
  const needle = String(name).toLowerCase();
  return [...topics.values()].find((t) => t.name.toLowerCase() === needle) || null;
}

function agentsInSpace(spaceId) {
  return [...roster.values()].filter((a) => a.spaceId === spaceId);
}

// The terminal that answers for a topic when another workspace calls: the
// configured representative if it still exists, else a registered agent in
// the topic's workspace, else any agent there.
function topicRepresentative(topic) {
  if (topic.repId && roster.has(topic.repId)) return roster.get(topic.repId);
  const candidates = agentsInSpace(topic.spaceId);
  return candidates.find((a) => profiles.has(a.termId)) || candidates[0] || null;
}

function createTopic(name, spaceId, repId) {
  const clean = String(name || '').trim().replace(/^#/, '').slice(0, 60);
  if (!clean) return { ok: false, error: 'topic name required' };
  const existing = findTopicByName(clean);
  if (existing) {
    return { ok: false, error: `topic "${clean}" already exists`, topic: existing };
  }
  const topic = {
    id: 'tp_' + crypto.randomBytes(5).toString('hex'),
    name: clean,
    spaceId,
    repId: repId || null,
    createdAt: Date.now(),
  };
  topics.set(topic.id, topic);
  saveTopics();
  onEvent({ type: 'topic', op: 'create', topic });
  return { ok: true, topic };
}

function updateTopic(id, patch) {
  const topic = topics.get(id);
  if (!topic) return { ok: false, error: 'no such topic' };
  if (patch.name) {
    const clean = String(patch.name).trim().replace(/^#/, '').slice(0, 60);
    const other = findTopicByName(clean);
    if (other && other.id !== id) return { ok: false, error: `topic "${clean}" already exists` };
    if (clean) topic.name = clean;
  }
  if ('repId' in patch) topic.repId = patch.repId || null;
  saveTopics();
  onEvent({ type: 'topic', op: 'update', topic });
  return { ok: true, topic };
}

function deleteTopic(id) {
  const topic = topics.get(id);
  if (!topic) return { ok: false, error: 'no such topic' };
  topics.delete(id);
  saveTopics();
  onEvent({ type: 'topic', op: 'delete', topic });
  return { ok: true };
}

function queueFor(id) {
  if (!pending.has(id)) pending.set(id, []);
  return pending.get(id);
}

// --- persistence ----------------------------------------------------------
// One append-only log per workspace. Records are {t:'msg'|'deliver'}; the
// pending queues are rebuilt by replaying the log at startup, so messages
// nobody picked up survive an app restart.

function logFile(spaceId) {
  return path.join(dataDir, `${String(spaceId).replace(/[^\w.-]/g, '_')}.jsonl`);
}

function append(spaceId, record) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(logFile(spaceId), JSON.stringify(record) + '\n', 'utf8');
  } catch (err) {
    console.error('[bus] log write failed:', err.message);
  }
}

function replayLogs() {
  let files;
  try {
    files = fs.readdirSync(dataDir).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return;
  }
  const replayedRecent = [];
  for (const f of files) {
    let lines;
    try {
      lines = fs.readFileSync(path.join(dataDir, f), 'utf8').split('\n');
    } catch {
      continue;
    }
    const spaceId = f.slice(0, -'.jsonl'.length); // sanitized == original for our ids
    const undelivered = new Map(); // messageId -> {to, msg}
    for (const line of lines) {
      if (!line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (rec.t === 'msg') {
        undelivered.set(rec.msg.id + '>' + rec.to, rec);
        // Rebuild the traffic map from the log, so the dashboard's links and
        // feed survive a restart instead of starting from a blank network.
        const m = rec.msg;
        bumpTraffic(m.from, rec.to, rec.fs || spaceId, spaceId);
        // Same for open asks — a "please reply" that outlived the app restart
        // should still appear on the dashboard so the user can nudge for it.
        if (m.corr) clearAsk(m.corr);
        if (m.kind === 'ask') {
          recordAsk(m, rec.to, m.toName, rec.fs || spaceId, spaceId);
        }
        replayedRecent.push({
          ts: m.ts,
          from: m.from,
          fromName: m.fromName,
          fromSpace: rec.fs || spaceId,
          to: rec.to,
          toName: m.toName,
          toSpace: spaceId,
          kind: m.kind,
          subject: m.subject,
          topic: m.topic || null,
          broadcast: !!m.broadcast,
        });
      } else if (rec.t === 'deliver') {
        undelivered.delete(rec.id + '>' + rec.to);
      }
    }
    for (const rec of undelivered.values()) queueFor(rec.to).push(rec.msg);
  }
  replayedRecent.sort((a, b) => a.ts - b.ts);
  recentMessages.push(...replayedRecent.slice(-RECENT_MAX));
  pruneAsks();
}

// --- profile persistence ----------------------------------------------------
// Registrations (role/skills/cwd) must survive an app restart — terminal ids
// are stable, so the profile map maps 1:1 onto restored terminals.

function profilesFile() {
  return path.join(dataDir, 'profiles.json');
}

function saveProfiles() {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    writeJsonAtomic(profilesFile(), Object.fromEntries(profiles));
  } catch (err) {
    console.error('[bus] profiles save failed:', err.message);
  }
}

function loadProfiles() {
  try {
    for (const [id, p] of Object.entries(JSON.parse(fs.readFileSync(profilesFile(), 'utf8')))) {
      if (p && p.registeredAt) profiles.set(id, p);
    }
  } catch {}
}

// --- the owner (the human, e.g. on the phone) --------------------------------
// "owner" is a reserved recipient in every workspace: agents reach the human
// with `termivin send owner "…"`. Those messages are not queued for anyone —
// they are handed to the app (chat view, phone) through the event sink.

function newMid() {
  return 'p_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

function publishToOwner(me, body) {
  const mine = describe(me);
  const msg = {
    mid: newMid(),
    id: 'm_' + crypto.randomBytes(5).toString('hex'),
    ts: Date.now(),
    from: me,
    fromName: mine.name,
    fromSpace: mine.space,
    to: 'owner',
    toName: 'Owner',
    kind: body.kind || 'note',
    subject: body.subject ? stripControl(body.subject).slice(0, 200) : '',
    body: stripControl(body.body || '').slice(0, 20000),
    corr: body.corr || null,
    // An image for the owner (`termivin send owner --image shot.png`): the
    // path on this machine. The app reads, checks and downsizes it.
    image: typeof body.image === 'string' && body.image.length < 1024 ? body.image : null,
  };
  if (!msg.body.trim() && !msg.image) return { ok: false, error: 'empty message' };
  append(mine.space, { t: 'owner', msg });
  if (msg.corr) clearAsk(msg.corr);
  onEvent({ type: 'owner', msg });
  return { ok: true, delivered: ['Owner'] };
}

// The owner writes to an agent (termId), everyone in a workspace ('@all') or a
// topic ('#name'). Returns the recipients' names.
function ownerSend({ to, spaceId, body, subject = '', kind = 'note', corr = null }) {
  const text = stripControl(body || '').slice(0, 20000);
  if (!text.trim()) return { ok: false, error: 'empty' };
  let targets = [];
  let topicName = null;
  const raw = String(to || '');
  const topicMatch = raw.match(/^#(.+)$/);
  if (topicMatch) {
    const topic = findTopicByName(topicMatch[1]);
    if (!topic) return { ok: false, error: 'no_such_topic' };
    topicName = topic.name;
    targets = agentsInSpace(topic.spaceId).map((a) => describe(a.termId)).filter(Boolean);
  } else if (raw === '@all') {
    targets = agentsInSpace(spaceId).map((a) => describe(a.termId)).filter(Boolean);
  } else {
    const d = describe(raw);
    if (d) targets = [d];
  }
  if (!targets.length) return { ok: false, error: 'no_recipients' };
  const base = {
    mid: newMid(),
    ts: Date.now(),
    from: 'owner',
    fromName: 'Owner',
    fromSpace: targets[0].space,
    kind,
    subject: stripControl(subject).slice(0, 200),
    body: text,
    corr,
    ttl: DEFAULT_TTL,
    topic: topicName,
    broadcast: targets.length > 1,
  };
  for (const t of targets) {
    deliver(t.id, { ...base, id: 'm_' + crypto.randomBytes(5).toString('hex'), to: t.id, toName: t.name }, t.space);
  }
  return { ok: true, mid: base.mid, delivered: targets.map((t) => t.name) };
}

// --- delivery -------------------------------------------------------------

function deliver(toId, msg, spaceId) {
  const fromSpace = roster.get(msg.from) ? roster.get(msg.from).spaceId : (msg.fromSpace || null);
  // fs lets the replay rebuild cross-workspace links after a restart
  append(spaceId, { t: 'msg', to: toId, msg, fs: fromSpace });
  bumpTraffic(msg.from, toId, fromSpace, spaceId);
  recentMessages.push({
    ts: msg.ts,
    from: msg.from,
    fromName: msg.fromName,
    fromSpace,
    to: toId,
    toName: msg.toName,
    toSpace: spaceId,
    kind: msg.kind,
    subject: msg.subject,
    topic: msg.topic || null,
    broadcast: !!msg.broadcast,
  });
  if (recentMessages.length > RECENT_MAX) recentMessages.splice(0, recentMessages.length - RECENT_MAX);
  // Any tagged reply closes the outstanding ask, regardless of who sends it.
  if (msg.corr) clearAsk(msg.corr);
  if (msg.kind === 'ask') recordAsk(msg, toId, msg.toName, fromSpace, spaceId);
  onEvent({
    type: 'msg', from: msg.from, to: toId, fromSpace, toSpace: spaceId,
    topic: msg.topic || null, kind: msg.kind, corr: msg.corr || null,
    // full message for the chat view (remote)
    id: msg.id, mid: msg.mid || msg.id, ts: msg.ts, fromName: msg.fromName, toName: msg.toName,
    subject: msg.subject || '', body: String(msg.body || '').slice(0, 4000), broadcast: !!msg.broadcast,
  });
  const waiter = waiters.get(toId);
  if (waiter) {
    waiters.delete(toId);
    clearTimeout(waiter.timer);
    // Anything already queued goes out with the fresh message. The deliver
    // records are written by the /recv handler once the response is confirmed
    // in flight — writing them here would mark messages read even when the
    // client already went away, and the agent would then never see them.
    const queued = peekQueue(toId);
    waiter.resolve([...queued, msg]);
  } else {
    queueFor(toId).push(msg);
    onEvent({
      type: 'mail', to: toId, toName: msg.toName, toSpace: spaceId,
      from: msg.from, fromName: msg.fromName, subject: msg.subject,
      kind: msg.kind, corr: msg.corr || null,
    });
  }
}

// Return every queued message for id WITHOUT marking any of them delivered.
// The caller must confirm delivery once the response has actually left the
// server (see confirmDelivered / returnUndelivered) — otherwise a client that
// disconnects mid-response would silently lose messages that the log already
// marked read.
function peekQueue(id) {
  const q = pending.get(id) || [];
  pending.set(id, []);
  return q;
}

function confirmDelivered(id, spaceId, msgs) {
  if (!msgs.length) return;
  for (const m of msgs) append(spaceId, { t: 'deliver', id: m.id, to: id });
  onEvent({ type: 'read', by: id });
}

// The client went away before it received the batch — put it back at the front
// so the next /recv sees it. Preserves ordering with anything that arrived in
// the meantime.
function returnUndelivered(id, msgs) {
  if (!msgs.length) return;
  const q = pending.get(id) || [];
  pending.set(id, [...msgs, ...q]);
}

function allowed(id) {
  const now = Date.now();
  const bucket = rate.get(id);
  if (!bucket || now > bucket.resetAt) {
    rate.set(id, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (bucket.count >= RATE_LIMIT) return false;
  bucket.count++;
  return true;
}

// --- identity -------------------------------------------------------------

function describe(termId) {
  const live = roster.get(termId);
  const prof = profiles.get(termId) || {};
  if (!live) return null;
  return {
    id: termId,
    name: live.name,
    type: live.type,
    status: live.status,
    space: live.spaceId,
    spaceName: live.spaceName,
    role: prof.role || null,
    skills: prof.skills || [],
    cwd: prof.cwd || null,
    registered: !!prof.registeredAt,
  };
}

function peersOf(termId) {
  const me = roster.get(termId);
  if (!me) return [];
  return [...roster.keys()]
    .filter((id) => roster.get(id).spaceId === me.spaceId)
    .map(describe)
    .filter(Boolean);
}

// What the bus is for: agents that are not Claude Code (Codex, a custom agent
// CLI), and Claude Code talking with them. Two Claude Code terminals talk with
// Claude Code's own cross-session messages instead — delivered into the
// session, no polling — so mail from one to the other is refused here, with
// where to go.
function isClaude(termId) {
  const live = roster.get(termId);
  // a TermiAgent role is only ever given to a Claude Code terminal
  return !!(live && (live.type === 'claude' || live.role));
}
const NATIVE_HINT = 'Claude Code agents talk to each other with the SendMessage tool, not the agent bus '
  + '(session names: `termivin workers`; a terminal needs a TermiAgent role to have one). '
  + 'The bus carries messages to and from Codex and other agents';

// A message one TermiAgent sent another with SendMessage, reported by the
// sender's PostToolUse hook (`termivin hook`). Claude Code delivered it; this
// only feeds the dashboards: traffic between the two, and the activity list.
function recordNative({ from, to, toName, subject }) {
  const a = roster.get(from);
  if (!a) return false;
  const b = to ? roster.get(to) : null;
  const toSpace = b ? b.spaceId : a.spaceId;
  if (b) bumpTraffic(from, to, a.spaceId, toSpace);
  recentMessages.push({
    ts: Date.now(),
    from,
    fromName: a.name,
    fromSpace: a.spaceId,
    to: b ? to : null,
    toName: b ? b.name : stripControl(String(toName || '')).slice(0, 80),
    toSpace,
    kind: 'native',
    subject: stripControl(String(subject || '')).slice(0, 200),
    topic: null,
    broadcast: false,
  });
  if (recentMessages.length > RECENT_MAX) recentMessages.splice(0, recentMessages.length - RECENT_MAX);
  onEvent({ type: 'native', from, to: b ? to : null, fromSpace: a.spaceId, toSpace });
  return true;
}

// Resolve a recipient by id or (case-insensitive) name, within the sender's
// workspace only — the bus is scoped per workspace by design.
function resolveTargets(fromId, to) {
  const peers = peersOf(fromId).filter((p) => p.id !== fromId);
  if (!to || to === '@all' || to === 'all') return peers;
  const needle = String(to).toLowerCase();
  return peers.filter((p) => p.id === to || p.name.toLowerCase() === needle);
}

// --- HTTP -----------------------------------------------------------------

function send(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

// send() plus the delivery bookkeeping: only mark the batch delivered once the
// bytes have actually flushed, and put them back on the queue if the client
// dropped the connection first. Without this, a socket that dies as we write
// leaves the messages "delivered" in the log but never seen by the agent —
// which was the reason a running agent would go quiet mid-session.
function sendMessages(res, id, spaceId, messages) {
  let settled = false;
  res.on('close', () => {
    if (settled) return;
    settled = true;
    if (res.writableFinished) confirmDelivered(id, spaceId, messages);
    else returnUndelivered(id, messages);
  });
  send(res, 200, { messages });
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

async function handle(req, res) {
  const parsed = new URL(req.url, 'http://127.0.0.1');
  const route = parsed.pathname;

  if (route === '/health') return send(res, 200, { ok: true, agents: roster.size });

  // A browser tab on any site can reach 127.0.0.1; a request that carries an
  // Origin is by definition not our CLI, so refuse it outright.
  if (req.headers.origin) return send(res, 403, { error: 'origin not allowed' });

  const me = req.headers['x-termivin-agent'] || parsed.searchParams.get('agent');
  if (!me) return send(res, 400, { error: 'missing agent id (TERMIVIN_AGENT)' });

  // Each terminal holds a token bound to its own id, so one agent cannot act
  // as another (read its mail, send in its name) by changing the header.
  const auth = req.headers.authorization || '';
  const supplied = Buffer.from(auth.startsWith('Bearer ') ? auth.slice(7) : '');
  const expected = Buffer.from(agentToken(String(me)));
  const ok = supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
  if (!ok) return send(res, 401, { error: 'bad token' });
  if (!roster.has(me)) return send(res, 404, { error: 'unknown agent: ' + me });

  if (route === '/agents' && req.method === 'GET') {
    return send(res, 200, { me: describe(me), agents: peersOf(me) });
  }

  if (route === '/register' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return send(res, 400, { error: 'invalid json' });
    profiles.set(me, {
      role: body.role ? String(body.role).slice(0, 500) : null,
      skills: Array.isArray(body.skills) ? body.skills.slice(0, 20).map(String) : [],
      cwd: body.cwd ? String(body.cwd) : null,
      registeredAt: Date.now(),
    });
    saveProfiles();
    onEvent({ type: 'register', id: me });
    return send(res, 200, { ok: true, me: describe(me), peers: peersOf(me).filter((p) => p.id !== me) });
  }

  if (route === '/publish' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return send(res, 400, { error: 'invalid json' });
    if (!allowed(me)) return send(res, 429, { error: 'rate limit: 20 messages/minute' });

    // "#name" (or "topic:name") addresses a topic instead of an agent:
    // same-workspace senders broadcast to every agent in the topic's
    // workspace; senders elsewhere reach only the topic's representative.
    let targets;
    let topicName = null;
    const rawTo = String(body.to || '');
    const topicMatch = rawTo.match(/^#(.+)$/) || rawTo.match(/^topic:(.+)$/i);
    if (/^@?owner$/i.test(rawTo.trim())) {
      const r = publishToOwner(me, body);
      return send(res, r.ok ? 200 : 400, r);
    }
    if (topicMatch) {
      const topic = findTopicByName(topicMatch[1]);
      if (!topic) return send(res, 404, { error: `no such topic: #${topicMatch[1]}` });
      topicName = topic.name;
      const mySpace = roster.get(me).spaceId;
      if (topic.spaceId === mySpace) {
        targets = agentsInSpace(topic.spaceId)
          .filter((a) => a.termId !== me)
          .map((a) => describe(a.termId))
          .filter(Boolean);
        if (!targets.length) {
          return send(res, 404, { error: `no other agents in workspace for topic #${topic.name}` });
        }
      } else {
        const rep = topicRepresentative(topic);
        if (!rep) {
          return send(res, 404, { error: `topic #${topic.name} has no live agent to represent it` });
        }
        targets = [describe(rep.termId)].filter(Boolean);
      }
    } else {
      targets = resolveTargets(me, body.to);
      if (!targets.length) {
        return send(res, 404, { error: `no such agent in this workspace: ${body.to || '@all'}` });
      }
    }
    // A broadcast stays one for whoever hears it, however many are left after
    // the next step: agents are told not to answer broadcasts unasked.
    const toMany = targets.length > 1;
    // Claude Code to Claude Code is not bus traffic: leave the Claude Code
    // terminals out of a broadcast, and say so when the message was meant for
    // one of them. Anything to or from another kind of agent goes through.
    if (isClaude(me)) {
      const claudes = targets.filter((t) => isClaude(t.id));
      if (claudes.length) {
        targets = targets.filter((t) => !isClaude(t.id));
        if (!targets.length) {
          const names = claudes.map((t) => t.name).join(', ');
          return send(res, 409, { error: `${names}: Claude Code, like this terminal. ${NATIVE_HINT}` });
        }
      }
    }
    // ttl counts down one per hop; 0 means the chain is exhausted. (A plain
    // `Number(ttl) || DEFAULT` would turn 0 back into the default.)
    const askedTtl = Number(body.ttl);
    const ttl = body.ttl == null || !Number.isFinite(askedTtl) ? DEFAULT_TTL : Math.min(askedTtl, DEFAULT_TTL);
    if (ttl <= 0) return send(res, 200, { ok: true, delivered: 0, note: 'ttl exhausted' });

    const mine = describe(me);
    const base = {
      mid: newMid(),
      ts: Date.now(),
      from: me,
      fromName: mine.name,
      kind: body.kind || 'note',
      subject: body.subject ? stripControl(body.subject).slice(0, 200) : '',
      body: stripControl(body.body || '').slice(0, 20000),
      corr: body.corr || null,
      ttl: ttl - 1,
      topic: topicName,
      broadcast: toMany,
    };
    for (const t of targets) {
      deliver(t.id, { ...base, id: 'm_' + crypto.randomBytes(5).toString('hex'), to: t.id, toName: t.name },
        t.space);
    }
    return send(res, 200, { ok: true, delivered: targets.map((t) => t.name), topic: topicName });
  }

  if (route === '/topics' && req.method === 'GET') {
    return send(res, 200, { topics: describeTopics() });
  }

  // Create (or claim) a topic from an agent. The topic is anchored to the
  // sender's workspace; the sender becomes the representative unless --rep
  // names another agent in the same workspace.
  if (route === '/topics' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return send(res, 400, { error: 'invalid json' });
    const mySpace = roster.get(me).spaceId;
    let repId = me;
    if (body.rep) {
      const needle = String(body.rep).toLowerCase();
      const found = agentsInSpace(mySpace).find(
        (a) => a.termId === body.rep || a.name.toLowerCase() === needle);
      if (!found) return send(res, 404, { error: `no such agent in this workspace: ${body.rep}` });
      repId = found.termId;
    }
    const r = createTopic(body.name, mySpace, repId);
    if (!r.ok) return send(res, 409, { error: r.error });
    return send(res, 200, { ok: true, topic: describeTopic(r.topic) });
  }

  if (route === '/recv' && req.method === 'GET') {
    const space = roster.get(me).spaceId;
    const immediate = peekQueue(me);
    if (immediate.length) return sendMessages(res, me, space, immediate);

    const wait = Math.min(Math.max(Number(parsed.searchParams.get('wait')) || 0, 0), MAX_WAIT_MS / 1000);
    if (!wait) return send(res, 200, { messages: [] });

    // Only one waiter per agent: a second poll replaces the first.
    const existing = waiters.get(me);
    if (existing) {
      clearTimeout(existing.timer);
      existing.resolve([]);
    }
    const messages = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiters.delete(me);
        resolve([]);
      }, wait * 1000);
      waiters.set(me, { resolve, timer });
      req.on('close', () => {
        if (waiters.get(me) && waiters.get(me).timer === timer) {
          waiters.delete(me);
          clearTimeout(timer);
          resolve([]);
        }
      });
    });
    if (res.writableEnded) {
      // Client closed the poll before we could reply — the messages that
      // arrived during the wait must go back on the queue, otherwise the next
      // recv sees nothing and the agent silently loses them.
      returnUndelivered(me, messages);
      return;
    }
    return sendMessages(res, me, space, messages);
  }

  // Routes that are not about messaging (TermiAgents: src/termiagent.js) —
  // same server, same per-terminal token, so the CLI needs nothing new.
  if (extension) {
    const r = await extension({
      route, method: req.method, me, query: parsed.searchParams, readBody: () => readBody(req),
    });
    if (r) return send(res, r.code || 200, r.body);
  }

  return send(res, 404, { error: 'no such route' });
}

let extension = null;

// handler({ route, method, me, query, readBody }) → { code, body } | null
function setExtension(handler) {
  extension = typeof handler === 'function' ? handler : null;
}

// --- snapshots for the renderer -------------------------------------------

function describeTopic(t) {
  const space = agentsInSpace(t.spaceId)[0];
  const rep = topicRepresentative(t);
  return {
    id: t.id,
    name: t.name,
    spaceId: t.spaceId,
    spaceName: space ? space.spaceName : null,
    repId: t.repId,
    repName: t.repId && roster.has(t.repId) ? roster.get(t.repId).name : null,
    effectiveRepId: rep ? rep.termId : null,
    effectiveRepName: rep ? rep.name : null,
    members: agentsInSpace(t.spaceId).length,
    createdAt: t.createdAt,
  };
}

function describeTopics() {
  return [...topics.values()].map(describeTopic);
}

// Everything the dashboard maps need in one call.
function stats() {
  pruneAsks();
  return {
    agents: [...roster.keys()].map(describe).filter(Boolean).map((a) => ({
      ...a,
      pending: pendingCount(a.id),
      traffic: agentTraffic.get(a.id) || { sent: 0, recv: 0 },
    })),
    topics: describeTopics(),
    links: [...linkCounts.entries()].map(([k, count]) => {
      const [from, to] = k.split('>');
      return { from, to, count };
    }),
    spaceLinks: [...spaceLinks.entries()].map(([k, count]) => {
      const [from, to] = k.split('>');
      return { from, to, count };
    }),
    recent: recentMessages.slice(-60),
    // Asks the recipient hasn't replied to yet — the dashboard renders these
    // as "N is waiting on M" rows with a Nudge button that types
    // `termivin recv` into M's pane.
    openAsks: [...outstandingAsks.values()].sort((a, b) => a.ts - b.ts),
  };
}

// --- lifecycle ------------------------------------------------------------

function start(userDataDir, eventSink) {
  if (server) return info();
  dataDir = path.join(userDataDir, 'bus');
  onEvent = typeof eventSink === 'function' ? eventSink : () => {};
  token = crypto.randomBytes(24).toString('hex');
  replayLogs();
  loadTopics();
  loadProfiles();

  server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error('[bus]', err);
      if (!res.headersSent) send(res, 500, { error: String(err.message || err) });
    });
  });
  server.on('error', (err) => console.error('[bus] server error:', err.message));
  server.listen(0, '127.0.0.1', () => {
    url = `http://127.0.0.1:${server.address().port}`;
    try {
      fs.writeFileSync(
        path.join(userDataDir, 'bus.json'),
        // No secret here: tokens are per terminal and only live in their env.
        JSON.stringify({ url, pid: process.pid }, null, 2),
        { encoding: 'utf8', mode: 0o600 }
      );
    } catch (err) {
      console.error('[bus] could not write bus.json:', err.message);
    }
  });
  return info();
}

// The renderer owns terminal status, so it pushes the roster here on every
// render and status change. This is also what scopes the bus per workspace.
function setRoster(list) {
  const next = new Map();
  for (const t of list || []) next.set(t.termId, t);
  let profilesChanged = false;
  for (const id of roster.keys()) {
    if (!next.has(id)) {
      if (profiles.delete(id)) profilesChanged = true;
      const w = waiters.get(id);
      if (w) {
        waiters.delete(id);
        clearTimeout(w.timer);
        w.resolve([]);
      }
    }
  }
  roster = next;
  if (profilesChanged) saveProfiles();
}

function info() {
  return { url, agents: roster.size };
}

// The credential injected into one terminal's environment (TERMIVIN_TOKEN).
function agentToken(termId) {
  return crypto.createHmac('sha256', token || '').update(String(termId)).digest('hex').slice(0, 48);
}

// How many messages are waiting for a terminal — drives the 📬 badge.
function pendingCount(termId) {
  return (pending.get(termId) || []).length;
}

function stop() {
  for (const w of waiters.values()) {
    clearTimeout(w.timer);
    w.resolve([]);
  }
  waiters.clear();
  // Drop in-memory state too: start() replays the log, so leaving the old
  // queues in place would double every undelivered message on a restart.
  pending.clear();
  profiles.clear();
  rate.clear();
  topics.clear();
  linkCounts.clear();
  agentTraffic.clear();
  spaceLinks.clear();
  recentMessages.length = 0;
  outstandingAsks.clear();
  roster = new Map();
  if (server) {
    try { server.close(); } catch {}
    server = null;
  }
}

module.exports = {
  start, stop, setRoster, info, pendingCount, agentToken, ownerSend, recordNative,
  stats, createTopic, updateTopic, deleteTopic, setExtension,
};
