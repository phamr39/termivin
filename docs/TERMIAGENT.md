# TermiAgents — one agent to talk to per workspace

A workspace gets a **manager** agent and any number of **workers**. Each is an
ordinary Claude Code terminal in Termivin. The owner talks to the manager only
— from the desk, or from the Claude app through Remote Control — and the
manager hands work to the workers, follows up, and keeps the workspace's
knowledge base.

Almost all of it is Claude Code's own machinery. Termivin adds what only the
app can do: start a terminal in a role, open and start terminals for the
manager, and carry a worker's on-screen question to the manager.

## What is native and what Termivin adds

| Need | How |
| --- | --- |
| Manager gives a task to a worker, worker reports back | Claude Code cross-session messages (`SendMessage`, `notify_when_idle`), addressed by session name |
| The owner talks to the manager from a phone | Claude Code Remote Control (`--remote-control`), manager only |
| An agent knows its role | `--append-system-prompt-file <role file>` |
| What agents may do without asking | `--settings <file>`: `allow` rules for `SendMessage` and the routine `termivin` commands, `ask` rules for the three that carry the owner's decision |
| Agents share knowledge | A folder of markdown, added to every agent with `--add-dir` |
| Manager opens / starts a worker | `termivin spawn`, `termivin wake` → the app |
| A worker's permission prompt reaches the owner | `termivin approvals` / `approve` / `allow` → the app |
| The workspace on another computer | `.termivin/` in a repository, synced by git |

Codex terminals cannot take a role yet: the role rides on Claude Code flags.

## Roles

Set when creating a terminal (**New terminal → TermiAgent role**) or from a
terminal's **⋯** menu. Only Claude Code terminals can have one, and a workspace
has one manager.

At every start, a terminal with a role gets these flags appended to its command
(`src/shared/agent-launch.js`):

```
claude … --add-dir <kb> --append-system-prompt-file <role.md> --settings <claude-settings.json>
         --name <Workspace-Terminal>            # the address other sessions use
         --remote-control <Workspace-Terminal>  # manager only
```

- **Manager**: starts with the app (every workspace's, not just the open one),
  never sleeps, has Remote Control on. It is the exception to "nothing starts
  by itself".
- **Worker**: owns one repository or folder. It starts when the owner presses
  Start or when the manager runs `termivin wake` / `termivin spawn`; it sleeps
  like any terminal.

Both run in auto mode by default.

The session name is `<workspace>-<terminal>` with anything a shell could trip
on removed. A rename reaches a running session only at its next start;
`termivin workers` always prints the name a session currently answers to.

## The `termivin` commands agents run

Served over the agent bus (`src/termiagent.js`), authenticated by the
terminal's own token like `termivin send`.

| Command | Who | What |
| --- | --- | --- |
| `context` | any | Role, session name, manager, knowledge base folder, workers. The first thing an agent runs. |
| `workers` | any | Workers with folder and state |
| `spawn --cwd <folder> [--name N]` | manager | Open a worker for a folder |
| `spawn-extra --cwd <folder>` | manager | The same past the limit — **the owner is asked** |
| `wake <worker>` | manager | Start a worker that is not running |
| `approvals` | manager | Questions waiting on workers' screens |
| `approve <worker> <option> --prompt "<question>"` | manager | Answer one — **the owner is asked** |
| `allow <worker> "<action>"` | manager | Type the owner's approval of an action into a worker — **the owner is asked** |

Inside a Termivin terminal, `termivin` is always the running app's own CLI
(a folder in front of `PATH`), so a source checkout and an older global
install do not get mixed up. Not on a packaged build, and a macOS login shell
may reorder `PATH`.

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

## Who approves what

Claude Code does not let one session answer another's permission prompt, and
it treats "the owner said yes" in a message as untrusted. That is kept.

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

**This is a guard against an agent running away, not a security boundary.**
The agents and the CLI run as the same OS user; an agent determined to bypass
it could. The rules live in a settings file the owner can read and edit.

Nothing is typed into a terminal whose agent has exited (it would run as a
shell command): the app checks for a live Claude Code process first, and the
notice line contains no shell metacharacters in any case.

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
`npm run start:dev` + `npm run test:termiagent-e2e`.

## Not done

- A manager whose Claude Code process exits is not restarted by the app.
- Codex workers.
- Removing a worker from the manager's side (the owner closes terminals).
- A hard gate in the app for approvals — today the gate is Claude Code's `ask`
  rule.
