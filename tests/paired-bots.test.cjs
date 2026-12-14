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
  const f = { bot, tab, hosts: [host, other], allowed: true, writes: [], focus: folder, ...options };
  const api = {
    list: async () => f.hosts,
    mascot: id => 'builtin:' + id,
    client: id => ({
      async call(method, params) {
        if (id === f.offline) throw Error('private');
        const _meta = { runtimeId: f.runtime || host.runtimeId };
        if (method === 'bots.list') return { _meta, result: { bots: [bot] } };
        if (method === 'worktree.ps') return { _meta, result: { worktrees: [home, { ...home, botHome: false }] } };
        assert.equal(method, 'bots.avatar.read');
        assert.deepEqual(params, { botId: bot.id });
        if (f.rotate) bot.avatarRevision++;
        return { _meta, result: { png } };
      }
    })
  };
  f.read = async (method, args) => {
    if (method === 'layout.getRemoteSnapshots') return { snapshots: { [host.id]: view, [other.id]: view } };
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
  return f;
}

test('local first, offline host isolated, only Bot metadata reaches the panel', async () => {
  const { rows, warnings } = await fixture({ offline: other.id });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].remoteLabel, '[Laptop] Helper');
  assert.equal(rows[0].title, 'Topic');
  assert.match(warnings[0], /^PC: offline/);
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
  f.focus = 'wrong';
  assert.equal((await f.paired.open(b, f.read)).exact, false);
  f.focus = folder;
  f.tab.sessionId = uid(7);
  assert.equal((await f.paired.open(b, f.read)).exact, false);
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
