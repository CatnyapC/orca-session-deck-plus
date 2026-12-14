'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPairedBots } = require('../src/plus/paired-bots.cjs');
const { statusOf, currentId } = require('../src/plus/local-runtime.cjs');

const uid = n => 'abcdefff-1111-2222-3333-44444444444' + n;
const host = { id: uid(1), name: 'Laptop', runtimeId: uid(2), pairingRevision: 1 };
const other = { ...host, id: uid(3), name: 'PC' };
const sid = uid(4), folder = 'folder:' + uid(5), tabId = 'agent-session:' + sid;
const agent = { paneKey: 'structured-agent-session-' + sid + ':pane', orcaSessionId: sid, state: 'done', prompt: 'private' };
const home = { botHome: true, bot: 'Helper', hostId: 'local', worktreeId: folder, agents: [agent] };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

async function fixture(options = {}) {
  const bot = { name: home.bot, id: uid(6), folderWorkspaceId: uid(5), hostId: 'local', avatar: options.avatar || 'upload:icon', avatarRevision: 1 };
  const tab = { id: tabId, sessionId: sid, type: 'agent-session', title: 'Topic', isActive: true };
  const view = { workspaces: { [folder]: { worktree: folder, tabs: [tab], activeTabId: tabId } } };
  const f = { bot, tab, view, home, hosts: [host, other], allowed: true, writes: [], focus: folder, ...options };
  const api = {
    list: async () => f.hosts,
    mascot: id => 'builtin:' + id,
    client: id => ({
      async call(method, params) {
        if (id === f.offline) throw Error('private');
        const _meta = { runtimeId: f.runtime || host.runtimeId };
        if (method === 'bots.list') return { _meta, result: { bots: [bot] } };
        if (method === 'worktree.ps') return { _meta, result: { worktrees: [f.home, { ...home, botHome: false }] } };
        assert.equal(method, 'bots.avatar.read');
        assert.deepEqual(params, { botId: bot.id });
        if (f.rotate) bot.avatarRevision++;
        return { _meta, result: { png } };
      }
    })
  };
  f.read = async (method, args) => {
    if (method === 'layout.getRemoteSnapshots') return { snapshots: { [host.id]: view, [other.id]: view } };
    if (method === 'window.list') {
      const hostId = f.windowHost ?? f.writes.at(-1)?.[1].executionHostId ?? 'runtime:' + host.id;
      const view = { activeWorkspace: { hostId, workspaceKey: folder } };
      const w = { live: true, focused: true, kind: 'main', view };
      return { windows: f.ambiguous ? [w, { ...w, focused: false }] : [w] };
    }
    f.writes.push([method, args]);
    return { reveal: { ...args, navigated: true } };
  };
  f.paired = createPairedBots({ api, statusOf, currentId, authorize: async () => f.allowed,
    pause: async () => {}, focused: async () => f.focus });
  const inventory = () => {
    const data = { sessions: [{ id: 'local' }], warnings: [], coverage: { botRows: 0, agentRows: 0, botHomes: 0, workspaces: 1, unreadUnknown: 0 } };
    f.paired.merge(data, f.read);
    return data;
  };
  assert.deepEqual(inventory().sessions, [{ id: 'local' }]);
  await new Promise(resolve => setImmediate(resolve));
  const data = inventory();
  f.rows = data.sessions.slice(1);
  f.warnings = data.warnings;
  f.offlineDevices = data.offlineDevices;
  return f;
}

test('local first, offline host isolated, only Bot metadata reaches the panel', async () => {
  const { rows, warnings, offlineDevices } = await fixture({ offline: other.id });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].remoteLabel, '[Laptop] Helper');
  assert.equal(rows[0].title, 'Topic');
  assert.deepEqual(offlineDevices, ['PC']);
  assert.deepEqual(warnings, []);
  assert.ok(!JSON.stringify({ rows, warnings }).includes('private'));
});

test('same IDs on two hosts stay distinct, reveal and verify the requested tab only', async () => {
  const f = await fixture();
  const [a, b] = f.rows;
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.botAvatarKey, b.botAvatarKey);
  assert.equal(await f.paired.active(folder, f.rows, f.read), null);
  assert.equal(await f.paired.active(folder, [a], f.read), a.id);
  assert.equal((await f.paired.open(b, f.read)).exact, true);
  assert.deepEqual(f.writes, [['terminal.reveal', { executionHostId: 'runtime:' + other.id, worktreeId: folder, tabId }]]);
  f.ambiguous = true;
  assert.equal((await f.paired.open(b, f.read)).exact, false);
  assert.equal(f.writes.length, 1);
  f.ambiguous = false;
  f.windowHost = a.hostId;
  assert.equal((await f.paired.open(b, f.read)).exact, false);
  f.windowHost = b.hostId;
  f.focus = 'wrong';
  assert.equal((await f.paired.open(b, f.read)).exact, false);
  f.focus = folder;
  f.tab.sessionId = uid(7);
  assert.equal((await f.paired.open(b, f.read)).exact, false);
});

test('a stale active tab cannot confirm a click or highlight a multi-chat Bot', async () => {
  const f = await fixture();
  const [row] = f.rows;
  const second = { ...agent, orcaSessionId: uid(8), paneKey: 'structured-agent-session-' + uid(8) + ':pane' };
  // The desktop still reports one tab even though another chat opened before the click.
  f.home = { ...home, agents: [agent, second] };
  const result = await f.paired.open(row, f.read);
  assert.equal(result.ok, false);
  assert.equal(result.exact, false);
  assert.match(result.message, /sidebar.*Topic/);
  assert.deepEqual(f.writes, [['terminal.reveal', { executionHostId: 'runtime:' + host.id, worktreeId: folder, tabId }]]);
  const multi = await fixture({ home: f.home });
  assert.equal(await multi.paired.active(folder, [multi.rows[0]], multi.read), null);
  // Conversely the live inventory may omit another open tab.
  f.home = home;
  f.view.workspaces[folder].tabs.push({ id: 'other', type: 'terminal' });
  assert.equal(await f.paired.active(folder, [row], f.read), null);
  assert.equal((await f.paired.open(row, f.read)).exact, false);
});

