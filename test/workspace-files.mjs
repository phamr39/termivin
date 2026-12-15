// Workspace files (src/workspace-files.js: the .termivin/ folder a workspace
// is linked to) and the three-way merge that keeps them in step with the
// app's agents (src/shared/ws-reconcile.js). Headless — temp folders only, no
// Electron; the git checks are skipped when git is not installed.
//   node test/workspace-files.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { reconcile, snapshotOf } from '../src/shared/ws-reconcile.js';

const require = createRequire(import.meta.url);
const WF = require('../src/workspace-files.js');

let failures = 0;
let skips = 0;
const check = (name, cond, detail) => {
  if (cond) console.log('PASS  ' + name);
  else {
    console.error('FAIL  ' + name + (detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
    failures++;
  }
};
const skip = (name, why) => {
  console.log('SKIP  ' + name + ' (' + why + ')');
  skips++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const throws = (fn) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'termivin-wsfiles-'));
// Keep git from finding a repo above the temp folder (a home directory under
// version control would turn every "not a repo" check into a false failure).
process.env.GIT_CEILING_DIRECTORIES = [...new Set([tmp, fs.realpathSync.native(tmp)])].join(path.delimiter);

const root = path.join(tmp, 'repo');
fs.mkdirSync(root);
const inDir = (...parts) => path.join(root, WF.DIR, ...parts);
const bytes = (...parts) => fs.readFileSync(inDir(...parts), 'utf8');

try {
  // --- scaffold / read -------------------------------------------------------

  check('DIR is .termivin', WF.DIR === '.termivin');
  check('read is null before the folder is linked', WF.read(root) === null);
  fs.mkdirSync(inDir('agents'), { recursive: true });
  check('read is null without workspace.yml, even with an agents folder', WF.read(root) === null);
  fs.rmSync(inDir(), { recursive: true });

  check('scaffold rejects an absolute path', throws(() => WF.scaffold(root, { id: 'w', name: 'W', files: { '/etc/x': 'x' } })));
  check('scaffold rejects a drive path', throws(() => WF.scaffold(root, { id: 'w', name: 'W', files: { 'C:/x.md': 'x' } })));
  check('scaffold rejects a path that climbs out', throws(() => WF.scaffold(root, { id: 'w', name: 'W', files: { '../x.md': 'x' } })));
  check('scaffold rejects a path that climbs out halfway', throws(() => WF.scaffold(root, { id: 'w', name: 'W', files: { 'kb/../../x.md': 'x' } })));
  check('scaffold rejects a backslash escape', throws(() => WF.scaffold(root, { id: 'w', name: 'W', files: { '..\\x.md': 'x' } })));
  check('a rejected scaffold leaves nothing behind', !fs.existsSync(inDir()) && !fs.existsSync(path.join(tmp, 'x.md')));

  const templates = {
    'roles/manager.md': '# Manager\n',
    'roles/worker.md': '# Worker\r\nline two\r\n',
    'claude-settings.json': '{}\n',
    'kb/INDEX.md': '# Index\n',
  };
  const made = WF.scaffold(root, { id: 'shop-ab12', name: 'Cửa hàng', files: templates });
  check('scaffold reports what it created',
    same([...made].sort(), ['claude-settings.json', 'kb/INDEX.md', 'roles/manager.md', 'roles/worker.md', 'workspace.yml']), made);
  check('scaffold creates agents/ and kb/', fs.statSync(inDir('agents')).isDirectory() && fs.statSync(inDir('kb')).isDirectory());
  check('workspace.yml is version, id, name in that order with LF', bytes('workspace.yml') === 'version: 1\nid: shop-ab12\nname: Cửa hàng\n', bytes('workspace.yml'));
  check('scaffolded templates use LF', bytes('roles', 'worker.md') === '# Worker\nline two\n', bytes('roles', 'worker.md'));

  fs.writeFileSync(inDir('roles', 'worker.md'), 'edited by the team\n');
  const again = WF.scaffold(root, { id: 'other-id', name: 'Other', files: { ...templates, 'kb/NEW.md': 'new\n' } });
  check('a second scaffold only adds what is missing', same(again, ['kb/NEW.md']), again);
  check('scaffold never overwrites an edited file', bytes('roles', 'worker.md') === 'edited by the team\n');
  check('scaffold never overwrites workspace.yml', bytes('workspace.yml').includes('id: shop-ab12'));

  let r = WF.read(root);
  check('read returns the workspace, no agents, no errors',
    r && same(r.workspace, { id: 'shop-ab12', name: 'Cửa hàng' }) && r.agents.length === 0 && r.errors.length === 0, r);

  // --- write / read round trip -----------------------------------------------

  fs.mkdirSync(path.join(tmp, 'x'));
  const here = { id: 'tho-dep-k3f9', name: 'Thợ Đẹp', role: 'worker', type: 'claude', folder: '.' };
  const there = {
    id: 'api-01zz', name: '  Quản lý API  ', role: 'manager', type: 'codex', folder: '../x',
    remote: 'https://user:token@github.com/x/y.git', mode: 'auto',
    abs: 'ignored', exists: 'ignored', running: true,
  };
  check('writeAgent writes a new file', WF.writeAgent(root, here) === true);
  check('writeAgent writes a second file', WF.writeAgent(root, there) === true);
  check('agent file: fixed key order, optional fields left out, one trailing LF',
    bytes('agents', 'tho-dep-k3f9.yml') === 'id: tho-dep-k3f9\nname: Thợ Đẹp\nrole: worker\ntype: claude\nfolder: .\n', bytes('agents', 'tho-dep-k3f9.yml'));
  check('agent file: optional fields in order, extra keys ignored, token stripped',
    bytes('agents', 'api-01zz.yml') === 'id: api-01zz\nname: Quản lý API\nrole: manager\ntype: codex\nfolder: ../x\nremote: https://github.com/x/y.git\nmode: auto\n',
    bytes('agents', 'api-01zz.yml'));
  check('no temp file is left behind', same(fs.readdirSync(inDir('agents')).sort(), ['api-01zz.yml', 'tho-dep-k3f9.yml']), fs.readdirSync(inDir('agents')));

  r = WF.read(root);
  check('read returns agents sorted by id', same(r.agents.map((a) => a.id), ['api-01zz', 'tho-dep-k3f9']), r.agents);
  const [api, tho] = r.agents;
  check('round trip keeps a Vietnamese name', tho.name === 'Thợ Đẹp' && tho.role === 'worker' && tho.type === 'claude' && tho.remote === '' && tho.mode === '', tho);
  check('folder "." resolves to the root and exists', tho.folder === '.' && tho.abs === path.resolve(root) && tho.exists === true, tho);
  check('folder "../x" resolves next to the root and exists', api.folder === '../x' && api.abs === path.join(tmp, 'x') && api.exists === true, api);
  check('round trip keeps role, type, remote, mode', api.name === 'Quản lý API' && api.role === 'manager' && api.type === 'codex' && api.remote === 'https://github.com/x/y.git' && api.mode === 'auto', api);

  WF.writeAgent(root, { id: 'gone-0001', name: 'Gone', role: 'worker', folder: '../nowhere' });
  r = WF.read(root);
  const gone = r.agents.find((a) => a.id === 'gone-0001');
  check('a folder that is not there: exists is false, type defaults to claude', gone && gone.exists === false && gone.type === 'claude' && gone.abs === path.join(tmp, 'nowhere'), gone);

  WF.writeAgent(root, { id: 'long-0001', name: 'A very long agent name that goes past the limit', role: 'worker', folder: 'sub\\dir\\' });
  r = WF.read(root);
  const long = r.agents.find((a) => a.id === 'long-0001');
  check('name is cut to 28 characters, folder is POSIX-style', long && long.name === 'A very long agent name that' && long.name.length <= 28 && long.folder === 'sub/dir', long);

  check('writeAgent refuses a bad id', throws(() => WF.writeAgent(root, { id: 'Bad Id', name: 'x', role: 'worker', folder: '.' })));
  check('writeAgent refuses an id that climbs out', throws(() => WF.writeAgent(root, { id: '../x', name: 'x', role: 'worker', folder: '.' })));
  check('writeAgent refuses an unknown role', throws(() => WF.writeAgent(root, { id: 'ok-id', name: 'x', role: 'boss', folder: '.' })));

  // --- unchanged writes ------------------------------------------------------

  const agentPath = inDir('agents', 'tho-dep-k3f9.yml');
  const m1 = fs.statSync(agentPath).mtimeMs;
  await sleep(60);
  check('unchanged writeAgent returns false', WF.writeAgent(root, { ...here, abs: 'x', exists: true }) === false);
  check('unchanged writeAgent leaves mtime alone', fs.statSync(agentPath).mtimeMs === m1);
  check('changed writeAgent returns true', WF.writeAgent(root, { ...here, mode: 'plan' }) === true);
  check('changed writeAgent rewrote the file', bytes('agents', 'tho-dep-k3f9.yml').endsWith('folder: .\nmode: plan\n'));
  WF.writeAgent(root, here);

  const w1 = fs.statSync(inDir('workspace.yml')).mtimeMs;
  await sleep(60);
  check('unchanged writeWorkspace returns false', WF.writeWorkspace(root, { id: 'shop-ab12', name: 'Cửa hàng' }) === false);
  check('unchanged writeWorkspace leaves mtime alone', fs.statSync(inDir('workspace.yml')).mtimeMs === w1);
  check('changed writeWorkspace returns true', WF.writeWorkspace(root, { id: 'shop-ab12', name: 'Cửa hàng 2' }) === true);
  check('read sees the renamed workspace', WF.read(root).workspace.name === 'Cửa hàng 2');
  check('files never contain CR', !fs.readdirSync(inDir('agents')).some((f) => bytes('agents', f).includes('\r')) && !bytes('workspace.yml').includes('\r'));

  // --- bad files -------------------------------------------------------------

  fs.writeFileSync(inDir('agents', 'broken-01.yml'), 'id: broken-01\nname: [unclosed\n  role: : :\n');
  fs.writeFileSync(inDir('agents', 'other-name.yml'), 'id: not-this-file\nname: X\nrole: worker\nfolder: .\n');
  fs.writeFileSync(inDir('agents', 'norole-01.yml'), 'id: norole-01\nname: X\nfolder: .\n');
  fs.writeFileSync(inDir('agents', 'conflict-1.yml'), '<<<<<<< HEAD\nid: conflict-1\n=======\nid: conflict-1\n>>>>>>> theirs\n');
  fs.writeFileSync(inDir('agents', 'list-0001.yml'), '- a\n- b\n');
  fs.writeFileSync(inDir('agents', 'README.md'), 'not an agent\n');
  fs.writeFileSync(inDir('agents', 'hand-made.yml'), 'role: worker\r\nid: hand-made\r\nname: 42\r\nfolder: ..\\x\r\nextra: kept out\r\n');
  r = WF.read(root);
  const errorFor = (file) => r.errors.find((e) => e.startsWith('agents/' + file + ':'));
  check('a bad file does not hide the good ones', same(r.agents.map((a) => a.id), ['api-01zz', 'gone-0001', 'hand-made', 'long-0001', 'tho-dep-k3f9']), r.agents.map((a) => a.id));
  check('malformed YAML is skipped with an error', /invalid YAML/.test(errorFor('broken-01.yml') || ''), r.errors);
  check('an id that does not match the file name is skipped with an error', /does not match the file name/.test(errorFor('other-name.yml') || ''), r.errors);
  check('a missing role is skipped with an error', /role/.test(errorFor('norole-01.yml') || ''), r.errors);
  check('git conflict markers are named as such', /merge conflict/.test(errorFor('conflict-1.yml') || ''), r.errors);
  check('a file that is not a mapping is skipped with an error', !!errorFor('list-0001.yml'), r.errors);
  check('one error per bad file, none for other files', r.errors.length === 5, r.errors);
  check('skipped lists the ids of the unreadable files', same(r.skipped, ['broken-01', 'conflict-1', 'list-0001', 'norole-01', 'other-name']), r.skipped);
  const hand = r.agents.find((a) => a.id === 'hand-made');
  check('a hand-written file reads leniently (CRLF, any key order, number as name, backslashes)',
    hand && hand.name === '42' && hand.folder === '../x' && hand.exists === true && !('extra' in hand), hand);

  const wsGood = bytes('workspace.yml');
  fs.writeFileSync(inDir('workspace.yml'), 'version: 1\nid: [oops\n');
  r = WF.read(root);
  check('a broken workspace.yml: workspace is null, error says why, agents still read',
    r && r.workspace === null && r.agents.length === 5 && r.errors.some((e) => e.startsWith('workspace.yml:')), r && r.errors);
  fs.writeFileSync(inDir('workspace.yml'), 'version: 2\nid: shop-ab12\nname: Later\n');
  r = WF.read(root);
  check('a newer workspace.yml version is not read as ours', r.workspace === null && r.errors.some((e) => /unsupported version/.test(e)), r.errors);
  fs.writeFileSync(inDir('workspace.yml'), wsGood);

  // --- removeAgent -----------------------------------------------------------

  for (const f of ['broken-01.yml', 'other-name.yml', 'norole-01.yml', 'conflict-1.yml', 'list-0001.yml', 'README.md']) fs.unlinkSync(inDir('agents', f));
  check('removeAgent removes the file', WF.removeAgent(root, 'hand-made') === true && !fs.existsSync(inDir('agents', 'hand-made.yml')));
  check('removeAgent on a missing agent is false', WF.removeAgent(root, 'hand-made') === false);
  fs.writeFileSync(path.join(root, 'victim.yml'), 'keep me\n');
  check('removeAgent cannot reach outside agents/', WF.removeAgent(root, '../../victim') === false && fs.existsSync(path.join(root, 'victim.yml')));
  WF.removeAgent(root, 'gone-0001');
  WF.removeAgent(root, 'long-0001');
  r = WF.read(root);
  check('after removing: two agents, no errors', same(r.agents.map((a) => a.id), ['api-01zz', 'tho-dep-k3f9']) && r.errors.length === 0, r);

  // --- toRel / toAbs ---------------------------------------------------------

  const W = path.win32;
  const X = path.posix;
  check('win32: same folder is "."', WF.toRel('C:\\Work\\Repo', 'C:\\Work\\Repo\\', W) === '.');
  check('win32: sibling repo', WF.toRel('C:\\Work\\Repo', 'C:\\Work\\other-repo', W) === '../other-repo');
  check('win32: subfolder uses forward slashes', WF.toRel('C:\\Work\\Repo', 'C:\\Work\\Repo\\packages\\api', W) === 'packages/api');
  check('win32: drive letter case does not matter', WF.toRel('C:\\Work\\Repo', 'c:\\work\\repo\\Sub', W) === 'Sub');
  check('win32: another drive stays absolute, with forward slashes', WF.toRel('C:\\Work\\Repo', 'D:\\Else\\x', W) === 'D:/Else/x');
  check('win32: toAbs of "."', WF.toAbs('C:\\Work\\Repo', '.', W) === 'C:\\Work\\Repo');
  check('win32: toAbs of a relative path', WF.toAbs('C:\\Work\\Repo', '../other-repo', W) === 'C:\\Work\\other-repo');
  check('win32: toAbs returns an absolute input, normalised', WF.toAbs('C:\\Work\\Repo', 'D:/Else/x/', W) === 'D:\\Else\\x');
  check('win32: another drive round-trips', WF.toAbs('C:\\Work\\Repo', WF.toRel('C:\\Work\\Repo', 'D:\\Else\\x', W), W) === 'D:\\Else\\x');
  check('posix: same folder is "."', WF.toRel('/home/u/repo', '/home/u/repo/', X) === '.');
  check('posix: sibling repo', WF.toRel('/home/u/repo', '/home/u/other', X) === '../other');
  check('posix: subfolder', WF.toRel('/home/u/repo', '/home/u/repo/a/b', X) === 'a/b');
  check('posix: toAbs of a relative path', WF.toAbs('/home/u/repo', '../other', X) === '/home/u/other');
  check('posix: toAbs returns an absolute input, normalised', WF.toAbs('/home/u/repo', '/srv//x/', X) === '/srv/x');
  check('posix: an empty path means the root', WF.toAbs('/home/u/repo', '', X) === '/home/u/repo');

  const real = [root, path.join(root, 'sub', 'dir'), path.join(tmp, 'x'), tmp, path.parse(root).root, os.homedir()];
  const rels = real.map((p) => WF.toRel(root, p));
  check('real paths round-trip on this platform', real.every((p, i) => WF.toAbs(root, rels[i]) === path.resolve(p)), rels);
  check('real relative paths are POSIX-style', rels[0] === '.' && rels[1] === 'sub/dir' && rels[2] === '../x' && rels[3] === '..' && rels.every((s) => !s.includes('\\')), rels);

  // --- ids -------------------------------------------------------------------

  const id1 = WF.newAgentId('Thợ Đẹp');
  check('newAgentId folds Vietnamese to ASCII', /^tho-dep-[a-z0-9]{4}$/.test(id1), id1);
  check('newAgentId: punctuation and spaces become one hyphen', /^api-v2-team-[a-z0-9]{4}$/.test(WF.newAgentId('  API (v2) / Team!  ')), WF.newAgentId('  API (v2) / Team!  '));
  check('newAgentId: empty slug falls back to agent', /^agent-[a-z0-9]{4}$/.test(WF.newAgentId('日本')) && /^agent-[a-z0-9]{4}$/.test(WF.newAgentId('')));
  check('newWorkspaceId: slug of the name', /^duong-dai-[a-z0-9]{4}$/.test(WF.newWorkspaceId('Đường dài')), WF.newWorkspaceId('Đường dài'));
  check('newWorkspaceId: empty slug falls back to ws', /^ws-[a-z0-9]{4}$/.test(WF.newWorkspaceId('***')) && /^ws-[a-z0-9]{4}$/.test(WF.newWorkspaceId()));
  const longId = WF.newAgentId('x'.repeat(200));
  check('a long name still gives an id writeAgent accepts', /^[a-z0-9][a-z0-9-]{1,60}$/.test(longId), longId);
  check('ids are random', new Set(Array.from({ length: 20 }, () => WF.newAgentId('a'))).size > 1);

  // --- git -------------------------------------------------------------------

  const strip = WF.stripCredentials;
  check('stripCredentials removes user:token', strip('https://user:ghp_secret@github.com/x/y.git') === 'https://github.com/x/y.git');
  check('stripCredentials removes a bare token', strip('https://ghp_secret@github.com/x/y.git') === 'https://github.com/x/y.git');
  check('stripCredentials copes with an @ inside the password', strip('https://user:p@ss@host.example/x.git') === 'https://host.example/x.git');
  check('stripCredentials leaves a clean https URL alone', strip('https://github.com/x/y.git') === 'https://github.com/x/y.git');
  check('stripCredentials leaves an @ in the path alone', strip('https://host.example/team/repo@v2.git') === 'https://host.example/team/repo@v2.git');
  check('stripCredentials leaves ssh remotes alone', strip('git@github.com:x/y.git') === 'git@github.com:x/y.git' && strip('ssh://git@github.com/x/y.git') === 'ssh://git@github.com/x/y.git');
  check('stripCredentials of nothing is empty', strip('') === '' && strip(null) === '' && strip(undefined) === '');

  const keyOf = (dir) => {
    let key = fs.realpathSync.native(dir).split(path.sep).join('/').replace(/\/+$/, '');
    if (process.platform === 'win32' || process.platform === 'darwin') key = key.toLowerCase();
    return key;
  };
  const plain = path.join(tmp, 'plain', 'Inner');
  fs.mkdirSync(plain, { recursive: true });
  check('gitRoot of a folder outside any repo is null', (await WF.gitRoot(plain)) === null);
  check('gitRemote of a folder outside any repo is null', (await WF.gitRemote(plain)) === null);
  check('gitRoot of a missing folder is null', (await WF.gitRoot(path.join(tmp, 'missing'))) === null);
  const plainKey = await WF.folderKey(plain);
  check('folderKey of a plain folder is its real path, normalised', plainKey === keyOf(plain) && !plainKey.includes('\\') && !plainKey.endsWith('/'), plainKey);
  check('folderKey ignores a trailing separator', (await WF.folderKey(plain + path.sep)) === plainKey);
  check('folderKey sees through "." and ".."', (await WF.folderKey(path.join(plain, '..', 'Inner', '.'))) === plainKey);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    check('folderKey ignores letter case here', (await WF.folderKey(plain.toUpperCase())) === plainKey && plainKey === plainKey.toLowerCase(), plainKey);
  } else {
    check('folderKey keeps letter case here', plainKey.endsWith('/plain/Inner'), plainKey);
  }
  const missingKey = await WF.folderKey(path.join(tmp, 'missing', 'deeper'));
  check('folderKey of a missing folder falls back to the resolved path', missingKey.endsWith('/missing/deeper') && !missingKey.includes('\\'), missingKey);

  let hasGit = true;
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    hasGit = false;
  }
  if (hasGit) {
    const repo = path.join(tmp, 'gitrepo');
    const deep = path.join(repo, 'packages', 'api');
    fs.mkdirSync(deep, { recursive: true });
    execFileSync('git', ['init', '-q', repo], { stdio: 'ignore' });
    const top = await WF.gitRoot(deep);
    check('gitRoot of a subfolder is the repo root', top !== null && keyOf(top) === keyOf(repo), top);
    check('folderKey of a subfolder resolves to the repo root', (await WF.folderKey(deep)) === keyOf(repo), await WF.folderKey(deep));
    check('folderKey of the repo root is the same key', (await WF.folderKey(repo)) === (await WF.folderKey(deep)));
    check('a repo and a plain folder have different keys', (await WF.folderKey(repo)) !== plainKey);
    check('gitRemote without an origin is null', (await WF.gitRemote(deep)) === null);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://user:token@example.com/team/repo.git'], { stdio: 'ignore' });
    check('gitRemote returns the origin without credentials', (await WF.gitRemote(deep)) === 'https://example.com/team/repo.git', await WF.gitRemote(deep));
  } else {
    skip('gitRoot / gitRemote / folderKey inside a repo', 'git is not installed');
  }

  // --- watch -----------------------------------------------------------------

  let fired = 0;
  let args = -1;
  const watcher = WF.watch(root, (...a) => {
    fired++;
    args = a.length;
  });
  await sleep(700); // let anything from the setup above drain first
  fired = 0;
  WF.writeAgent(root, { ...here, name: 'Thợ Một' });
  WF.writeAgent(root, { ...there, name: 'API hai' });
  await sleep(1300);
  check('watch fires once after a burst of two writes', fired === 1, fired);
  check('onChange gets no arguments', args === 0, args);
  check('unchanged writes do not wake the watcher', WF.writeAgent(root, { ...here, name: 'Thợ Một' }) === false && (await sleep(900), fired === 1), fired);
  fs.writeFileSync(inDir('agents', 'scratch.yml.tmp'), 'half-written\n');
  await sleep(900);
  check('a .tmp file does not wake the watcher', fired === 1, fired);
  fs.unlinkSync(inDir('agents', 'scratch.yml.tmp'));
  await sleep(900);
  fired = 0;
  fs.writeFileSync(inDir('agents', 'outside-01.yml'), 'id: outside-01\nname: Outside\nrole: worker\nfolder: .\n');
  await sleep(1300);
  check('watch sees a file written by another program', fired === 1, fired);
  watcher.close();
  fired = 0;
  WF.writeAgent(root, { ...here, name: 'Thợ Ba' });
  WF.removeAgent(root, 'outside-01');
  await sleep(1000);
  check('watch does not fire after close()', fired === 0, fired);

  // The fallback: no OS watcher, only the signature poll.
  let polled = 0;
  const poller = WF.watch(root, () => polled++, { usePolling: true, pollMs: 100, debounceMs: 100 });
  await sleep(350);
  check('polling does not fire when nothing changed', polled === 0, polled);
  WF.writeAgent(root, { ...here, name: 'Thợ Bốn' });
  WF.writeAgent(root, { ...there, name: 'API năm' });
  await sleep(700);
  check('polling fires once for a burst', polled === 1, polled);
  WF.removeAgent(root, 'api-01zz');
  await sleep(700);
  check('polling sees a removed file', polled === 2, polled);
  poller.close();
  polled = 0;
  WF.writeAgent(root, there);
  await sleep(500);
  check('polling stops on close()', polled === 0, polled);

  // The folder disappears and comes back (git switching branches): the
  // watcher has to notice, survive, and keep reporting afterwards. Raw OS
  // events are counted too: on Windows a watcher left on a deleted folder
  // fires hundreds of thousands of events a second until it is closed.
  const root2 = path.join(tmp, 'repo2');
  fs.mkdirSync(root2);
  const realWatch = fs.watch;
  let raw = 0;
  fs.watch = (target, options, listener) => realWatch(target, options, (...a) => {
    raw++;
    listener(...a);
  });
  let seen = 0;
  let late = null;
  try {
    late = WF.watch(root2, () => seen++, { pollMs: 150 });
    await sleep(400);
    check('watching a folder that is not linked yet is quiet', seen === 0, seen);
    WF.scaffold(root2, { id: 'late-0001', name: 'Late', files: {} });
    await sleep(1200);
    check('watch notices the folder being created', seen >= 1, seen);
    seen = 0;
    WF.writeAgent(root2, { id: 'one-0001', name: 'One', role: 'worker', folder: '.' });
    await sleep(1000);
    check('watch reports changes once the folder exists', seen === 1, seen);
    seen = 0;
    raw = 0;
    fs.rmSync(path.join(root2, WF.DIR), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    await sleep(1500);
    check('watch notices the folder being deleted', seen === 1, seen);
    check('a watcher on a deleted folder is dropped, not left spinning', raw < 5000, raw);
    check('read is null again while the folder is gone', WF.read(root2) === null);
    WF.scaffold(root2, { id: 'late-0001', name: 'Late', files: {} });
    WF.writeAgent(root2, { id: 'one-0001', name: 'One', role: 'worker', folder: '.' });
    await sleep(1200);
    check('watch notices the folder coming back', seen >= 2, seen);
    seen = 0;
    WF.writeAgent(root2, { id: 'two-0001', name: 'Two', role: 'worker', folder: '.' });
    await sleep(1000);
    check('watch keeps working after the folder was deleted and recreated', seen === 1, seen);

    // Deleted and recreated at once, before the watcher gets a turn.
    seen = 0;
    raw = 0;
    fs.rmSync(path.join(root2, WF.DIR), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    WF.scaffold(root2, { id: 'late-0001', name: 'Late', files: {} });
    await sleep(1500);
    check('watch notices a folder replaced in one go', seen >= 1, seen);
    check('a watcher on a replaced folder is dropped too', raw < 5000, raw);
    seen = 0;
    WF.writeAgent(root2, { id: 'four-0001', name: 'Four', role: 'worker', folder: '.' });
    await sleep(1000);
    check('watch keeps working after the folder was replaced', seen === 1, seen);

    late.close();
    seen = 0;
    raw = 0;
    WF.writeAgent(root2, { id: 'three-01', name: 'Three', role: 'worker', folder: '.' });
    await sleep(700);
    check('the recovered watcher also stops on close()', seen === 0 && raw === 0, [seen, raw]);
  } finally {
    if (late) late.close();
    fs.watch = realWatch;
  }

  // --- reconcile -------------------------------------------------------------

  const agent = (id, over = {}) => ({ id, name: id.toUpperCase(), role: 'worker', type: 'claude', folder: '.', remote: '', mode: '', ...over });
  const empty = (x) => x.addLocal.length + x.removeLocal.length + x.updateLocal.length + x.writeFiles.length + x.removeFiles.length + x.conflicts.length === 0;
  const freeze = (v) => {
    if (v && typeof v === 'object') {
      Object.values(v).forEach(freeze);
      Object.freeze(v);
    }
    return v;
  };

  check('snapshotOf keeps the six fields only', same(snapshotOf({ ...agent('a', { remote: 'r', mode: 'auto' }), abs: '/x', exists: true, running: true }),
    { name: 'A', role: 'worker', type: 'claude', folder: '.', remote: 'r', mode: 'auto' }));
  check('snapshotOf turns a missing remote/mode into ""', same(snapshotOf({ id: 'a', name: 'A', role: 'worker', type: 'claude', folder: '.' }),
    { name: 'A', role: 'worker', type: 'claude', folder: '.', remote: '', mode: '' }));

  let x = reconcile({ local: [], files: [], base: {} });
  check('nothing anywhere: nothing to do', empty(x) && same(x.base, {}), x);

  x = reconcile({ local: [{ ...agent('a'), running: true }], files: [], base: {} });
  check('only local, not in base: write the file', same(x.writeFiles, [agent('a')]) && x.addLocal.length + x.removeLocal.length + x.updateLocal.length + x.removeFiles.length + x.conflicts.length === 0, x);
  check('only local, not in base: joins the base', same(x.base, { a: snapshotOf(agent('a')) }), x.base);

  const onDisk = { ...agent('b', { folder: '../x' }), abs: '/tmp/x', exists: true };
  x = reconcile({ local: [], files: [onDisk], base: {} });
  check('only on disk, not in base: add it locally', same(x.addLocal, [onDisk]) && x.addLocal[0] !== onDisk && x.writeFiles.length + x.removeLocal.length + x.updateLocal.length + x.removeFiles.length + x.conflicts.length === 0, x);
  check('only on disk, not in base: joins the base', same(x.base, { b: snapshotOf(onDisk) }), x.base);

  x = reconcile({ local: [], files: [], base: { c: snapshotOf(agent('c')) } });
  check('in base, missing on both sides: dropped from the base', empty(x) && same(x.base, {}), x);

  x = reconcile({
    local: [{ ...agent('d'), running: true }, { ...agent('e'), running: false }, agent('f')],
    files: [],
    base: { d: snapshotOf(agent('d')), e: snapshotOf(agent('e')), f: snapshotOf(agent('f')) },
  });
  check('in base, gone from disk, still local: remove locally, with the running flag',
    same(x.removeLocal, [{ id: 'd', running: true }, { id: 'e', running: false }, { id: 'f', running: false }]) && x.writeFiles.length === 0 && same(x.base, {}), x);

  x = reconcile({ local: [], files: [agent('g')], base: { g: snapshotOf(agent('g')) } });
  check('in base and on disk, gone locally: remove the file', same(x.removeFiles, ['g']) && x.addLocal.length === 0 && same(x.base, {}), x);

  x = reconcile({ local: [agent('h')], files: [agent('h', { name: 'Renamed', mode: 'auto' })], base: { h: snapshotOf(agent('h')) } });
  check('only the disk changed: patch local with just those fields',
    same(x.updateLocal, [{ id: 'h', patch: { name: 'Renamed', mode: 'auto' } }]) && x.writeFiles.length === 0 && x.conflicts.length === 0, x);
  check('only the disk changed: base takes the disk values', same(x.base, { h: snapshotOf(agent('h', { name: 'Renamed', mode: 'auto' })) }), x.base);

  x = reconcile({ local: [{ ...agent('i', { folder: '../x' }), running: true }], files: [agent('i')], base: { i: snapshotOf(agent('i')) } });
  check('only local changed: write the whole agent with local values',
    same(x.writeFiles, [agent('i', { folder: '../x' })]) && x.updateLocal.length === 0 && x.conflicts.length === 0, x);
  check('only local changed: base takes the local values', same(x.base, { i: snapshotOf(agent('i', { folder: '../x' })) }), x.base);

  x = reconcile({ local: [agent('j', { name: 'Mine' })], files: [agent('j', { name: 'Theirs' })], base: { j: snapshotOf(agent('j')) } });
  check('both changed the same field differently: disk wins and it is a conflict',
    same(x.updateLocal, [{ id: 'j', patch: { name: 'Theirs' } }]) && same(x.conflicts, [{ id: 'j', fields: ['name'] }]) && x.writeFiles.length === 0, x);
  check('conflict: base takes the disk value', x.base.j.name === 'Theirs', x.base);

  x = reconcile({ local: [agent('k', { name: 'Same' })], files: [agent('k', { name: 'Same' })], base: { k: snapshotOf(agent('k')) } });
  check('both changed a field to the same value: nothing to do, base follows', empty(x) && x.base.k.name === 'Same', x);

  x = reconcile({ local: [agent('l', { name: 'Mine', mode: 'plan' })], files: [agent('l', { name: 'Theirs', mode: 'plan' })], base: {} });
  check('no base entry, both sides present: disk wins, no conflict',
    same(x.updateLocal, [{ id: 'l', patch: { name: 'Theirs' } }]) && x.conflicts.length === 0 && x.writeFiles.length === 0 && x.addLocal.length === 0, x);
  check('no base entry: base is created from the merged values', same(x.base, { l: snapshotOf(agent('l', { name: 'Theirs', mode: 'plan' })) }), x.base);

  x = reconcile({ local: [agent('m')], files: [agent('m')], base: {} });
  check('no base entry, identical on both sides: just adopt it', empty(x) && same(x.base, { m: snapshotOf(agent('m')) }), x);

  x = reconcile({
    local: [agent('n', { name: 'Mine', role: 'manager' })],
    files: [agent('n', { name: 'Theirs', mode: 'auto' })],
    base: { n: snapshotOf(agent('n')) },
  });
  const mergedN = agent('n', { name: 'Theirs', role: 'manager', mode: 'auto' });
  check('mixed edits: disk fields go local, local fields go to disk, the clash is reported',
    same(x.updateLocal, [{ id: 'n', patch: { name: 'Theirs', mode: 'auto' } }]) && same(x.writeFiles, [mergedN]) && same(x.conflicts, [{ id: 'n', fields: ['name'] }]), x);
  check('mixed edits: base is the merged agent', same(x.base, { n: snapshotOf(mergedN) }), x.base);

  x = reconcile({
    local: [{ id: 'o', name: 'O', role: 'worker', type: 'claude', folder: '.' }],
    files: [{ id: 'o', name: 'O', role: 'worker', type: 'claude', folder: '.', remote: '', mode: '' }],
    base: { o: { name: 'O', role: 'worker', type: 'claude', folder: '.' } },
  });
  check('a missing remote/mode equals an empty one', empty(x), x);

  // Everything at once, on frozen inputs: any write to them would throw.
  const local = freeze([
    { ...agent('new-here'), running: true },
    { ...agent('removed-there'), running: true },
    { ...agent('disk-edit'), running: false },
    { ...agent('local-edit', { mode: 'auto' }), running: false },
    { ...agent('clash', { name: 'Mine' }), running: true },
    { ...agent('same'), running: false },
    { ...agent('unreadable'), running: true },
  ]);
  const files = freeze([
    { ...agent('clash', { name: 'Theirs' }), abs: '/r', exists: true },
    { ...agent('disk-edit', { folder: '../x' }), abs: '/x', exists: true },
    { ...agent('local-edit'), abs: '/r', exists: true },
    { ...agent('new-there'), abs: '/r', exists: true },
    { ...agent('removed-here'), abs: '/r', exists: true },
    { ...agent('same'), abs: '/r', exists: true },
  ]);
  const base = freeze(Object.fromEntries(
    ['removed-there', 'disk-edit', 'local-edit', 'clash', 'same', 'removed-here', 'dropped-both', 'unreadable'].map((id) => [id, snapshotOf(agent(id))])));
  const before = JSON.stringify({ local, files, base });
  let all = null;
  try {
    all = reconcile({ local, files, base, skip: ['unreadable'] });
  } catch (err) {
    check('reconcile runs on frozen inputs', false, String(err));
  }
  check('reconcile does not change its inputs', all !== null && JSON.stringify({ local, files, base }) === before);
  check('all rules together: addLocal', same(all.addLocal.map((a) => a.id), ['new-there']), all.addLocal);
  check('all rules together: removeLocal', same(all.removeLocal, [{ id: 'removed-there', running: true }]), all.removeLocal);
  check('all rules together: updateLocal', same(all.updateLocal, [{ id: 'disk-edit', patch: { folder: '../x' } }, { id: 'clash', patch: { name: 'Theirs' } }]), all.updateLocal);
  check('all rules together: writeFiles', same(all.writeFiles, [agent('new-here'), agent('local-edit', { mode: 'auto' })]), all.writeFiles);
  check('all rules together: removeFiles', same(all.removeFiles, ['removed-here']), all.removeFiles);
  check('all rules together: conflicts', same(all.conflicts, [{ id: 'clash', fields: ['name'] }]), all.conflicts);
  check('a skipped (unreadable) agent is left alone and stays in the base',
    !all.removeLocal.some((a) => a.id === 'unreadable') && same(all.base.unreadable, snapshotOf(agent('unreadable'))), all);
  check('without skip the same agent would be removed', reconcile({ local, files, base }).removeLocal.some((a) => a.id === 'unreadable'));

  // Apply the actions the way the app would, then compare with the new base.
  let L = local.filter((a) => a.id !== 'unreadable').map((a) => ({ ...a }));
  let F = files.map((a) => ({ ...a }));
  for (const a of all.addLocal) L.push({ id: a.id, ...snapshotOf(a), running: false });
  L = L.filter((a) => !all.removeLocal.some((gone2) => gone2.id === a.id));
  for (const u of all.updateLocal) Object.assign(L.find((a) => a.id === u.id), u.patch);
  for (const w of all.writeFiles) F = [...F.filter((a) => a.id !== w.id), { ...w }];
  F = F.filter((a) => !all.removeFiles.includes(a.id));
  const ids = (list) => list.map((a) => a.id).sort();
  const baseNoSkip = Object.fromEntries(Object.entries(all.base).filter(([id]) => id !== 'unreadable'));
  check('after applying, both sides hold the same agents', same(ids(L), ids(F)) && same(ids(L), ['clash', 'disk-edit', 'local-edit', 'new-here', 'new-there', 'same']), [ids(L), ids(F)]);
  check('the new base has exactly those ids', same(Object.keys(baseNoSkip).sort(), ids(L)), Object.keys(all.base));
  check('the new base has the merged values', L.every((a) => same(all.base[a.id], snapshotOf(a))) && F.every((a) => same(all.base[a.id], snapshotOf(a))), all.base);
  const second = reconcile({ local: L, files: F, base: baseNoSkip });
  check('a second pass has nothing left to do', empty(second) && same(second.base, baseNoSkip), second);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

check('the temp folder is deleted', !fs.existsSync(tmp));
console.log(failures
  ? `\nWORKSPACE-FILES: ${failures} FAILURE(S)`
  : `\nWORKSPACE-FILES: ALL PASSED${skips ? ` (${skips} skipped)` : ''}`);
process.exit(failures ? 1 : 0);
