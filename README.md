<p align="center">
  <img src="assets/termivin-logo.png" width="128" alt="Termivin logo" />
</p>

<h1 align="center">Termivin</h1>

<p align="center">
  Workspace manager for terminals, optimized for AI CLI clients such as <b>Claude Code</b> and <b>Codex</b>.<br/>
  Windows / macOS / Linux · Electron + node-pty + xterm.js (the same terminal stack VS Code uses)
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/termivin"><img src="https://img.shields.io/npm/v/termivin?color=cb3837&logo=npm" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/termivin"><img src="https://img.shields.io/npm/dt/termivin?color=cb3837" alt="npm downloads" /></a>
  <a href="LICENSE.md"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue" alt="License: PolyForm Noncommercial 1.0.0" /></a>
  <img src="https://img.shields.io/badge/platform-win%20%7C%20mac%20%7C%20linux-lightgrey" alt="Platforms" />
  <img src="https://img.shields.io/badge/electron-43-9feaf9" alt="Electron 43" />
</p>

## Install

```bash
npm install -g termivin
termivin
```

Requires Node.js ≥ 18. Running `termivin` again focuses the existing window (single-instance). Package page: [npmjs.com/package/termivin](https://www.npmjs.com/package/termivin).

## Command line

The global `termivin` command is a small CLI (works the same on Windows, macOS and Linux):

```bash
termivin              # launch the app (or focus the existing window)
termivin update       # update to the latest published version via npm
termivin --help       # -h   show usage and exit
termivin --version    # -v   print the installed version and exit
termivin --update     # -u   same as "termivin update"
termivin --debug      # launch with the DevTools remote debugging port (9222) open
```

`termivin update` installs only a **newer** version, and never while Termivin is open (its files are in use — on Windows npm would fail half-way): it waits until you close the window, installs, and reopens Termivin. Typed into one of Termivin's own terminals, it hands the job to a background helper that does the same once Termivin has quit (log: `termivin-update.log` in your temp folder).

Run from **inside a Termivin terminal**, the same command is the agent-bus client — this is how AI agents in your workspaces talk to each other:

```bash
termivin register --role "backend, owns src/api"   # join the workspace bus
termivin who                                       # list the agents here, with live status
termivin send TermiFast "schema for users?" --ask  # message one agent ("@all" broadcasts)
termivin recv --wait 60                            # read mail (blocks up to 60 s)
termivin topics                                    # list cross-workspace topics
termivin topic deploys --rep TermiFast             # create a topic in this workspace
termivin send "#deploys" "shipping v2"             # message a topic
termivin send owner "tests are green"                 # tell the human (their phone chat)
termivin send owner --image shot.png "new login page" # show them a screenshot
```

In a workspace run by a **manager** agent (see *TermiAgents* below), the manager also has:

```bash
termivin context                                   # my role, session name, knowledge base, workers
termivin workers                                   # the workspace's workers, with folder and state
termivin spawn --cwd ../api                        # open a worker for a folder (one per folder)
termivin wake Api                                  # start a worker that is not running
termivin stop Api                                  # stop one (its conversation is kept); restart Api restarts it
termivin remove Api                                # take one out of the workspace — Claude Code asks you first
termivin approvals                                 # questions waiting on workers' screens
termivin approve Api 1 --prompt "Do you want to…"  # answer one — Claude Code asks you first
```

Any unrecognized options are forwarded straight to Electron; an unknown command is an error.

## Features

- **Workspaces** — group terminals into named workspaces (new workspaces get a themed name suggestion — Riverside, Times City, Ocean Park…; new terminals get Termi-style names — TermiFast, TermiUni…). Rename anything by double-clicking its name. Drag a terminal tab onto another workspace in the sidebar to move it; drag onto another tab to reorder. Workspaces themselves reorder the same way — drag an item up or down the sidebar (an accent line shows where it will land). You can also drag a terminal **by its title bar** straight onto a sidebar workspace: the target highlights, and a confirm dialog moves the terminal there.
- **Floating canvas** — each workspace is a free-form canvas: terminals are floating windows you can drag by their title bar, freely resize from any edge or corner (like real OS windows), and stack (click brings to front). The ⛶ button (or double-clicking the title bar) maximizes one terminal fullscreen; ⛶ again returns to the canvas.
- **Attach external windows (Windows)** — two ways:
  - *⧉ Attach window* button: lists running console windows (Windows Terminal, cmd, PowerShell, …; tick "Show all windows" for everything) and embeds the one you pick as a floating pane (Win32 `SetParent`).
  - **Drop-to-attach**: simply drag any window (by its title bar) and release it over the Termivin canvas — a confirmation toast pops up at the drop point ("Attach here"). Implemented with a global `SetWinEventHook(EVENT_SYSTEM_MOVESIZEEND)` hook in the helper process.

  Detaching returns the window safely to the desktop (its original window style is persisted in the app state, so restore works even if the helper process was restarted). Closing the app auto-detaches everything. Output capture/approval detection isn't available for attached windows, and they always render above the app's own panes.
- **Adopt a terminal session (macOS)** — macOS has no equivalent of `SetParent`, so the same button becomes *⧉ Adopt terminal*: it lists the shell and agent sessions running in Terminal.app / iTerm2 with their real working directories, and opens the one you pick as a managed Termivin terminal at that folder. The original window keeps running — nothing is embedded or taken over.
- **Convert external → managed terminal** — when an attached window is gone (app restart, window closed), its entry offers *⇄ Convert to terminal*: confirm whether it was a Claude Code session (runs `claude --continue`) or a plain terminal (opens a shell), at the terminal's remembered working directory. The real cwd of the external shell is captured at attach time (read from the process PEB); the convert dialog also suggests your recent Claude Code project folders (from `~/.claude/projects`). Note: a Windows Terminal window hosting multiple tabs makes the cwd guess ambiguous — double-check the suggested path.
- **Minimize to dock** — the − button on a pane's title bar collapses rarely-watched terminals (dev servers, watchers…) into a compact chip stack on the right edge of the canvas, freeing space for the terminals you actually work in. Docked terminals keep running while they work; their chip shows live status and pulses when a permission prompt is waiting. Click the chip (or the dimmed tab) to restore. When the dock gets crowded, fold chips into named, collapsible **groups**: drag a chip onto a group (or onto another chip to create one instantly), or use the chip's right-click menu. The group header shows the most urgent member status; its right-click menu offers rename / restore all / ungroup, and dragging a grouped chip shows a "⏏ Remove from group" strip.
- **Sleeping terminals** — an idle Claude Code session still holds a few hundred MB, so terminals you are not using stop costing memory. After a restart **nothing starts by itself**: each terminal shows a **↻ Resume** button (the header's **↻ Restore all** does every terminal on the canvas at once); a message from the phone also starts the terminal it is sent to. Turn on ⚙ Settings → **Terminals** → *Start terminals when a workspace opens* to have the on-screen ones start with their workspace and minimized ones (💤 on their dock chip) the moment you open them — restore the chip, open it from a dashboard or the home map, peek at it. A minimized terminal that is still working keeps running until it has finished — the agent is idle at its prompt, no command (dev server, build, ssh…) is running in the shell — and then falls asleep after 30 minutes without activity (⚙ Settings → **Terminals**; 0 turns it off). Asleep means exactly what a restart of the app leaves behind: the last screen is kept, and *Resume* (or opening it, with auto-start on) restarts it with its restore command. Claude Code terminals resume **their own** conversation: Termivin reads the session id from Claude Code's process registry (`~/.claude/sessions`) and restores with `--resume <id>` — `--continue` alone would pick the newest session in the folder, another terminal's when several share it. Exempt a terminal with ⋯ → *Keep awake* (or the dock chip's right-click menu, which also has *Sleep now*); agents with Auto-listen on never sleep.
- **Clone a terminal** — the ❐ button on a pane's title bar opens the new-terminal dialog prefilled with the source's working directory, startup/restore commands and settings — tweak anything (or nothing) and confirm. Handy for running a second Claude Code session on the same project; the suggested name is a fresh Termi-name.
- **Auto-arrange** — the ▦ Arrange button tiles all open terminals of the workspace into a neat grid filling the canvas (dock strip stays clear). Appears whenever more than one terminal is open.
- **Pane ⋯ menu** — *Rename*, *Refresh view* (re-measures and repaints a terminal that has gone sluggish or is drawing garbage), *Clear scrollback* (drops the 8000-line history a long session accumulates, keeping the process alive), *Restart (keep session)* (stops the process and starts it again with its restore command — e.g. `claude --continue`, or `--resume <id>` once the terminal's own Claude session is known — so an updated CLI takes over the same conversation), *Keep awake* (never sleeps when minimized), *Open folder* and *Open in VS Code* — both on the terminal's working directory. "Open in VS Code" uses the `code` command when it is on your PATH (in VS Code: *Shell Command: Install 'code' command in PATH*); on macOS, where a GUI app inherits none of the directories that command installs into, Termivin falls back to asking macOS to open the folder in VS Code directly, so it works with no setup at all.
- **Copy & paste** — with text selected, `Ctrl+C` copies it; with nothing selected it still sends `Ctrl+C` to the process, so interrupting works as usual. `Ctrl+Shift+C` always copies, `Ctrl+V` / `Ctrl+Shift+V` paste, and right-click copies a selection or pastes when there is none. On macOS the same rules sit on `⌘`: `⌘C` copies the selection while `Ctrl+C` keeps interrupting, and `⌘V` pastes. (Termivin ships its own menu bar for this — macOS gives menu accelerators to the app before the terminal sees them, so the stock Edit menu would copy an empty selection. That menu also omits Close Window, since one stray `⌘W` would take every terminal down with it.)
- **Renaming** — workspaces: hover → ✎ pencil, or double-click the name; terminals: the pane's ⋯ → *Rename*, or double-click the tab name or the pane title-bar name.
- **Session restore** — every terminal remembers its type, working directory, startup command and *restore command* (e.g. `claude --continue` for Claude Code, `codex resume --last` for Codex). Reopen the app and every terminal waits with a **↻ Resume** button (or press **↻ Restore all** in the header); with *Start terminals when a workspace opens* on (⚙ Settings → Terminals), the active workspace's on-screen terminals relaunch automatically, minimized ones when opened (see *Sleeping terminals*), and other workspaces on first visit (terminals you stopped yourself stay stopped). The last ~40 lines of output are snapshotted and replayed so you can see what each session was doing.
- **Agent bus** — AI agents running in your workspaces can discover each other and talk, with zero configuration: a loopback HTTP server starts with the app and its credentials are injected into every terminal Termivin spawns, so `termivin register / who / send / recv` just work inside them. The 🔗 button on an agent's pane types a ready-made connect prompt — typed, not sent, so you can read it over (or edit it) and press Enter yourself. Turn on **🎧 Auto-listen** (per-terminal, pane's ⋯ menu) and Termivin will type `termivin recv --wait 60` **and press Enter** whenever mail arrives at that agent — provided the pane is running, idle, quiet, has no approval prompt waiting, and hasn't been nudged in the last 30 seconds — so an agent that forgot to poll picks its mail up automatically. Registrations, topics and message history persist — the network comes back intact after a restart. Local-only and authenticated (bound to `127.0.0.1`, per-launch bearer token, browser `Origin` requests refused, rate-limited). Design notes in [`docs/AGENT-BUS.md`](docs/AGENT-BUS.md).
- **Home overview** — the ⌂ item above the workspace list shows the whole app at a glance: per-workspace live counts, CPU/RAM of every terminal's process tree, today's Claude/Codex token usage (read from the CLIs' own transcripts), and a cross-workspace communication map. Click any terminal to **peek** — its live pane opens in an overlay you can type into, without switching workspaces or disturbing any layout.
- **Workspace dashboard = communication map + agent manager** — toggle to *Dashboard* to see how the workspace's agents talk. **A chip on the map says at a glance whether its terminal runs**: a lit, filled chip when it does (blue while it works, amber and pulsing when it waits for your approval), a dashed ghost outline when it does not, and the state in a word on the chip — *working, idle, approval, off, asleep, exited*. Chips sit on a ring when there is room and in rows when there is not (a narrow map, many terminals), so none ever covers another; topics are bus bars, messages are glowing traces with live signal pulses. The side column starts with **Agent messages**: who wrote to whom and the first line of what was said, newest on top — hover a message to light its two chips on the map, click to replay it. Below it the **Terminals** card doubles as a manager for busy workspaces — a search box (matches name + role), status chips (Working / Idle / Approval / Exited / Saved) and a per-row `⋯` menu with *Open in canvas, Rename, Push, Connect, Restart, Stop, Open folder, Remove*; a bulk-action strip offers ⚡ Restore all saved and 📬 Push all with unread mail (each behind a confirm dialog) — then token usage for the workspace's folders. The **Agent bus** card (mail waiting for an agent, with a 📬 *Push* button that types `termivin recv --wait 60` into its pane, and topics: create / delete / pick the representative) is folded to one line where only Claude Code agents work, since they message each other directly; it opens by itself in a workspace with Codex or another kind of agent, and brings the *Off bus* filter and *Connect* / *Auto-listen* actions with it.
- **Topics (cross-workspace)** — a topic lives in one workspace and has a *representative* agent. Inside the workspace, `termivin send "#topic" "..."` broadcasts to every agent; from any other workspace it reaches only the representative — one terminal speaks for the workspace to the outside. `termivin topics` lists them; `termivin topic <name> [--rep <agent>]` creates one.
- **Approval detection** — Termivin watches each terminal's output for permission prompts (Claude Code numbered menus, y/n prompts, "Do you want to…" confirmations). Terminals that are waiting flash orange in the sidebar, tab bar and dashboard, a desktop notification fires, and you can **Approve / Deny from the dashboard's side panel** without opening the terminal.
- **Any terminal type** — Claude Code, Codex, PowerShell/CMD (Windows), zsh/bash (macOS/Linux), or a custom command. On macOS these start as **login shells**, the way Terminal.app and iTerm2 do, so the `PATH` Homebrew/nvm/asdf set up in `~/.zprofile` is there even when Termivin was launched from the Dock.
- **Claude Code permission mode** — the new-terminal dialog has a *Permission mode* dropdown for Claude Code terminals: **Auto** (Claude vets each tool call itself — good for long unattended runs), **Accept file edits**, **Plan only**, or the default ask-every-time. `Shift+Tab` still cycles modes inside a running session; picking the mode here instead writes `--permission-mode` into the terminal's startup *and* restore command, so a restored terminal comes back in the mode you chose rather than reverting to the default. Claude Code itself asks to confirm the first time auto mode is switched on — answer *"Yes, and make it my default mode"* and it stops asking.
- **TermiAgents: one agent to talk to per workspace** — give one Claude Code terminal the role **manager** and the others **worker** (new-terminal dialog, or a pane's ⋯ menu). You talk to the manager only — in the **chat half of the workspace dashboard** (its live terminal, docked beside the map, with a bar to drag between the two), or from the Claude app, since it starts with Claude Code's Remote Control — and it hands tasks to the workers with Claude Code's own cross-session messages, follows up, and keeps a markdown knowledge base every agent can read. Every agent is also a session in the Claude app, named `[Workspace] Terminal`, so you **answer any agent's permission question from your phone**, in the session that asks (or keep Remote Control to the manager only — the switch is on the dashboard). A workspace has exactly one manager, and it manages every worker there — whoever opened them: it can start, stop and restart them, and remove one after asking you. Claude Code agents talk to each other through Claude Code only (a small hook tells the dashboard who wrote to whom); the agent bus now carries messages to and from Codex and other non-Claude agents, and nothing between two Claude Code terminals. The manager starts with the app and never sleeps; workers start when you or the manager start them. The manager can open a worker for a folder itself (`termivin spawn`): one worker per repository, and after three new ones in a conversation Claude Code asks you. A worker's permission prompt is reported to the manager, and answering it (`termivin approve`) goes through a rule that always asks **you** — an agent never approves for another. **⛓ Keep a workspace in a folder** writes it as plain files under `.termivin/` (one file per agent, relative paths, the knowledge base, the role instructions) so it travels through git: pull on another computer, 📂 open the folder, and the same agents are there. Termivin never runs git itself. Details and limits: [`docs/TERMIAGENT.md`](docs/TERMIAGENT.md).
- **Phone app + self-hosted relay (remote)** — manage your terminals from Android/iOS without exposing your PC: Termivin connects *out* to a small relay you run with Docker (`server/`), and the Flutter app (`mobile/`) connects to the same relay. The phone gets an **Inbox** of everything waiting for you (permission prompts with the exact options read from the screen — answered only if that same prompt is still up —, unanswered agent questions, crashed terminals), a **chat** where each workspace is a group and each terminal a character you can message (typed into the agent's prompt when it is idle; Claude Code's replies and tool steps come back as bubbles; agents can report to you with `termivin send owner "…"`), live **terminal** views with quick-reply keys, and lifecycle control (resume, restart keeping the session, stop, new terminal, permission mode). Pair a phone from ⚙ Settings → **Remote** with a QR code; scopes, revocation and an audit log are built in. Setup: [`docs/REMOTE.md`](docs/REMOTE.md). **Before exposing it:** the relay serves plain HTTP unless you enable its HTTPS profile, and a paired phone gets full control (it can type into your terminals) — read the warnings in the setup guide.
- **Themes** — ⚙ in the sidebar footer, sixteen options: dark ones — Termivin (default), Matrix, Amber CRT, Ice Terminal, Synthwave, Bubblegum, Sakura, Nord, Dracula, Gruvbox, Tokyo Night, Sunset, Rose Pine — and two light ones — Cotton Candy (powder pink pastel) and Latte (warm cream, muted mauve). A theme restyles everything: panels, communication maps, and the terminals themselves (live xterm instances repaint on switch). Choice sticks across restarts.

## Terminal status legend

| Status | Meaning |
| --- | --- |
| `working` (blue, pulsing) | Output produced within the last 3 seconds |
| `idle` (green) | Running, quiet |
| `needs approval` (orange, pulsing) | A permission/confirmation prompt is waiting for input |
| `exited` (red) | Process ended |
| `saved` (gray) | Not running — stored from a previous session, ready to restore |
| `attached` (purple) | An embedded external OS window |

## Run from source

```bash
git clone https://github.com/phamr39/termivin.git
cd termivin
npm install
npm start
```

To get the global `termivin` command from a source checkout, run `npm link` once.

`node-pty` ships prebuilt binaries (Windows x64/arm64, macOS x64/arm64); on Linux it compiles during `npm install` (needs `make`/`g++`/`python3`).

Starting the app from a VS Code integrated terminal needs `env -u ELECTRON_RUN_AS_NODE npm start`: VS Code exports that variable to its child processes, and it makes Electron run `src/main.js` as plain Node, where every Electron API is undefined.

## State

Workspace/terminal layout and output snapshots are stored in the Electron user-data directory (`%APPDATA%/Termivin/termivin-state.json` on Windows, `~/Library/Application Support/Termivin/` on macOS, `~/.config/Termivin/` on Linux). Delete the file to reset.

## Packaging (optional)

To build distributable installers with [electron-builder](https://www.electron.build/) (already a dev dependency):

```bash
npx electron-builder --win   # or --mac / --linux
```

## Notes on approval detection

Detection is heuristic (regex over the terminal tail after ~0.7 s of quiet):

- Numbered menus (`❯ 1. Yes … 2. …`) → Approve sends **Enter**, Deny sends **Esc**
- `(y/n)` / `[Y/n]` prompts → sends `y` / `n`
- Generic "Do you want to…" / "Press enter to continue" → **Enter** / **Esc**

Patterns live in `src/renderer/presets.js` (`detectApproval`) — extend them there if your CLI uses a different prompt style.

## Contributing

Bug reports, feature ideas, and PRs are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for the dev setup, project layout, and how to run the E2E suites. Please also read the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues go to [SECURITY.md](SECURITY.md) — not the public tracker.

## License

Termivin is source-available under the **[PolyForm Noncommercial License 1.0.0](LICENSE.md)**:

- ✅ Free to use, modify, and share for **any noncommercial purpose** — personal use, research, education, charities, public institutions.
- ❌ **Commercial use is not permitted** (using Termivin in/for a for-profit business, or selling products built on it). Contact the author for a commercial license.

Copyright © 2026 phamr39 ([pha.mr3998@gmail.com](mailto:pha.mr3998@gmail.com)).
