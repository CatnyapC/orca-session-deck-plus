'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocalRuntime } = require('../src/plus/local-runtime.cjs');

// Independent clocks: host focus, per-host ps rows and active tab publication.
// No provider, local profile or desktop window is involved.
async function navigate(mode) {
  const uid = n => 'abcdefff-1111-2222-3333-44444444444' + n;
  const remote = 'folder:' + uid(1);
  const host = { id: uid(2), name: 'Laptop', runtimeId: uid(3), pairingRevision: 1 };
  const paired = ['paired', 'ambiguous', 'transient', 'colliding', 'swapped', 'revoked', 'cache-only', 'unfocused'].includes(mode);
  const folder = ['folder', 'colliding', 'disabled-collision', 'turned-off-collision'].includes(mode);
  const id = ['colliding', 'disabled-collision', 'turned-off-collision'].includes(mode) ? remote : folder ? 'folder:sample' : 'work-b';
  const selector = folder ? id : 'identity:b';
  const workspace = (worktreeId, key) => ({
    worktreeId, hostId: 'local', displayName: 'Sample', identity: { key }, agents: [],
    worktreeInstanceId: 'original', isActive: true,
  });
  const target = workspace(id, 'b');
  const origin = workspace('work-a', 'a');
  const tab = sessionId => ({ id: `tab-${sessionId}`, sessionId, title: 'Example Chat',
    type: 'agent-session', agent: 'opencode2', leafId: 'leaf' });
  let clock = 0, requested = false, activated = false;
  const effects = [], controller = new AbortController();
  const snapshot = () => ({
    worktree: id, tabs: [tab('second'), tab('third')],
    activeTabId: activated && clock >= 7500 ? 'tab-second' : 'tab-third',
  });
  const runtime = createLocalRuntime(async () => ({ metadata: { runtimeId: 'test' }, read: async (method, params) => {
    switch (method) {
      case 'worktree.ps': return { worktrees: [mode === 'local-folder-to-git' ? workspace(remote, 'a') : origin, { ...target,
        worktreeInstanceId: requested && mode === 'replaced' ? 'replacement' : 'original' },
        { worktreeId: 'other', hostId: 'remote', isActive: true, agents: [] }] };
      case 'session.tabs.listAll': return { snapshots: [snapshot(), { worktree: mode === 'local-folder-to-git' ? remote : 'work-a', tabs: [tab('first')] }] };
      case 'agentActivity.orchestration': case 'agentActivity.marks': return {};
      case 'layout.getRemoteSnapshots': {
        const view = { workspaces: { [remote]: { worktree: remote } } };
        return { snapshots: mode === 'cache-only' ? { [host.id]: view } : {} };
      }
      case 'window.list': {
        // The window can lag behind the plugin context in either direction.
        if (mode === 'transient' && clock < 500) return { windows: [] };
        if (mode === 'folder') throw Error('Legacy host has no window.list');
        const activeWorkspace = requested && clock >= 7500
          ? { hostId: 'local', workspaceKey: folder ? id : 'worktree:' + id }
          : mode === 'local-folder-to-git' ? { hostId: 'local', workspaceKey: remote }
            : { hostId: 'runtime:' + (mode === 'swapped' ? uid(8) : host.id), workspaceKey: remote };
        const w = { kind: 'main', live: true, focused: mode !== 'unfocused', view: { activeWorkspace } };
        return { windows: mode === 'ambiguous' ? [w, { ...w, focused: false }] : [w] };
      }
      case 'bots.list': return { bots: [] };
      case 'session.tabs.list': {
        assert.equal(params.worktree, selector);
        const view = snapshot();
        if (requested && mode === 'closed') view.tabs.shift();
        if (requested && mode === 'duplicate') view.tabs.push({ ...tab('fourth'), id: 'tab-second' });
        return view;
      }
      case 'worktree.activate':
        assert.deepEqual(params, { worktree: selector, navigation: 'host' });
        requested = true;
        effects.push('switch');
        return { activated: true, worktreeId: mode === 'wrong' ? 'work-a' : id,
          hostWindow: mode === 'unavailable' ? 'none' : 'requested' };
      case 'session.tabs.activate':
        assert.ok(clock >= 7000);
        assert.deepEqual(params, { worktree: selector, tabId: 'tab-second', navigation: 'host', intent: 'user' });
        activated = true;
        effects.push('activate');
        return snapshot();
      default: effects.push(method); throw Error(method);
    }
  }}), {
    authorize: async () => true,
    api: {
      list: async () => [host],
      client: () => ({ async call(method) {
        const bot = { id: uid(4), name: 'Bot', folderWorkspaceId: uid(1), hostId: 'local' };
        const agents = [{ orcaSessionId: uid(5), paneKey: 'structured-agent-session-' + uid(5) + ':p' }];
        const home = { hostId: 'local', worktreeId: remote, botHome: true, bot: bot.name, agents };
        const result = method === 'bots.list' ? { bots: [bot] } : { worktrees: mode === 'cache-only' ? [] : [home] };
        return { _meta: { runtimeId: host.runtimeId }, result };
      } }),
    },
    now: () => clock, pause: async () => { clock += 500; },
    openFolder: async workspaceId => {
      assert.equal(workspaceId, id);
      requested = true;
      effects.push('folder');
      return true;
    },
    focused: async () => {
      if (!requested || clock < 7000) return paired || ['disabled', 'disabled-collision', 'turned-off-collision', 'local-folder-to-git'].includes(mode) ? remote : 'identity:a';
      if (mode === 'cancel') controller.abort();
      if (mode === 'late') clock += 3000;
      if (mode === 'never') return undefined;
      if (mode === 'moved') return 'other';
      return selector;
    },
  });
  if (paired || mode === 'turned-off-collision') runtime.setPaired(true, () => {});
  const { sessions } = await runtime.inventory();
  assert.equal(sessions.length, 3);
  await new Promise(resolve => setImmediate(resolve));
  if (mode === 'revoked') host.pairingRevision++;
  if (mode === 'turned-off-collision') runtime.setPaired(false, () => {});
  const row = sessions.find(r => r.sessionId === 'second');
  assert.equal(row.status, 'unknown');
  assert.equal(row.unread, null);
  assert.equal(row.tabOnly, true);
  const result = await runtime.open(row, controller.signal, 0);
  return { exact: result.exact, effects };
}

