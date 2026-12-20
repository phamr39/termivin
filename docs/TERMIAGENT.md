# TermiAgents — one agent to talk to per workspace

A workspace gets a **manager** agent and any number of **workers**. Each is an
ordinary Claude Code terminal in Termivin. The owner talks to the manager only
— in the chat half of the workspace dashboard, or from the Claude app through
Remote Control — and the manager hands work to the workers, follows up, and
keeps the workspace's knowledge base.

Almost all of it is Claude Code's own machinery. Termivin adds what only the
app can do: start a terminal in a role, open and start terminals for the
manager, and carry a worker's on-screen question to the manager.

## What is native and what Termivin adds

| Need | How |
| --- | --- |
| Manager gives a task to a worker, worker reports back, workers ask each other | Claude Code cross-session messages (`SendMessage`, `notify_when_idle`), addressed by session name. Nothing else: the agent bus does not carry mail between two Claude Code terminals |
| A Claude Code agent talks with a Codex terminal | The agent bus (`termivin send`, `recv`) — the one thing it is still for |
| The app shows who talks to whom | A Claude Code `PostToolUse` hook on `SendMessage` runs `termivin hook` |
| The owner talks to the manager from a phone | Claude Code Remote Control (`--remote-control`) |
| The owner answers any agent's permission question from a phone | Remote Control again, on every agent, each under the name `[Workspace] Terminal` |
| An agent knows its role | `--append-system-prompt-file <role file>` |
| What agents may do without asking | `--settings <file>`: `allow` rules for `SendMessage` and the routine `termivin` commands, `ask` rules for the three that carry the owner's decision |
| Agents share knowledge | A folder of markdown every agent may read and write (a `Read`/`Edit` permission rule) |
| Manager opens, starts, stops, restarts, removes a worker | `termivin spawn`, `wake`, `stop`, `restart`, `remove` → the app |
| A worker's question reaches the owner when the phone cannot show it | `termivin approvals` / `approve` / `allow` → the app, through the manager |
| The workspace on another computer | `.termivin/` in a repository, synced by git |

Codex terminals cannot take a role yet: the role rides on Claude Code flags.

## Where you talk to the manager

