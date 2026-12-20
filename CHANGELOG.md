# Changelog

All notable changes to Termivin are documented here.
Format loosely follows [Keep a Changelog](https://keepachangelog.com/); versions follow [SemVer](https://semver.org/).

## [0.7.3] — 2026-12-20

### Changed
- **The dashboard map says at a glance which terminals run.** A chip used to show its state with one small dot, while its outline said whether it was "on the bus" — so a stopped worker looked exactly like a running one. Now a running terminal is a lit, filled chip (blue while it works, amber and pulsing when it waits for an approval) and one that does not run is a ghost: dashed outline, no pins, an empty ring for the LED. The state is also written on the chip — *working, idle, approval, off, asleep, exited* — so colour is never the only cue, and the legend explains the ghost. The home overview draws a workspace where nothing runs the same way.
- **Chips never overlap.** The map keeps its ring when every chip fits on it and switches to rows when not (a narrow map half, many terminals); rows that need more height make the map scroll instead of shrinking. Links between chips in rows travel through the gaps between them.
- **"Agent messages" is the first card of the side column, and worth reading.** Each message shows who wrote to whom, when, and the first line of what was said (it used to be a one-line "A → B" at the bottom of the column, the text only in a tooltip). The coloured edge tells work handed out by the manager from a worker's report and from agents asking each other. Hover a message to light its two chips on the map; click to replay it. A new message slides in once; the list is not rebuilt on every refresh, so it stays where you scrolled it.
- **The agent bus is folded away where it is not used.** *Awaiting reply* and *Topics* are now one **Agent bus** card, folded to a line in a workspace of Claude Code agents (they message each other directly) and open by itself where Codex or another kind of agent makes the bus matter. A click folds or opens it and the workspace remembers; folded, it still shows how much mail is waiting. The *Off bus* filter and the *Connect* / *Auto-listen* bulk actions follow the same rule.

### Fixed
- **Chips on the home map lost their body after you had opened a workspace dashboard.** Both maps used the same SVG filter ids; with the workspace's map hidden, the home map's chips pointed at a filter that was not rendered and were drawn as pins and text only. Each map now has its own.
- A link between two chips straight above each other was not drawn (a filtered SVG path without width).
- The manager's name in the dashboard chat bar was cut ("Bo…") before the status line next to it gave way.

## [0.7.2] — 2026-12-16

### Fixed
- **An agent no longer asks "is this a directory you trust?" at every start.** Since Claude Code 2.1.348, a folder passed with `--add-dir` is questioned each time a session starts, and the answer only lasts for that session — so a manager or worker stopped on *Adding a new directory: …\\termiagent\\kb\\…* after every restart. Agents now get the knowledge base as a pair of permission rules for the file tools (`--allowedTools 'Read(//<kb>/**)' 'Edit(//<kb>/**)'`) instead: the same access, and nothing is loaded from the folder, so Claude Code has nothing to ask. A folder that cannot be written as a rule (a network share, or a path with `( ) [ ] { } * ? ,`) still goes through `--add-dir`.
- The role instructions tell agents to use their file tools in the knowledge base (a shell command there may stop and ask).

## [0.7.1] — 2026-12-15

### Added

- **Approve everything from your phone: every agent has Remote Control.** Workers now start with Claude Code's Remote Control too, so each agent of a workspace is a session in the Claude app, and a permission question is answered in the session that asks — one tap, without the manager carrying it. Turn on `/config` → *Push when actions required* in Claude Code to be notified. The switch is in the bar of the dashboard's chat panel: **📱 every agent** (default) or **📱 manager only**, which is how 0.7.0 worked. A running agent keeps what it was started with until its next start.
- **Session names you can read in a list: `[Workspace] Terminal`.** `[Ocean Park] Api` for a worker, `[Ocean Park] Boss (manager)` for the manager — in the Claude app, in `termivin workers`, and as the address agents message. The `Ocean-Park-Api` form of 0.7.0 is still understood by the `termivin` commands, and those now show a worker's short name (`termivin wake Api`) next to its session name.
- When a worker is on the phone, the app no longer types a notice into the manager for its questions — you would be asked twice. Two things still go through the manager: the *"trust this folder?"* question (Claude Code asks it before Remote Control exists) and an action auto mode blocked. A question still open after three minutes is reported to the manager after all, in case the phone never showed it.

- **A chat with the manager on the workspace dashboard, beside the map.** The left half of the dashboard is the manager's own terminal, borrowed from the canvas while the dashboard is open: type there and it goes straight into its Claude Code session; its questions to you (`termivin approve`, `spawn-extra`, `remove`) appear there too. The header shows its state and the name the conversation has in the Claude app. **Drag the bar between the chat and the map to resize the two halves** (double-click: half and half; ← → when focused); each workspace remembers its split. ◂ folds the chat into a strip, ⤢ shows the same terminal as a normal pane in the canvas. A workspace without a manager gets a short explanation there, with *New manager terminal* and *Make "X" the manager*.
- **The manager runs its workers.** New commands for the manager: `termivin stop <worker>` (the conversation is kept), `termivin restart <worker>` (in place), and `termivin remove <worker>` — the last one behind a rule that makes Claude Code ask you first; the worker's folder is not touched.
- **The dashboard shows who talks to whom again.** A Claude Code `PostToolUse` hook in the agents' rules runs `termivin hook` after every cross-session message; the map draws the line between the two agents and the message is listed under *Agent messages* (first line only). The hook prints nothing and cannot fail a tool call.

### Changed

- The agents' role instructions describe both ways a question gets answered. A workspace linked to a folder keeps its own copies (`.termivin/roles/*.md`): delete them to get the new text.
- **Claude Code agents talk through Claude Code only; the agent bus is now for Codex.** Manager ↔ worker and worker ↔ worker messages are `SendMessage` to a session name, and workers may now ask each other directly. The bus keeps one job: messages to and from agents that are not Claude Code (Codex, a custom agent CLI), so Claude Code ↔ Codex. It refuses a message from one Claude Code terminal to another — with or without a TermiAgent role, topics included — and says to use `SendMessage`; a broadcast from Claude Code skips the other Claude Code terminals. A TermiAgent's rules still allow `termivin who / send / recv / register`, and its instructions say to use them only for a terminal that cannot receive `SendMessage`. A Claude Code pane shows the 🔗 connect button only when its workspace has a non-Claude agent, and the dashboard draws TermiAgents by role instead of "off the bus". `termivin send owner` and the phone app are unchanged.
- **Breaking for setups that ran several Claude Code terminals on the bus without roles:** they no longer reach each other there. Give them a TermiAgent role (⋯ menu) — that is what gives a Claude Code session a name the others can write to.
- **The manager's authority comes from the role.** It covers every worker of the workspace; a manager appointed later manages the workers that were already there — the ones its predecessor opened included — and starts its own count of new workers. One manager per workspace, as before.
- Creating a manager from the dashboard keeps you on the dashboard, where its chat appears.

### Fixed

- A terminal that was removed after exchanging messages no longer lingers on the workspace map as an "other workspace" chip.

A workspace linked to a folder keeps its own copies of the role instructions and rules and Termivin never overwrites them: delete `.termivin/roles/*.md` and `.termivin/claude-settings.json` to get the new defaults.

## [0.7.0] — 2026-12-15

A workspace can now be run by one agent: you talk to a manager, it runs the other terminals. And a workspace can live in a folder of a repository, so it follows you to another computer through git.

### Added

- **TermiAgents: a manager and its workers.** A Claude Code terminal can be given a role — in the new-terminal dialog, or ⋯ → *Make this the workspace manager / a worker*. A terminal with a role starts with a session name other sessions can address, its role instructions (`--append-system-prompt-file`), a set of permission rules (`--settings`) and the workspace's knowledge base (`--add-dir`). The manager hands out tasks with Claude Code's own cross-session messages and is told when a worker is done; nothing new is invented for that. One manager per workspace; tabs and panes show the role.
- **The manager is always there.** It starts with the app — every workspace's, not only the open one — never falls asleep, and starts with Claude Code's Remote Control, so the conversation with it continues in the Claude app. Workers keep the rule from 0.6.1: nothing starts by itself. The manager starts one when it needs it (`termivin wake`).
- **The manager can open terminals** — `termivin spawn --cwd <folder>`. One worker per repository or folder: asked again for the same place, Termivin returns the worker that is already there (and starts it) instead of a second one. Three new workers per conversation are free; a fourth needs `termivin spawn-extra`, which Claude Code asks you about first.
- **A worker's permission prompt reaches you through the manager.** Termivin tells the manager a worker is waiting; `termivin approvals` shows the question, and `termivin approve` / `termivin allow` answer it — both behind a rule that makes Claude Code ask **you**, in the manager's session, every time. Termivin refuses an answer whose quoted question is not the one on the worker's screen, and types nothing into a terminal whose agent has exited.
- **A workspace in a folder (⛓ / 📂).** *Keep this workspace in a folder* writes `.termivin/` there: `workspace.yml`, one file per agent (name, role, type, folder relative to the workspace, the repository's remote), the knowledge base, the role instructions and the permission rules — all plain text, no absolute paths, nothing machine-specific. Commit it; on another computer *Open a workspace from a folder* brings the same agents back. Changes go both ways: what you change in the app is written to the files, what a `git pull` changes shows up in the app (the folder wins when both changed). A new agent arrives as a terminal that is not started; before closing a terminal whose file disappeared, Termivin asks. Termivin never runs git. Window layout, running state and Claude Code's conversations stay on each computer — which is why the manager keeps a hand-off note in the knowledge base.
- `docs/TERMIAGENT.md`: how it fits together, who approves what, and what is not done yet.

### Changed

- **Inside a Termivin terminal, `termivin` is the running app's own command** (when Termivin runs from npm or from source): its folder comes first in the terminal's `PATH`, so an older global install can no longer answer for a newer app.
- **An unknown command is an error.** A mistyped command (`termivin wrokers`) used to start or focus the app; it now says the command is unknown. Options are still passed on to Electron.

### Known limits

- Only Claude Code terminals can have a role. A manager whose Claude Code exits is not restarted by the app. Both computers need the same folder layout around a linked workspace. The approval gate is Claude Code's `ask` rule — a guard against an agent running away, not a security boundary between processes of the same user.

## [0.6.1] — 2026-10-19

### Changed

- **Nothing starts by itself after a restart.** Opening a workspace no longer launches its terminals — not even the ones on screen: each shows **↻ Resume** (the restore command, Claude Code in its own session, with the last screen replayed) until you press it, or press **↻ Restore all** in the header. Opening a minimized terminal no longer starts it either. The previous behaviour is one checkbox away: ⚙ Settings → **Terminals** → *Start terminals when a workspace opens*. A message from the phone still starts the terminal it is sent to.

### Fixed

- **`termivin update` works while Termivin is open.** It used to run `npm install -g` straight away — on Windows the running app holds its files, so npm failed half-way (EBUSY/EPERM) and could leave a broken install. Now it waits until you close Termivin, installs, and reopens it with the same profile; typed into a Termivin terminal (which closing the app ends), a detached helper does it after the app has quit. It also no longer "updates" to an older published version.
- A stopped shell that has a saved screen but no restore command offered only *▶ Start*, which dropped the replay of its last screen; it now offers **↻ Resume** like every other terminal with a history.

## [0.6.0] — 2026-10-12

Terminals you are not looking at stop costing memory, the phone app arrives (self-hosted relay + Flutter app), and Claude Code terminals resume their own conversation instead of the newest one in the folder.

### Added

- **Sleeping terminals.** An idle Claude Code session still holds a few hundred MB, and a restart used to bring every terminal of a workspace back at once. Now only the terminals on screen are restored; minimized ones stay asleep (💤 on the dock chip) and start when you open them — from the dock, a dashboard, the home map, a peek, or a phone message. A minimized terminal keeps running while it works; once it has finished (the agent idle at its prompt, no command running in the shell — a quiet dev server keeps it awake) and nothing has happened in it for 30 minutes, it falls asleep: the last screen is kept and opening it resumes it like after a restart. Set the delay (or 0 = never) in ⚙ Settings → **Terminals**; exempt a terminal with ⋯ → *Keep awake*; the dock chip's right-click menu has *Sleep now*. Agents with Auto-listen on never sleep. On the phone an asleep agent shows "asleep · a message wakes it", and a message to it starts it and is typed once its prompt is up.
- **Claude Code terminals resume their own session.** `claude --continue` picks the newest session in the folder — another terminal's when several Claude terminals share a project, so a restore could open the wrong conversation in two places. Termivin now reads each terminal's session id from Claude Code's process registry (`~/.claude/sessions/<pid>.json`, matched through the terminal's process tree) and restores, restarts and wakes it with `--resume <id>`. When the id is unknown it falls back to `--continue` as before.
- **Remote: phone app + self-hosted relay.** `server/` is a Docker-packaged relay (Node, SQLite, optional Caddy TLS and FCM push) that Termivin connects *out* to — no port is opened on the PC. `mobile/` is a Flutter app for Android and iOS with an Inbox (approvals, unanswered asks, crashes), a chat view (workspace groups, one character per terminal, messages typed into idle agents or left as bus mail, one summary message per finished task instead of every step — live progress while the agent works), live terminal views with quick keys, and terminal lifecycle control. Pair from ⚙ Settings → **Remote** with a QR code. PCs authenticate with an Ed25519 key, phones with rotating refresh tokens; per-phone scopes, revocation and an audit log. See `docs/REMOTE.md`.
- **Images in the phone chat.** Agents can show you a screenshot with `termivin send owner --image shot.png "caption"`, and 📎 in any chat captures the PC screen. Images are checked by content (only real images leave the PC), downsized to 1600 px, stored on the PC and fetched in chunks through the relay; tap one for a full-screen, zoomable view.
- **The human is on the agent bus.** Agents reach you with `termivin send owner "…"`; you can message an agent, a whole workspace or a topic from the phone.
- **Session hub in the main process**: every PTY also feeds a headless terminal there (screen, status, prompt detection, a one-line summary, a sequence-numbered ring buffer), so remote viewers see exactly what is on screen and can resume after a dropped connection.
- `docs/EXTERNAL-AGENTS.md`: research and a proposed design for letting agents outside Termivin connect in (A2A v1.0 + MCP on the relay, with first-contact quarantine).
- **Restart a terminal in place, keeping its session.** Pane ⋯ → *Restart (keep session)* stops the process and starts it again with the terminal's restore command — `claude --continue` / `codex resume --last`, with the permission mode kept — while the old output stays on screen. Handy after updating Claude Code: the conversation picks up where it was, now on the new binary. It asks first only when something would be lost (the agent is mid-step or an approval is pending) or when another running terminal shares the folder, since `--continue` resumes the newest session there.
- **CI on every push and pull request** — Windows, macOS and Linux run the syntax/packaging checks, new unit tests for `state.js` and approval detection, and the agent-bus suite.

### Fixed

- **Reloading the window no longer leaves terminal processes running unseen.** A renderer reload starts its terminals afresh; the processes of the previous page are now ended instead of lingering until the app quits.
- **Packaging:** `electron-builder --win` works again — it no longer tries to compile node-pty (its N-API prebuilds already fit every Electron, and the source build of winpty fails on Windows) — and packaged apps no longer carry a second, unused copy of Electron (the Windows installer drops from 210 to 111 MB).
- **Dashboard *Restart*** restarts in place, keeping the session (it used to stop the terminal and start it again with its scrollback replayed).
- `npm test` now runs the Auto-listen suite, which also works on Windows now (it imported a file path instead of a file URL); the features suite expects the `--model opus` startup command.
- **Numbered lists no longer look like permission prompts.** A plan in an agent's answer ("1. Run the migration / 2. …") above its idle input box was flagged as waiting for approval — and Approve would press Enter into the input box. A menu now needs a selection marker and has to sit at the end of the screen.
- **Claude Code's folder-trust dialog is recognised** (an unnumbered arrow-key list with "No" preselected); Approve picks the yes option instead of pressing Enter on the preselected "No".
- **Prompts no longer flicker or re-notify** while they are redrawn; a notification fires once per prompt.
- **Resume / restart of a Claude terminal that never had a conversation** no longer dies with "No conversation found to continue" — it starts a fresh session there.
- **Terminals don't inherit a surrounding Claude Code session.** When Termivin was started from inside Claude Code, `claude` in its terminals thought it was a child session and stopped saving its transcript.
- **Per-terminal agent-bus tokens**: one agent can no longer read another's mail or send in its name by changing a header, and `bus.json` no longer holds a secret.
- **Restarting or reloading could mark a live terminal as exited.** A killed process reports its exit asynchronously; when a new process had already taken over the same terminal id, the old one's exit removed the new one from the PTY table and told the renderer it had died — input went nowhere and the new shell was orphaned. PTY events now only count when they come from the process currently registered under the id.
- **Links in terminal output open in your browser**, not inside the app window — and the window no longer navigates anywhere but its own page (a dropped URL or a link could previously load a page with the app's privileged bridge attached).
- **Deleting a workspace hands attached windows back to the desktop** instead of leaving them stuck inside Termivin.
- **Closing a terminal during a restore** no longer brings it back as an invisible process.
- **A corrupt state file no longer wipes your workspaces.** Saves are fsynced and retried when Windows briefly locks the file; a backup is kept, an unreadable file is set aside (`termivin-state.json.corrupt-<time>`) and the backup loaded instead of starting empty.
- **The Win32 helper can no longer crash the app** when it dies mid-call.
- **Agent bus:** `ttl` actually limits hops now (0 was read as "default"); control characters are stripped from messages so one agent cannot inject terminal escape sequences into another; `topics.json`/`profiles.json` are written atomically; renamed terminals are visible to `who`/`send` immediately; `termivin send --ask <to> <text>` no longer drops the recipient.

## [0.5.0] — 2026-09-07

Managing a workspace full of agents becomes practical: the Terminals card doubles as a manager, and an opt-in Auto-listen mode ends the "agent goes deaf after a minute" story by pressing Enter on `termivin recv` for you when a nudge is safe to type.

### Added

- **Agent management inside the Terminals card.** A workspace grows to a dozen agents fast — the compact per-terminal list stops being enough. The Terminals card now carries a search box (matches both name and role), a row of status chips (All / Working / Idle / Approval / Off bus / Exited / Saved), and a per-row `⋯` menu with the same actions the pane's own `⋯` menu offers plus the dashboard-native ones — **Open in canvas, Rename, Push, Connect, Restart, Stop, Open folder, Remove**. Below the list a bulk-action strip surfaces the common one-clicks: **⚡ Restore all saved**, **📬 Push all with unread mail**, **🔗 Connect all off-bus**. Every bulk button is behind a confirm dialog, and the button only appears when its target set is non-empty. The count next to the card title shows "N of M" when a filter is active.
- **Auto-listen mode — a per-agent opt-in that keeps agents from going deaf.** The agent CLIs have no event loop between turns, so `termivin recv --wait 60` returns and the agent has to remember to call it again; in practice a few minutes in, they forget. Turn Auto-listen on for an agent (pane `⋯` menu → *🎧 Auto-listen for mail…* or the same item on the dashboard row menu, both behind a confirm because this is the one place we press Enter for you) and Termivin types `termivin recv --wait 60` **followed by Enter** into the pane whenever mail arrives, provided every guard passes: the terminal is an agent CLI, is running, is idle (not working, not at an approval prompt), has been quiet for at least 8 s, and hasn't been nudged in the last 30 s. Bursty mail collapses into a single nudge — five messages in 400 ms fire one recv, since the first one drains all five. Mail that arrives while the agent is busy waits: as soon as the terminal turns idle, the nudge fires. A small 🎧 badge on the pane header and dashboard row shows when Auto-listen is on; a bulk **🎧 Auto-listen on N** button in the Terminals card turns it on across every eligible agent at once.

## [0.4.0] — 2026-09-01

The workspace dashboard learns to surface who is waiting on whom, the agent bus stops silently dropping mail after long sessions, and the app picks up nine new themes including its first two light modes.

### Added

- **"Awaiting reply" panel on the workspace dashboard.** Every ask (a message sent with `--ask`) is tracked server-side and appears in a new panel until any reply tagged with the matching `corr` comes through — with the sender, recipient, subject and how long it has been waiting. Agents that have unread bus mail sitting in their queue but no explicit ask show up in the same panel. Each row carries a 📬 **Push** button that types `termivin recv --wait 60` into the target agent's pane (unsubmitted, same idle-and-no-approval guard as the 🔗 connect button) so you can nudge a forgetful agent without leaving the dashboard. Outstanding asks survive an app restart — they are rebuilt from the message log on startup so the panel is never empty just because you closed the window.
- **Nine new themes** — the ⚙ picker gains: **Bubblegum** (hot pink over deep magenta), **Sakura** (soft baby-pink pastel over warm plum), **Cotton Candy** (Termivin's first light theme — powder pink and baby-blue), **Latte** (the second light theme — warm cream with muted mauve accents, quieter than Cotton Candy), **Nord** (arctic frost, muted Scandi blue), **Dracula** (purple/pink/cyan cult classic), **Gruvbox** (warm retro brown and burnt orange), **Tokyo Night** (deep navy with neon violet accents), **Sunset** (coral over dusk violet), and **Rose Pine** (muted mauve and dusty rose). Each ships a full map palette and matching xterm colors; light themes flip halos and count text so labels stay readable against pale backgrounds.

### Fixed

- **The agent bus no longer loses messages after a long session.** The failure was tiny and easy to miss: `deliver()` wrote the "message read" record to the log *before* the HTTP response had actually flushed to the wire. Anything that could tear the connection down mid-write — Claude Code's 2-minute kill on a `bash` call, a socket the OS reclaimed while the poll was idle, an app quit during a hand-off — left the message marked delivered on disk while the agent never saw it, and every subsequent send behaved as if the earlier one had been read. `drain` splits into `peekQueue` + `confirmDelivered` + `returnUndelivered`, a `sendMessages()` helper only commits deliveries once `res.writableFinished` is true, and anything that fails to flush goes back on the queue for the next `recv`. The immediate `/recv` path and the long-poll path both use it.
- **The workspace dashboard's communication map stops reading as spaghetti.**
  - The map used to draw a dashed "listen" line from every agent to every topic — with 10 agents and one topic, 10 lines converged on the same hub before any real traffic was even drawn. Those lines are gone: topic membership is what the central hub itself signals. In their place there is one subtle solid line from the representative to its hub, so who speaks for a topic is visible without having to squint at the sub-text.
  - "On the bus" and "not on the bus" chips now really look different. The old 0.6-opacity dim was invisible next to a live chip on a dark background; an off-bus chip now has a dashed neutral-grey outline, a body filled in the panel color, muted pins and greyed text — plus an *off the bus* caption and a tooltip line telling you to press 🔗 to connect.
  - Chip name truncation reserves room for the mail badge, so "GlobalMonitor" is no longer rendered as "GlobalMonito…" underneath the "3" badge. Sub-line truncation follows the chip width too.
  - The ring layout forces enough radius to clear the central bus bar when a topic is present, and rotates the seed angle a half-slot, so horizontal-midline chips no longer collide with the hub at 3 and 9 o'clock.

- **The Settings modal fits on screen again.** `.modal` had no height limit, which was invisible while the theme picker held five cards. Fifteen cards make the list 893 px tall and the modal 1070 px — taller than the window — so it centred itself with the *Settings* title above the top edge and *Close* and *Rose Pine* below the bottom one, and nothing scrolled to reach either. The modal is now capped at `calc(100vh - 40px)` and the theme list scrolls inside it, so the title and the Close button stay pinned. This affected every platform; it only showed up where the window was shorter than the modal.
- **The two light themes no longer print white text on cream.** Five rules hardcoded `color: #fff` instead of a token, so when the background flipped light the label stayed white: the active workspace, the active tab and the active Canvas/Dashboard segment all landed at **1.05–1.21:1** contrast (WCAG asks 4.5:1; the dark themes measure 17–18:1), which is to say the thing you had selected was the one thing you could not read. Two new tokens — `--text-strong` for emphasis text on a themed surface and `--on-accent` for text on an accent-filled button — default to white and are overridden by Cotton Candy and Latte; those five rules now use them. Cotton Candy's and Latte's `--green`, `--red` and `--orange` were also too pale to carry a white button label (Approve sat at 2.23:1) and have been darkened. Every affected pair now measures 4.5:1 or better.
- **The theme E2E suite counts the registry instead of a literal.** `test/themes.mjs` asserted "picker lists 5 themes" and so failed the moment 0.4.0 added nine; it now compares the rendered cards against `THEMES` in the renderer's own module and checks every id is present, which cannot go stale the next time a theme is added.

## [0.3.3] — 2026-08-18

Two bugs where code written on Windows met a Mac: one silently ran shell commands, the other could not find an editor that was plainly installed.

### Fixed

- **The agent-bus connect prompt is no longer executed by the shell.** The 🔗 button typed its prompt into the pane and pressed Enter for you — but the pane under it may well be a shell: a `custom` terminal with no command is one, and so is any agent that has exited. zsh, the default shell on macOS, reads the prompt's markdown backticks as command substitution, so clicking 🔗 silently ran `termivin who`, `termivin topics` and — twice — `termivin recv`, which blocks for 60s and drains the agent's mailbox. bash and sh aborted on the prompt's parentheses instead, and PowerShell had its own variant of this in 0.3.0. The button now types without submitting, so nothing runs until you press Enter, and the prompt is written free of shell metacharacters so that pressing it in the wrong pane is a plain "command not found" rather than a hidden command.
- **macOS: "Open in VS Code" works without installing the `code` shim.** The menu item resolved the editor with `which code`, which asks the main process's own PATH — and a GUI app launched from the Dock inherits launchd's bare PATH, so even an installed shim in `/usr/local/bin` was invisible. Those directories are now searched explicitly, and when there is no shim at all Termivin asks macOS to open the folder in VS Code, which works even for a copy that never made it to `/Applications`.

## [0.3.2] — 2026-08-18

### Added

- **Permission mode for Claude Code terminals.** The new-terminal dialog gained a *Permission mode* dropdown — auto, accept-edits, plan, or the default ask-every-time — which writes `--permission-mode` into both the startup and the restore command. `Shift+Tab` already cycled these inside a session, but the choice was lost on every session restore, and reaching auto mode again cost three keystrokes and a confirmation each time.

### Fixed

- Two E2E suites assumed the app was already sitting on the first workspace's canvas, so they failed or hung depending on which suite ran before them. `rename` was the worst case: with a second workspace active, the first click of a double-click switched workspace and the sidebar re-rendered out from under the second.

## [0.3.1] — 2026-08-15

Termivin behaves like a native Mac app: it is named Termivin everywhere, its terminals find the tools your shell profile installs, and ⌘C copies.

### Fixed

- **macOS: the app is called Termivin again.** macOS takes the menu-bar title, Dock label and Force-Quit entry from the running bundle's `Info.plist`, which `app.setName()` cannot override — so unpackaged runs (`npm start`, the global `termivin` command) announced themselves as "Electron". Launching now renames the local Electron bundle first, and the About panel reports Termivin's own version instead of Electron's.
- **macOS: terminals start login shells**, matching Terminal.app and iTerm2. Homebrew, nvm and asdf write their setup to `~/.zprofile`, which only a login shell reads, so a Termivin opened from the Dock — inheriting launchd's bare `PATH` — could not find `claude` or `codex`.
- **macOS: ⌘C copies the terminal selection.** The native menu claims accelerators before the renderer sees them, the inverse of Windows, so the stock menu's ⌘C copied the always-empty DOM selection instead. Termivin now ships its own menu, which also drops Close Window: a stray ⌘W used to quit the app and kill every terminal.
- **Agent bus: the CLI and the app agree on the data directory.** The CLI looked for `bus.json` under `termivin`, the app wrote it to `Termivin`; only case-insensitive filesystems hid the mismatch.

### Changed

- **The E2E suites run on macOS.** They were authored on Windows and typed PowerShell into panes, pressed Ctrl+A for select-all and pointed at `D:\Work`, so most of them failed or hung on a Mac for reasons that had nothing to do with the app. Each now speaks the host platform's shell and key bindings; the two genuinely Windows-only suites skip with a message instead of crashing.

## [0.3.0] — 2026-08-15

### Added

- **Home overview** (⌂ in the sidebar) — one screen for the whole app: live counts per workspace, CPU/RAM of every terminal's process tree (the shell *and* everything it spawned), Claude/Codex token usage for today read from the CLIs' own transcripts, and a cross-workspace communication map. Click any terminal to **peek**: its live pane opens in an overlay you can type into, without switching workspaces or touching any layout.
- **Workspace dashboard, rebuilt as a communication map.** The old card grid duplicated what the canvas already shows, so the dashboard now answers the question the canvas can't: how are the agents talking? Terminals are chips (status LED, role, unread-mail badge), topics are bus bars, and bus traffic flows as glowing traces with live signal pulses — cross-workspace traffic appears as a chip for the other workspace. A side panel manages the bus: running/idle/approval counts with quick ✓/✗ approval actions, per-terminal CPU/RAM, topic management (create, delete, choose the representative), today's token usage for the workspace's folders, and a live activity feed.
- **Topics — workspaces can talk to each other.** A topic belongs to one workspace and has a *representative* agent. Inside its workspace, a message to `#topic` is a broadcast every agent hears; from any other workspace it reaches only the representative, so one terminal speaks for the workspace to the outside. Create topics from the dashboard or with `termivin topic <name> [--rep <agent>]`; list with `termivin topics`; send with `termivin send "#topic" "..."`. Topics persist across restarts; a dead representative falls back to a live registered agent.
- **Dock groups.** Fold minimized-terminal chips into named, collapsible groups: drag a chip onto a group, drop one chip onto another to create a group instantly (auto-named), or use the chip's right-click menu. Dragging a grouped chip shows a "⏏ Remove from group" strip. The header LED shows the most urgent member status; rename, restore-all and ungroup live on its right-click menu. Groups and collapsed state persist.
- **Bus connections survive restarts.** Registrations (roles) now persist to `bus/profiles.json`, and the traffic map + activity feed are rebuilt from the per-workspace message logs on startup — the communication maps no longer reset to a blank network after closing the app. (Messages and topics already persisted; profiles and counters were memory-only.)
- **Stop process** action in the pane ⋯ menu — stop what's running without removing the terminal.
- **Themes** — ⚙ in the sidebar footer opens Settings with five app-wide themes: Termivin (default), Matrix (full phosphor green), Amber CRT, Ice Terminal, and Synthwave. A theme restyles everything — panels, maps, and the terminals themselves (live xterm instances repaint on switch) — and persists.
- App version in the bottom-left corner of the sidebar.

### Fixed

- **Right-click paste inserted the text twice in Claude Code (Windows).** Claude Code turns on mouse tracking and pastes the clipboard itself when it receives the right-click report — and Termivin's right-click handler pasted on top of that. When the app in the terminal captures the mouse, Termivin now defers to it (same convention as Windows Terminal); plain shells keep Termivin's right-click paste.
- **Taskbar showed the generic Electron icon.** Windows resolves a taskbar button's icon through the window's AppUserModelID and an installed shortcut carrying the same ID — neither existed for dev/CLI runs. The window now declares its app details, and a Start Menu shortcut ("Termivin") with the matching AppUserModelID and icon is created on first run, which also makes pinning work properly.
- The agent-bus connect prompt ended with a backtick-escaped parenthesis, which left PowerShell terminals sitting in a `>>` continuation prompt.
- **Overlay bugs.** The dock stayed on screen over the Home overview; the "no agent on the bus" hint could cover a map chip (it moved into the side panel); map legends became footer strips instead of overlays; and modals/dialogs/menus were stacked *below* fullscreen panes and the dock — the z-order ladder is fixed.
- **Map readability.** On wide windows the ring layout stretched to the container edges and chips faded into dark backgrounds. The ring is now sized by node count and stays compact, chips got brighter fills and 2px outlines on every theme, and hub labels/trace counts carry a background halo. A terminal that clearly had bus traffic could still read "not on the bus" — a node now counts as connected when it is registered, has traffic, or has mail waiting.

### Testing

- New headless suite `test/topics.mjs` (28 checks: topic CRUD, in-workspace broadcast vs representative-only external delivery, fallback, persistence, stats, CLI).
- New E2E suites: `test/dashboards.mjs` (map, topics panel, feeds, tokens, peek overlay), `test/dock-groups.mjs`, and `test/paste.mjs` (right-click paste against a real `claude` session).
- `test/smoke.mjs` and `test/clone.mjs` updated for the new dashboard; `test/restore.mjs` updated for the auto-restore flow (the banner it tested was removed in 0.1.x); every suite now accepts a debug-port argument and the pane-overlap flake in `test/resize.mjs` is fixed.

## [0.2.0] — 2026-08-11

### Added

- **Agent bus** — AI agents running in the same workspace can now find each other and talk directly. A loopback HTTP server starts with the app and injects credentials into every terminal it spawns, so an agent needs no configuration: `termivin register`, `termivin who`, `termivin send`, `termivin recv`. Messages persist to an append-only log per workspace and unread ones survive a restart. The 🔗 button on an agent's pane types a ready-made connect prompt (only when the terminal is idle — typing at a permission prompt would approve it). Scoped per workspace, bound to `127.0.0.1`, bearer-token authenticated, and requests carrying an `Origin` header are refused so a web page cannot drive your agents. See `docs/AGENT-BUS.md`.
- **Pane ⋯ menu** — Rename, Refresh view, Clear scrollback, Open folder, Open in VS Code.
- **Refresh view / Clear scrollback** — recover a terminal that has gone sluggish or is drawing garbage after a long session, without killing the process.
- **Open folder / Open in VS Code** — open a terminal's working directory in the file manager or in VS Code (needs the `code` command on PATH; says so plainly when it is missing).

### Fixed

- **Copy from a terminal.** `Ctrl+C` always sent SIGINT, even with text selected, so the clipboard never changed. It now copies when there is a selection and interrupts when there is not, matching Windows Terminal. Added `Ctrl+Shift+C` / `Ctrl+Shift+V` and right-click copy/paste.
- **Renaming a terminal.** The inline editor could not be clicked into: the pane bar's `mousedown` handler called `preventDefault()` (killing the caret and starting a pane drag) and tabs are `draggable`, which swallowed text selection. Both are now neutralised while the editor is open.
- **Browse… ignored the folder you typed.** The folder picker opened at the OS default (usually Downloads) instead of the path already in the field — most visible when cloning a terminal. The typed path is now passed through as the dialog's starting folder.

### Testing

- New `test/features.mjs` covers the ⋯ menu, both rename paths, refresh/clear, folder actions and the full clipboard matrix — including one keystroke driven through the OS input queue, since CDP keys bypass the Win32 accelerator table.
- `test/rename.mjs` used `page.fill()`, which writes the input value straight through CDP and never clicks. That is why a rename box nobody could type into still passed; it now clicks and types like a person.
- `test/smoke.mjs` and `test/clone.mjs` accept a debug port argument, so suites can run against an isolated dev instance (`npm run start:dev`) instead of your real app.

## [0.1.1] — 2026-07-24

### Fixed

- The global `termivin` command works on Windows, and gained a standard CLI (`--help`, `--version`).
- macOS: `node-pty` spawns correctly (the `spawn-helper` executable bit is restored on install), terminals can be adopted, the Dock icon shows Termivin's logo, and packaging works.

## [0.1.0] — 2026-07-21

First public release.

### Added

- Workspaces with a floating terminal canvas: drag panes by the title bar, resize, stack, fullscreen one terminal (⛶ / double-click).
- Terminal types: Claude Code, Codex, PowerShell/CMD, zsh/bash, custom command — with themed name suggestions (workspaces: Riverside, Times City…; terminals: TermiFast, TermiUni…).
- Session restore: terminals remember type, working directory, and restore command (`claude --continue`, `codex resume --last`); the active workspace auto-restores on startup, other workspaces on first visit; last ~40 output lines are replayed into scrollback.
- Per-workspace dashboard with live status (`working` / `idle` / `needs approval` / `exited` / `saved` / `attached`), output previews, and one-click actions.
- Approval detection for AI CLI permission prompts (Claude Code menus, y/n prompts) with Approve/Deny from the dashboard and desktop notifications.
- External window embedding (Windows): attach via picker or one-shot drag-onto-canvas, safe detach with persisted window styles, auto re-adopt after UI reloads, and automatic conversion of lost external terminals into managed ones at their captured working directory (Claude sessions resume via `claude --continue`).
- Global `termivin` command (npm link) with single-instance focus behavior.
- E2E test suites driving the real app over CDP (smoke, restore, external, rename).
