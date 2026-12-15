#!/usr/bin/env node
// Global `termivin` command. With no arguments it launches the app detached
// from this terminal (the single-instance lock focuses an existing window if
// one is already open). It also exposes the usual CLI conveniences:
// --help, --version, --update, --debug.
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bus = require('../src/bus-client');
const { ensureMacBundleName } = require('../src/mac-app-name');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';
// On Windows, Node refuses to spawn a .cmd/.bat file without shell:true since
// the CVE-2024-27980 fix (Node 18.20/20.12/22+); without it the npm.cmd shim
// fails with EINVAL. shell:true is safe here because every argument we pass is
// a static, metacharacter-free literal.
const npmSpawnOpts = isWin ? { shell: true } : {};

const argv = process.argv.slice(2);
const cmd = argv[0];
const has = (...names) => argv.some((a) => names.includes(a));

function printHelp() {
  console.log(`
Termivin ${pkg.version} — ${pkg.description}

Usage:
  termivin [command] [options]

Commands:
  (none)            Launch the Termivin app
  update            Update Termivin to the latest published version

Agent bus (run these from inside a Termivin terminal):
  register          Join the workspace bus     --role "..." [--skills a,b]
  who               List the agents in this workspace
  send <to> <text>  Message an agent by name, "@all", or "#topic"  [--ask] [--subject S]
  recv              Read waiting messages      [--wait <seconds, max 60>]
  topics            List cross-workspace topics
  topic <name>      Create a topic here        [--rep <agent-name>]
                    (its representative speaks for this workspace to the outside)

TermiAgents (a workspace's manager agent and its workers):
  context           Who am I: role, session name, manager, knowledge base, workers
  workers           The workers of this workspace and their state
  spawn             Open a worker for a repo/folder     --cwd <folder> [--name N]
                    (manager only; one worker per folder, three new ones per conversation)
  spawn-extra       The same past that limit — the owner is asked first
  wake <worker>     Start a worker that is not running
  stop <worker>     Stop a worker (its conversation is kept)
  restart <worker>  Restart a worker in place, keeping its conversation
  remove <worker>   Take a worker out of the workspace — the owner is asked first
  approvals         Questions waiting on the workers' screens
  approve <worker> <option> --prompt "<question>"
                    Answer one — the owner is asked first
  allow <worker> "<action>"
                    Type the owner's approval of an action into a worker — the owner is asked first

Options:
  -h, --help        Show this help and exit
  -v, --version     Print the installed version and exit
  -u, --update      Same as the "update" command
      --debug       Launch with the DevTools remote debugging port (9222) open

Any unrecognized options are forwarded to Electron.

Homepage: ${pkg.homepage}
`.trim());
}

// "1.2.3" > "1.2.0"? (pre-release tags are ignored)
function isNewer(a, b) {
  const pa = String(a).split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i];
  return false;
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Processes of THIS install's Electron, i.e. Termivin is open. Its files are
// in use then: Windows refuses to replace them (npm would fail half-way and
// leave a broken install), and elsewhere the running app would mix old and
// new files. So an update waits for it to quit.
// → { pids, flags } — flags: the launch options worth reopening it with.
function runningApp() {
  const none = { pids: [], flags: [] };
  let exe;
  try {
    exe = path.resolve(require('electron'));
  } catch {
    return none;
  }
  let procs = []; // [{ pid, cmd }]
  try {
    if (isWin) {
      const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | ForEach-Object { \"$($_.ProcessId)|$($_.ExecutablePath)|$($_.CommandLine)\" }"],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 });
      procs = String(ps.stdout || '').split(/\r?\n/)
        .map((l) => l.split('|'))
        .filter(([pid, p]) => pid && p && path.resolve(p.trim()).toLowerCase() === exe.toLowerCase())
        .map(([pid, , ...cmd]) => ({ pid: Number(pid), cmd: cmd.join('|') }));
    } else {
      const ps = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
      procs = String(ps.stdout || '').split('\n')
        .map((l) => l.trim().match(/^(\d+)\s+(.*)$/))
        .filter((m) => m && (m[2] === exe || m[2].startsWith(exe + ' ')))
        .map((m) => ({ pid: Number(m[1]), cmd: m[2] }));
    }
  } catch {
    return none;
  }
  // The main process (helpers carry --type=…) tells how it was started.
  const main = procs.find((p) => !/--type=/.test(p.cmd));
  return { pids: procs.map((p) => p.pid), flags: main ? launchFlags(main.cmd) : [] };
}

// A separate profile or the debug port, so a dev/test instance reopens as itself.
function launchFlags(cmd) {
  const flags = [];
  const dir = /"--user-data-dir=([^"]+)"|--user-data-dir=(\S+)/.exec(cmd);
  if (dir) flags.push('--user-data-dir=' + (dir[1] || dir[2]));
  const port = /--remote-debugging-port=(\d+)/.exec(cmd);
  if (port) flags.push('--remote-debugging-port=' + port[1]);
  return flags;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function waitForExit(pids) {
  while (pids.some(alive)) sleepMs(1000);
}

// TERMIVIN_UPDATE_FROM=<tarball or spec> installs that instead of the newest
// published version (and skips the registry check) — for testing an update.
const updateFrom = process.env.TERMIVIN_UPDATE_FROM || '';

function installLatest(opts = {}) {
  return spawnSync(npm, ['install', '-g', updateFrom || `${pkg.name}@latest`], { ...npmSpawnOpts, ...opts });
}