- **Dashboard → the left half, beside the map.** It is the manager's own
  terminal, borrowed from the canvas while the dashboard is open: what you type
  goes straight into its Claude Code session, and its permission questions
  (`termivin approve`, `spawn-extra`, `remove`) appear right there.
  - **Drag the bar between the chat and the map** to give either one more
    width; double-click it for half and half, or focus it and use ← →. Each
    workspace remembers its own split, and neither half can be dragged away.
  - ◂ folds the chat into a strip so the map gets the room; ⤢ shows the same
    terminal as a normal pane in the canvas; 📱 is the Remote Control switch
    (see [Approving from your phone](#approving-from-your-phone)).
- **The canvas**: the terminal tagged *manager*.
- **The Claude app**: the session named in the panel's header — the manager
  starts with Remote Control.

A workspace without a manager shows how to get one in that panel: create a new
terminal with the role, or give it to an existing Claude Code terminal.

## Reading the dashboard

**The map: does it run?** A chip says first of all whether its terminal runs.

| Chip | Word on it | Means |
|---|---|---|
| Lit, blue border and glow | `WORKING` | running, producing output |
| Lit, the map's own colour | `IDLE` | running, waiting for input |
| Lit, amber, pulsing | `APPROVAL` | running, stopped on a permission question |
| Ghost: dashed outline, no pins, empty LED | `OFF` | not running |
| Ghost | `ASLEEP` | not running: minimized, starts again when you open it |
| Ghost, red LED ring | `EXITED` | not running: its process ended |

The role (*manager*, *worker*) stays on the left of that word. Chips sit on a
ring when the map has room for one, and in rows when it does not — a narrow
map, or many terminals. No chip ever covers another; rows that need more
height make the map scroll. The home overview draws workspaces the same way: a
workspace where nothing runs is a ghost.

**Agent messages** is the first card of the side column: who wrote to whom,
when, and the first line of what was said, newest on top. The coloured edge
tells the kind apart — the manager handing out work (accent), a worker
reporting to the manager (green), agents asking each other (neutral). Hover a
message to light its two chips and the trace between them on the map; click it
to replay the signal. A new message slides in once; the list is otherwise
left alone, so it stays where you scrolled it.

Then come **Terminals** (counts, filter, per-terminal CPU and memory, the ✓ ✗
buttons of a waiting approval), **Tokens today**, and the folded **Agent bus**
(see [the bus is for Codex](#claude-code-agents-talk-through-claude-code-the-bus-is-for-codex)).

## Roles

Set when creating a terminal (**New terminal → TermiAgent role**), from a
terminal's **⋯** menu, or from the dashboard's chat panel. Only Claude Code
terminals can have one.

**A workspace has exactly one manager.** The dialog does not offer the role
while one exists; giving it to another terminal (⋯ menu, after a confirmation)
takes it from the first; when two computers each made one, the folder's wins.

**The manager's authority comes from the role, not from who opened what.** It
covers every worker of the workspace. A manager appointed later — the old one
was closed, or the role was moved — manages the workers that were already
there, the ones its predecessor opened included, and the former manager has no
say any more. Workers learn who the manager is from `termivin context`.

A manager starts as soon as it has the role, and again every time Termivin
opens.

At every start, a terminal with a role gets these flags appended to its command
(`src/shared/agent-launch.js`):

```
claude … --allowedTools 'Read(//<kb>/**)' 'Edit(//<kb>/**)'   # the knowledge base
         --append-system-prompt-file <role.md> --settings <claude-settings.json>
         --name '[Workspace] Terminal'            # the address other sessions use
         --remote-control '[Workspace] Terminal'  # the manager always; workers unless "manager only"
```

The knowledge base is granted as a pair of permission rules for the file tools,
not with `--add-dir`. Claude Code asks "is this a directory you trust?" for an
added folder at every start, because it would load that folder's skills,
commands and git settings; a rule loads nothing from the folder, so there is no
question. (A path that cannot be written as a rule — a network share, or one
with `( ) [ ] { } * ? ,` in it — still goes through `--add-dir`.)

- **Manager**: starts with the app (every workspace's, not just the open one),
  never sleeps, has Remote Control on. It is the exception to "nothing starts
  by itself".
- **Worker**: owns one repository or folder. It starts when the owner presses
  Start or when the manager runs `termivin wake` / `termivin spawn`; it sleeps
  like any terminal. It has Remote Control on too, unless the workspace is set
  to "manager only" (see [Approving from your phone](#approving-from-your-phone)).

Both run in auto mode by default.

### Session names

One name does three jobs: it is the line you read in the Claude app's session
list, the address other Claude Code sessions message (`SendMessage`), and an
argument on a shell command line.

| Agent | Session name |
| --- | --- |
| Worker "Api" of the workspace "Ocean Park" | `[Ocean Park] Api` |
| Its manager "Boss" | `[Ocean Park] Boss (manager)` |

- The workspace comes first, so a workspace's agents sit together in a list
  and you can tell at a glance whose question you are answering.
- Each part keeps letters (any script), digits, space, dot, underscore and
  hyphen, at most 28 characters; everything else becomes a space. Nothing is
  left that means something inside quotes in PowerShell, cmd or a POSIX shell.
- A rename reaches a running session only at its next start; `termivin
  workers` always prints the name a session currently answers to.
- In `termivin` commands a worker goes by its short name (`termivin wake Api`);
  the session name works too, quoted or not, and so does the
  `Ocean-Park-Api` form that 0.7.0 used.

## The `termivin` commands agents run

Served over the agent bus (`src/termiagent.js`), authenticated by the
terminal's own token like `termivin send`.

| Command | Who | What |
| --- | --- | --- |
| `context` | any | Role, session name, manager, knowledge base folder, workers, and who answers a permission question (Remote Control). The first thing an agent runs. |
| `workers` | any | Workers: session name, short name, folder, state, and for one that waits, who sees its question |
| `spawn --cwd <folder> [--name N]` | manager | Open a worker for a folder |
| `spawn-extra --cwd <folder>` | manager | The same past the limit — **the owner is asked** |
| `wake <worker>` | manager | Start a worker that is not running |
| `stop <worker>` | manager | Stop a worker; its conversation is kept |
| `restart <worker>` | manager | Restart a worker in place, keeping its conversation |
| `remove <worker>` | manager | Take a worker out of the workspace (its folder is untouched) — **the owner is asked** |
| `approvals` | manager | Questions waiting on workers' screens |
| `approve <worker> <option> --prompt "<question>"` | manager | Answer one — **the owner is asked** |
| `allow <worker> "<action>"` | manager | Type the owner's approval of an action into a worker — **the owner is asked** |
| `hook` | any TermiAgent | Not typed by anyone: Claude Code runs it after a `SendMessage` call (see below) |

Inside a Termivin terminal, `termivin` is always the running app's own CLI
(a folder in front of `PATH`), so a source checkout and an older global
install do not get mixed up. Not on a packaged build, and a macOS login shell
may reorder `PATH`.

### Claude Code agents talk through Claude Code; the bus is for Codex

Manager ↔ worker and worker ↔ worker messages are Claude Code's own
cross-session messages (`SendMessage` to a session name; `termivin workers`
prints the names).

The agent bus has one job left: messages to and from agents that are **not**
Claude Code — Codex, a custom agent CLI — and so Claude Code ↔ Codex.

| From → to | Channel |
| --- | --- |
| Claude Code → Claude Code | `SendMessage`. The bus refuses it (`409`, with a pointer to `SendMessage`), with or without a TermiAgent role, topics included |
| Claude Code → Codex, Codex → Claude Code | The agent bus |
| Codex → Codex | The agent bus |
| Any agent → the owner's phone, and back | The agent bus (`termivin send owner`), unchanged |

What follows from that:

- A broadcast (`@all`, a topic) from a Claude Code terminal reaches the other
  kinds of terminal and skips the Claude Code ones. From Codex it reaches
  everyone.
- A TermiAgent's rules still allow `termivin who / send / recv / register`,
  and its role instructions say when: only to reach a terminal that cannot
  receive `SendMessage`. Nothing pushes bus mail into a session, so the agent
  is told to run `termivin recv` before it reports.
- A Claude Code pane shows the 🔗 connect button, and the dashboard offers
  *Connect to bus*, *Auto-listen* and the *Off bus* filter, only when its
  workspace has a non-Claude agent. Without one, a Claude Code terminal with
  no role is labelled *no role* instead of "off the bus": a role is what gives
  it a name the others can write to.
- For the same reason the dashboard's **Agent bus** card (mail waiting for an
  agent, topics) is folded to one line in a workspace of Claude Code agents.
  It opens by itself where another kind of agent makes the bus matter; a click
  on its title folds or opens it, and the workspace remembers your choice.
  Folded, it still shows how much mail is waiting.

Claude Code delivers these messages without the app seeing them, so the
permission file also carries a `PostToolUse` hook on `SendMessage` that runs
`termivin hook`. It reads the call from stdin and tells the app the sender,
the recipient and the first line. That is what draws the line between two
agents on the dashboard map and fills *Agent messages*. The hook prints
nothing and always succeeds; without it everything still works, only the map
stays quiet.

### One worker per folder

`spawn` resolves the folder to its git root (or itself outside git) and
compares real paths, case-blind on Windows and macOS. If the workspace already
has a worker there, that worker is returned — and started if it was not
running — instead of a second one. The workspace's terminals with the role
`worker` are the registry; there is no separate list to drift.

### Three new workers per conversation

A manager may open three new workers on its own in one conversation. Workers
that already exist do not count. The fourth `spawn` is refused and tells the
manager to explain itself to the owner and run `spawn-extra`.

"One conversation" is the manager's Claude Code session id: resuming keeps the
count, a fresh start or `/clear` begins a new one. The count is kept in
`<userData>/termiagent/spawn-counts.json`.

## Approving from your phone

Every agent of a workspace starts with Remote Control, so every one of them is
a session in the Claude app (and on claude.ai/code), named
`[Workspace] Terminal`. When an agent stops at a permission question, Claude
Code shows that question in its session on your phone and you answer it there
— one tap, in the session that asks, without the manager in between.

Set it up once:

1. In Claude Code, run `/config` and turn on **Push when actions required**.
   Your phone is then notified whenever a session waits for an answer.
2. Open the Claude app. The manager is `[Workspace] <name> (manager)`, the
   workers are `[Workspace] <name>`. A worker appears when it starts and goes
   offline when it sleeps or stops.

The switch is on the workspace dashboard, in the bar of the manager's chat
panel: **📱 every agent** / **📱 manager only**.

| Setting | Who is in the Claude app | A worker's permission question |
| --- | --- | --- |
| Every agent (default) | Manager and workers | You answer it in the worker's own session |
| Manager only | The manager | The manager carries it: it asks you in its own conversation |

- The flag is added when an agent starts, so a running agent keeps what it was
  started with until its next start (⋯ menu → Restart).
- Remote Control needs a claude.ai login with a subscription. Claude Code
  ignores a project setting that tries to turn Remote Control on, which is why
  it is a launch flag here.
- With "every agent", the session list in the Claude app is as long as the
  number of agents running. "Manager only" keeps it to one line per workspace.

Two questions never reach the phone this way, and go through the manager
whatever the setting:

- **"Do you trust this folder?"** — Claude Code asks it before the session,
  and so Remote Control, exists. It shows up for a worker opened in a folder
  Claude Code has not seen yet.
- **An action auto mode blocked.** There is no question on screen to answer;
  see `termivin allow` below.

And one safety net: a worker's question that is still open after three minutes
is reported to the manager after all (the phone may be off, or Remote Control
may not have connected), so that it can tell you which session is waiting.

## Who approves what

Claude Code does not let one session answer another's permission prompt, and
it treats "the owner said yes" in a message as untrusted. That is kept: every
approval is the owner's own tap. With Remote Control on a worker the tap
happens in that worker's session (above). This is the path through the
manager, for everything else:

1. A worker stops at a question on its screen. The app sees it (the same
   detection the phone uses) and types one line into the manager:
   `Notice from the Termivin app: worker X is waiting for an approval…`
2. The manager runs `termivin approvals`, tells the owner what the worker
   wants, and runs `termivin approve X <option> --prompt "<the question>"`.
3. That command matches an `ask` rule, so Claude Code stops and asks the owner
   — in the manager's session, which is the one on their phone. The command
   line shows the question, and the app refuses it unless that question really
   is on the worker's screen.
4. The owner taps yes; the app presses the key in the worker.

For an action auto mode blocked (no prompt on screen), the worker reports the
exact action, and `termivin allow X "<action>"` — again behind an `ask` rule —
types `Owner approval via Termivin: …` into the worker. The worker's role file
tells it that this line, or an answered prompt, is the only approval there is.

The limit on spawns works the same way: `spawn-extra` is behind an `ask` rule.
So is `remove` — the manager runs its workers, but who is on the team stays
the owner's call.

**This is a guard against an agent running away, not a security boundary.**
The agents and the CLI run as the same OS user; an agent determined to bypass
it could. The rules live in a settings file the owner can read and edit.

Nothing is typed into a terminal whose agent has exited (it would run as a
shell command): the app checks for a live Claude Code process first, and the
notice line contains nothing a shell would act on in any case — no quotes,
`$`, backticks, pipes, redirects or separators.

## The workspace in a folder

**⛓ on a workspace → Keep this workspace in a folder…**, or **📂 Open a
workspace from a folder**. Modelled on how Bruno keeps a collection in a
repository: one item per file, relative paths, nothing machine-specific, a
watcher for outside changes, and the app never runs git.

```
<root>/.termivin/
  workspace.yml            version, id, name
  agents/<id>.yml          id, name, role, type, folder (relative to <root>), remote, mode
  kb/                      INDEX.md, board.md, decisions.md, handoff.md, agents/<worker>.md
  roles/manager.md         the instructions agents start with — edit them
  roles/worker.md
  claude-settings.json     the permission rules agents start with
  .gitattributes           LF everywhere
```

What stays on each computer: where the folder is, window layout, running
state, session ids, spawn counts.

Sync is a three-way merge (`src/shared/ws-reconcile.js`) between the app's
agents, the files, and what both agreed on last time:

- changed here → written to the file; changed in the folder → applied here;
  changed on both sides → the folder wins;
- an agent added in the folder appears as a terminal that is **not started**
  (a manager is);
- an agent removed in the folder: the app **asks** before closing its terminal;
  "Keep it" puts the file back;
- an agent closed here loses its file;
- a file git left in conflict, or a `workspace.yml` from a newer layout, is not
  touched until it reads again;
- two managers after a merge: the folder's stays, the other becomes a worker.

Folders are relative, so both computers need the same layout around the
workspace folder (repositories side by side). A folder on another Windows drive
is written as an absolute path. An agent whose folder is missing shows
"Folder not found" instead of starting somewhere else.

Claude Code conversations stay on each computer. On the other one, agents start
fresh and pick up from the knowledge base — which is why the manager writes
`kb/handoff.md` before the owner switches.

Before a workspace is linked, its role files and rules come from
`<userData>/termiagent/` and its knowledge base lives in
`<userData>/termiagent/kb/<workspace id>/`; linking moves the knowledge base
into the folder. Agents already running keep the old paths until restarted.

## Files

| File | What |
| --- | --- |
| `src/shared/agent-launch.js` | Session names, shell quoting, the role's launch flags |
| `src/termiagent-templates.js` | Role prompts, permission rules, knowledge base skeleton |
| `src/termiagent.js` | The manager's commands (main process) |
| `src/workspace-files.js` | Reading, writing and watching `.termivin/` |
| `src/shared/ws-reconcile.js` | The three-way merge |
| `src/renderer/ws-sync.js` | Applying the merge to the app's workspaces |
| `src/renderer/sleep.js` | Managers never sleep and start with the app |

Tests: `npm run test:termiagent` (headless), and against a dev instance
`npm run start:dev` + `npm run test:termiagent-e2e` and
`npm run test:manager-chat`.

## Not done

- A manager whose Claude Code process exits is not restarted by the app.
- Codex workers.
- A hard gate in the app for approvals — today the gate is Claude Code's `ask`
  rule.
- A chat with bubbles: the panel is the manager's real terminal.
- One list of everything that waits for an approval: the Claude app shows each
  agent as its own session. Claude Code's `PermissionRequest` hook fires in
  interactive sessions (checked on 2.1.347) and could feed such a list in
  Termivin's own phone app.
- Agents started by one Claude Code session (subagents, agent teams) instead
  of terminals: their questions do surface in the lead session, but they have
  no folder of their own, are not terminals, and do not survive a restart.

A workspace linked to a folder keeps its own copies of the role instructions
and the rules (`.termivin/roles/`, `.termivin/claude-settings.json`) and
Termivin never overwrites them. After an update that changes the defaults,
delete those files to fall back to the app's, or edit them.