test('stale pairing, runtime, workspace, permissions or cancellation prevent navigation', async () => {
  const f = await fixture(), row = f.rows[0];
  assert.equal((await f.paired.open(row, f.read, AbortSignal.abort())).ok, false);
  for (const change of [{ hosts: [] }, { hosts: [{ ...host, pairingRevision: 2 }] }, { runtime: uid(7) }, { allowed: false }]) {
    const stale = await fixture();
    Object.assign(stale, change);
    assert.equal((await stale.paired.open(row, stale.read)).ok, false);
    assert.deepEqual(stale.writes, []);
  }
  f.bot.folderWorkspaceId = uid(7);
  assert.equal((await f.paired.open(row, f.read)).ok, false);
  assert.deepEqual(f.writes, []);
});

test('portrait bytes require matching owner, revision and pairing', async () => {
  const builtin = await fixture({ avatar: 'mascot:A1' });
  assert.equal(await builtin.paired.avatar(builtin.rows[0]), 'builtin:A1');
  const bad = await fixture({ avatar: 'mascot:../A1' });
  assert.equal(bad.rows[0].botAvatarKey, null);
  const f = await fixture();
  assert.equal(await f.paired.avatar(f.rows[0]), 'data:image/png;base64,' + png);
  f.rotate = true;
  assert.equal(await f.paired.avatar(f.rows[1]), null);
  assert.equal(await f.paired.avatar(f.rows[0]), null);
  f.hosts = [];
  assert.equal(await f.paired.avatar(f.rows[0]), null);
});

test('Windows uses only the paired client bundled beside Orca.exe', async () => {
  const path = require('node:path').win32;
  const root = 'C:\\Program Files\\Orca\\resources\\app.asar.unpacked\\out';
  const store = path.join(root, 'shared/remote-runtime/host-store/runtime-environment-store');
  const module = { exports: {} }, files = [];
  const deps = {
    "./bot-avatar.cjs": require("../src/plus/bot-avatar.cjs"),
    'node:path': path,
    './metadata.cjs': { safePath: file => files.push(file), uuid: () => true },
    [store + '-execution.js']: { environmentStoreRunsInline: () => true },
    [store + '.js']: { listEnvironments: async () => [] },
    [path.join(root, 'cli/runtime/client.js')]: { RuntimeClient: class {} },
  };
  const source = require('node:fs').readFileSync(require.resolve('../src/plus/paired-bots.cjs'), 'utf8');
  require('node:vm').runInNewContext(source, {
    module, AbortController, require: name => deps[name] || require(name),
    process: { platform: 'win32', execPath: 'C:\\Program Files\\Orca\\Orca.exe', env: {} }
  });
  const paired = module.exports.createPairedBots({ authorize: async () => true });
  paired.merge({ warnings: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(files, [store + '-execution.js', store + '.js', path.join(root, 'cli/runtime/client.js')]);
});

test('disabled inventory performs no paired work and discards a late response across re-enable', async () => {
  let calls = 0, changes = 0, release;
  const blocked = new Promise(resolve => { release = resolve; });
  const api = { list: async () => ++calls === 1 ? blocked : [], client() { calls++; } };
  const runtime = require('../src/plus/local-runtime.cjs').createLocalRuntime(async () => ({
    metadata: { runtimeId: uid(9) },
    read: async method => {
      if (method === 'layout.getRemoteSnapshots') calls++;
      return { worktrees: [], snapshots: [], bots: [] };
    }
  }), { api, authorize: async () => true });
  const changed = () => changes++;
  const check = async () => {
    const data = await runtime.inventory();
    assert.deepEqual(data.sessions, []);
    assert.equal(data.offlineDevices, undefined);
    await new Promise(resolve => setImmediate(resolve));
  };
  await check();
  assert.equal(calls, 0);
  runtime.setPaired(true, changed);
  await check();
  runtime.setPaired(false, changed);
  await check();
  assert.equal(await runtime.avatar({ hostId: 'runtime:' + host.id }), null);
  assert.equal(calls, 1);
  runtime.setPaired(true, changed);
  await check();
  release([host]);
  await check();
  assert.equal(calls, 2);
  assert.equal(changes, 0);
});

test('disposing during active-window read prevents a later layout lookup', async () => {
  const f = await fixture();
  const calls = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const request = f.paired.active(folder, [f.rows[0]], async (method, ...args) => {
    calls.push(method);
    await gate;
    return f.read(method, ...args);
  });
  f.paired.dispose();
  release();
  await assert.rejects(request, { name: 'AbortError' });
  assert.deepEqual(calls, ['window.list']);
});

test('never confirm an exact selection if the remote Bot changes while revealing', async () => {
  for (const agents of [[], [agent, { ...agent, orcaSessionId: uid(8), paneKey: 'structured-agent-session-' + uid(8) + ':pane' }]]) {
    const f = await fixture();
    const result = await f.paired.open(f.rows[0], async (method, ...args) => {
      const value = await f.read(method, ...args);
      if (method === 'terminal.reveal') f.home = { ...home, agents };
      return value;
    });
    assert.equal(result.exact, false);
    assert.equal(f.writes.length, 1);
  }
});