// Start the freshly installed version (same place on disk as this one), not
// as a child of the terminal it was typed into.
function relaunch(flags = []) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('TERMIVIN_')) delete env[k];
  const child = spawn(process.execPath, [path.join(root, 'bin', 'termivin.js'), ...flags], {
    detached: true, stdio: 'ignore', cwd: os.homedir(), env, windowsHide: true,
  });
  child.unref();
}

function runUpdate() {
  console.log(`Termivin ${pkg.version} - checking for a newer release...`);
  let latest = '';
  if (!updateFrom) try {
    const view = spawnSync(npm, ['view', pkg.name, 'version'], { encoding: 'utf8', ...npmSpawnOpts });
    if (view.status === 0) latest = String(view.stdout || '').trim();
  } catch {}

  if (latest && !isNewer(latest, pkg.version)) {
    console.log(`Already up to date (${pkg.version}${latest !== pkg.version ? `; the newest published is ${latest}` : ''}).`);
    return 0;
  }
  if (latest) console.log(`Updating ${pkg.version} -> ${latest}...`);
  else if (updateFrom) console.log('Installing ' + updateFrom + '...');
  else console.log('Could not reach the npm registry; attempting update anyway...');

  const { pids, flags } = runningApp();
  if (pids.length && process.env.TERMIVIN_AGENT) {
    // Typed into one of Termivin's own terminals: closing Termivin ends this
    // process too, so a detached helper does the update once it has quit.
    const log = path.join(os.tmpdir(), 'termivin-update.log');
    const out = fs.openSync(log, 'w');
    const child = spawn(process.execPath, [path.join(root, 'bin', 'termivin.js'), '__update-after-quit', pids.join(','), ...flags], {
      detached: true, stdio: ['ignore', out, out], cwd: os.homedir(), windowsHide: true,
    });
    child.unref();
    console.log('Close Termivin (its terminals are saved): the update installs as soon as it has quit, then Termivin reopens.');
    console.log('Log: ' + log);
    return 0;
  }
  if (pids.length) {
    console.log('Termivin is open. Close its window (your terminals are saved) and the update starts right after. Ctrl+C to cancel.');
    waitForExit(pids);
  }

  const res = installLatest({ stdio: 'inherit' });
  if (res.error) {
    console.error('Update failed: ' + res.error.message);
    return 1;
  }
  if (res.status === 0) {
    if (pids.length) {
      relaunch(flags);
      console.log('Termivin updated and reopened.');
    } else {
      console.log('Termivin updated. Start it with: termivin');
    }
  } else if (isWin) {
    console.error('Update failed. If npm reported EBUSY/EPERM, a Termivin window is still open — close it and run "termivin update" again.');
  }
  return res.status || 0;
}

// The detached helper started by runUpdate from inside a Termivin terminal.
function updateAfterQuit(pidList, flags) {
  const pids = String(pidList || '').split(',').map(Number).filter(Boolean);
  console.log(`${new Date().toISOString()} waiting for Termivin (${pids.join(', ')}) to quit…`);
  waitForExit(pids);
  sleepMs(1500); // let the last helper processes release their files
  console.log(`${new Date().toISOString()} installing ${updateFrom || pkg.name + '@latest'}…`);
  const res = installLatest({ stdio: 'inherit' });
  if (res.status === 0) {
    console.log(`${new Date().toISOString()} updated; reopening Termivin`);
    relaunch(flags);
    return 0;
  }
  console.log(`${new Date().toISOString()} npm exited with ${res.status}${res.error ? ': ' + res.error.message : ''}`);
  return res.status || 1;
}

function launch() {
  let electron;
  try {
    // When required from plain Node, the electron package exports the path to
    // the electron executable.
    electron = require('electron');
  } catch {
    console.error('Could not find Electron. Run "npm install" in ' + root);
    return 1;
  }
  // Must happen before the bundle boots — macOS reads the name once at launch.
  ensureMacBundleName();
  // Forward extra args to Electron, translating our --debug shorthand.
  const forwarded = argv.map((a) => (a === '--debug' ? '--remote-debugging-port=9222' : a));
  const child = spawn(electron, [root, ...forwarded], {
    detached: true,
    stdio: 'ignore',
    cwd: root,
  });
  child.unref();
  console.log('Termivin launched.');
  return 0;
}

function main() {
  if (cmd === 'help' || has('-h', '--help')) {
    printHelp();
    return 0;
  }
  if (cmd === 'version' || has('-v', '--version')) {
    console.log(pkg.version);
    return 0;
  }
  if (cmd === 'update' || has('-u', '--update')) {
    return runUpdate();
  }
  if (cmd === '__update-after-quit') {
    return updateAfterQuit(argv[1], argv.slice(2));
  }
  // A word that is not a command is a typo, or a command of a newer version
  // than this one: say so instead of quietly launching the app (an agent would
  // read "Termivin launched." as its command having worked).
  if (cmd && !cmd.startsWith('-')) {
    console.error(`Unknown command: ${cmd}. Run "termivin --help" for the list (this is Termivin ${pkg.version}).`);
    return 1;
  }
  return launch();
}

// Agent-bus subcommands talk to the running app over HTTP, so they are async;
// everything else stays synchronous.
if (bus.isBusCommand(cmd)) {
  bus.run(argv).then((code) => process.exit(code));
} else {
  process.exit(main());
}