test('unknown same-title chats: wait for desktop focus beyond six seconds despite stale per-host active bits', async () => {
  assert.deepEqual(await navigate('git'), { exact: true, effects: ['switch', 'activate'] });
  assert.deepEqual(await navigate('folder'), { exact: true, effects: ['folder', 'activate'] });
  assert.deepEqual(await navigate('local-folder-to-git'), { exact: true, effects: ['switch', 'activate'] });
});

test('no tab focus or read on bad delivery, late focus, stale identity or supersession', async () => {
  for (const mode of ['wrong', 'unavailable', 'never', 'late', 'moved', 'cancel', 'closed', 'duplicate', 'replaced'])
    assert.deepEqual(await navigate(mode), { exact: false, effects: ['switch'] }, mode);
});

test('return from a paired Bot without a cached layout, even when local and remote folder IDs collide', async () => {
  for (const mode of ['paired', 'transient'])
    assert.deepEqual(await navigate(mode), { exact: true, effects: ['switch', 'activate'] }, mode);
  assert.deepEqual(await navigate('colliding'), { exact: true, effects: ['folder', 'activate'] });
  for (const mode of ['disabled', 'disabled-collision', 'turned-off-collision', 'ambiguous', 'swapped', 'revoked', 'cache-only', 'unfocused'])
    assert.deepEqual(await navigate(mode), { exact: false, effects: [] }, mode);
});
