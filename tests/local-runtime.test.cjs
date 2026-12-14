const test = require('node:test');
const assert = require('node:assert/strict');
const runtimeModule = require('../src/plus/local-runtime.cjs');
const { createLocalRuntime, projectInventory, markedUnread, annotateBotHome } = runtimeModule;
const pane = 'structured-agent-session-current:leaf';
const workspace = { worktreeId: 'folder:demo', displayName: 'Fixture', hostId: 'local', isActive: true,
  agents: [{ paneKey: pane, state: 'done', stateStartedAt: 100, agentType: 'codex' }] };
const tabs = { snapshots: [{ worktree: workspace.worktreeId, activeTabId: 'other', tabs: [{ type: 'agent-session', sessionId: 'current', id: 'target', customTitle: '🧩 指示灯插件开发', title: 'Fallback' }] }] };

test('current session follows exact chat tab and terminal pane identities, and clears on other tabs', async () => {
  const chat = { id: 'chat', hostId: 'local', runtimeId: 'runtime', workspaceId: workspace.worktreeId, tabId: 'target', sessionId: 'current' };
  const terminal = { ...chat, id: 'terminal', terminalId: 'term_test', paneKey: 'terminal-tab:leaf', tabId: null, sessionId: null };
  const snapshot = { ...tabs.snapshots[0], activeTabId: 'target', tabs: [...tabs.snapshots[0].tabs,
    { id: 'terminal-surface', type: 'terminal', parentTabId: 'terminal-tab', leafId: 'leaf' }, { id: 'file', type: 'file' }] };
  const runtime = createLocalRuntime(async () => ({ metadata: { runtimeId: 'runtime' }, read: async (method, params) => {
    assert.equal(method, 'session.tabs.list');
    assert.deepEqual(params, { worktree: 'identity:fixture' });
    return snapshot;
  } }));
  assert.equal(await runtime.activeSession('identity:fixture', [chat, terminal]), 'chat');
  assert.equal(await runtime.activeSession('identity:fixture', [chat, { ...chat, id: 'ambiguous' }]), null);
  assert.equal(await runtime.activeSession('identity:fixture', [{ ...chat, runtimeId: 'stale' }]), null);
  snapshot.activeTabId = 'terminal-surface';
  assert.equal(await runtime.activeSession('identity:fixture', [chat, terminal]), 'terminal');
  snapshot.activeTabId = 'file';
  assert.equal(await runtime.activeSession('identity:fixture', [chat, terminal]), null);
});

test('canonical Home identification uses verified root/current metadata, never a Home title', () => {
  const row = { ...projectInventory({ worktrees: [workspace] }, tabs).sessions[0], botHome: true, botName: '测试 Bot', title: '主聊天' };
  const bot = { id: 'bot', hostId: 'local', folderWorkspaceId: 'demo', name: row.botName };
  const chats = { bot: bot.name, chats: [{ id: 'root', home: true, closed: false }, { id: 'regular', title: 'Home', home: false, closed: false }] };
  const shown = { kind: 'chat', orcaSessionId: 'orca_session_id:root', places: [{ hostId: 'local', worktreeId: row.workspaceId, paneKey: row.paneKey }] };
  assert.equal(annotateBotHome(row, bot, chats, shown).botHomeChat, true);
  assert.equal(annotateBotHome({ ...row, title: 'Home' }, bot, chats, { ...shown, orcaSessionId: 'regular' }).botHomeChat, undefined);
  assert.equal(annotateBotHome(row, bot, { ...chats, chats: [...chats.chats, { ...chats.chats[0] }] }, shown).botHomeChat, undefined);
  assert.equal(annotateBotHome(row, bot, chats, { ...shown, places: [...shown.places, ...shown.places] }).botHomeChat, undefined);
  assert.equal(annotateBotHome(row, { ...bot, folderWorkspaceId: 'other' }, chats, shown).botHomeChat, undefined);
});

test('Bot filters require host inactivity or an exact paused Bot, and leave ordinary workspaces alone', async () => {
  const quiet = { hostId: 'local', bot: 'Fixture Bot', isActive: false, status: 'inactive',
    hasAttachedPty: false, liveTerminalCount: 0, unverifiableTerminalCount: 0, hasHostSidebarActivity: false };
  const worktrees = [
    { ...quiet, worktreeId: 'folder:home', botHome: true },
    { ...quiet, worktreeId: 'folder:worker' },
    { ...quiet, worktreeId: 'folder:awake', hasHostSidebarActivity: true },
    { ...quiet, worktreeId: 'folder:selected', isActive: true },
    { ...quiet, worktreeId: 'folder:unverified', unverifiableTerminalCount: undefined },
    { ...quiet, worktreeId: 'folder:other', bot: undefined },
  ];
  const snapshots = worktrees.map(({ worktreeId }) => ({ worktree: worktreeId,
    tabs: [{ id: 'tab', type: 'agent-session', sessionId: worktreeId, chatStatus: { state: 'done' } }] }));
  const bot = { id: 'bot', hostId: 'local', name: quiet.bot, folderWorkspaceId: 'home', paused: true };
  let bots = [bot];
  const runtime = createLocalRuntime(async () => ({ metadata: { runtimeId: 'fixture' }, read: async method => {
    switch (method) {
      case 'worktree.ps': return { worktrees };
      case 'session.tabs.listAll': return { snapshots };
      case 'agentActivity.orchestration': return { contexts: {} };
      case 'agentActivity.marks': return { marks: null };
      case 'bots.list': return { bots };
      default: assert.fail(`Unexpected method: ${method}`);
    }
  } }));
  const enabledFilters = async () => Object.fromEntries((await runtime.inventory()).sessions.map(row => [
    row.workspaceId, ['sleepingBot', 'pausedBot', 'sleepingWorker'].filter(filter => row[filter]),
  ]));
  assert.deepEqual(await enabledFilters(), {
    'folder:home': ['sleepingBot', 'pausedBot'],
    'folder:worker': ['sleepingWorker'],
    'folder:awake': [],
    'folder:selected': [],
    'folder:unverified': [],
    'folder:other': [],
  });
  bots = [bot, { ...bot, id: 'duplicate' }];
  assert.deepEqual((await enabledFilters())['folder:home'], ['sleepingBot']);
});

test('full pane inventory recovers missing provider IDs without collapsing distinct chats; exact Unicode tab title wins', () => {
  const result = projectInventory({ worktrees: [workspace], truncated: false, runtimeId: 'runtime' }, tabs);
  assert.equal(result.sessions.length, 1);
  assert.equal(result.sessions[0].title, '🧩 指示灯插件开发');
  assert.equal(result.sessions[0].tabId, 'target');
  assert.equal(result.sessions[0].unread, null);
  assert.deepEqual(result.warnings, []);
  const duplicate = projectInventory({ worktrees: [{ ...workspace, agents: [...workspace.agents, ...workspace.agents] }] }, tabs);
  assert.equal(duplicate.sessions.length, 0);
  assert.match(duplicate.warnings.join(), /ambiguous/);
});

test('saved open tabs without status/provider/leaf remain Unknown and addressable by exact tab, orphan workspaces are explicit', () => {
  const saved = { snapshots: [{ worktree: workspace.worktreeId, tabs: [{ type: 'agent-session', id: 'saved', sessionId: 'saved-session', title: 'Saved tab' }] },
    { worktree: 'missing-workspace', tabs: [{ type: 'agent-session', id: 'orphan', sessionId: 'orphan' }] }] };
  const result = projectInventory({ worktrees: [{ ...workspace, agents: [] }] }, saved);
  assert.equal(result.sessions.length, 1);
  assert.equal(result.sessions[0].status, 'unknown');
  assert.equal(result.sessions[0].tabOnly, true);
  assert.equal(result.sessions[0].unread, null);
  assert.equal(result.coverage.tabOnly, 1);
  assert.equal(result.coverage.agentRows, 0);
  assert.match(result.warnings.join(), /1 saved chat tabs have no workspace/);
});

test('dispatch parent joins exact unique panes; no inferred siblings, remote or ambiguous parents', () => {
  const parent = { ...workspace, botHome: true };
  const child = { ...workspace, worktreeId: 'child', agents: [{ ...workspace.agents[0], paneKey: 'structured-agent-session-child:leaf' }] };
  const contexts = { 'structured-agent-session-child:leaf': { parentPaneKey: pane } };
  const result = projectInventory({ worktrees: [parent, child] }, tabs, contexts);
  assert.equal(result.relations.length, 1);
  assert.equal(result.relations[0].kind, 'parent');
  assert.equal(projectInventory({ worktrees: [parent, { ...child, hostId: 'ssh:elsewhere' }] }, tabs, contexts).relations.length, 0);
  assert.equal(projectInventory({ worktrees: [parent, { ...parent, worktreeId: 'ambiguous' }, child] }, tabs, contexts).relations.length, 0);
});

test('unread requires authoritative verdict/manual/current-turn read stamp; no time-based inference', () => {
  const agent = workspace.agents[0];
  assert.equal(markedUnread(agent, pane, null), null);
  assert.equal(markedUnread(agent, pane, { acknowledgedAgentsByPaneKey: { [pane]: 99 } }), true);
  assert.equal(markedUnread(agent, pane, { acknowledgedAgentsByPaneKey: { [pane]: 100 } }), false);
  assert.equal(markedUnread(agent, pane, { manuallyUnreadTurnsByPaneKey: { [pane]: 100 } }), true);
  assert.equal(markedUnread({ ...agent, activity: { unread: false } }, pane, null), false);
  assert.equal(markedUnread({ ...agent, stateStartedAt: 200 }, pane, { acknowledgedAgentsByPaneKey: { [pane]: 100 } }), true);
});

test('same-workspace exact tab action still activates once and verifies active tab; failure never writes read marks', async () => {
  let active = 'other'; const calls = [];
  const row = projectInventory({ worktrees: [workspace], runtimeId: 'runtime' }, tabs).sessions[0];
  const runtime = createLocalRuntime(async () => ({ metadata: { runtimeId: 'runtime' }, read: async (method, params) => {
    calls.push(method);
    if (method === 'worktree.ps') return { worktrees: [workspace], truncated: false };
    if (method === 'session.tabs.list') return { ...tabs.snapshots[0], activeTabId: active };
    if (method === 'session.tabs.activate') { active = params.tabId; return {}; }
    if (method === 'agentActivity.setRead') return { applied: true };
    throw Error(method);
  } }));
  const result = await runtime.open(row, undefined, row.stateChangedAt);
  assert.equal(result.exact, true);
  assert.equal(active, 'target');
  assert.equal(calls.filter(method => method === 'session.tabs.activate').length, 1);
  assert.equal(calls.includes('worktree.activate'), false);
  assert.equal(calls.filter(method => method === 'agentActivity.setRead').length, 1);
  assert.equal(calls.some(method => /send/.test(method)), false);
  active = 'other'; row.tabId = 'missing';
  assert.equal((await runtime.open(row)).ok, false);
  assert.equal(active, 'other');
  assert.equal(calls.filter(method => method === 'agentActivity.setRead').length, 1);
});

test('Bot activation proves owner, canonical root/current pane and active tab, using official opener only once', async () => {
  const home = { ...workspace, botHome: true, bot: 'Fixture Bot' };
  const row = projectInventory({ worktrees: [home], runtimeId: 'runtime' }, tabs).sessions[0];
  let active = 'other'; const calls = [];
  const shown = { kind: 'chat', orcaSessionId: 'root', places: [{ hostId: 'local', worktreeId: home.worktreeId, paneKey: pane }] };
  const runtime = createLocalRuntime(async () => ({ metadata: { runtimeId: 'runtime' }, read: async (method, params) => {
    calls.push(method);
    if (method === 'worktree.ps') return { worktrees: [home], truncated: false };
    if (method === 'session.tabs.list') return { ...tabs.snapshots[0], activeTabId: active };
    if (method === 'bots.list') return { bots: [{ id: 'bot-id', name: home.bot, hostId: 'local', folderWorkspaceId: 'demo' }] };
    if (method === 'agent.show') return shown;
    if (method === 'bots.chats') return { bot: home.bot, chats: [{ id: 'root', closed: false }] };
    if (method === 'bots.chats.open') { assert.deepEqual(params, { bot: 'bot-id', chatId: 'root', focus: true }); active = row.tabId; return { focused: true, bot: home.bot, chatId: 'root', sessionId: 'current' }; }
    if (method === 'agentActivity.setRead') return { applied: true };
    throw Error(method);
  } }));
  assert.equal((await runtime.open(row)).exact, true);
  assert.equal(calls.filter(method => method === 'bots.chats.open').length, 1);
  assert.equal(calls.includes('session.tabs.activate'), false);
  shown.places.push(shown.places[0]);
  assert.equal((await runtime.open(row)).ok, false);
  assert.equal(calls.filter(method => method === 'bots.chats.open').length, 1);
});

// The real Windows host acknowledges workspace requests before the renderer
// selects them, and tab focus is ignored while that workspace is inactive.
function navigationFixture(options = {}) {
  let clock = 0, activeWorkspace = options.cross ? 'origin' : workspace.worktreeId;
  let activeTab = 'other', workspaceRequested = false, tabRequested = false, targetSamples = 0;
  const calls = [], controller = new AbortController();
  const row = projectInventory({ worktrees: [workspace], runtimeId: 'runtime' }, tabs).sessions[0];
  const runtime = createLocalRuntime(async () => ({ metadata: { runtimeId: 'runtime' }, read: async (method, params) => {
    calls.push({ method, params, at: clock, activeWorkspace, activeTab });
    if (method === 'worktree.ps') {
      if (workspaceRequested && clock >= (options.workspaceDelay ?? 360)) activeWorkspace = workspace.worktreeId;
      options.onWorkspace?.({ controller, clock, tabRequested, setActive: id => { activeWorkspace = id; } });
      return { truncated: false, worktrees: [{ ...workspace, isActive: activeWorkspace === workspace.worktreeId },
        ...(activeWorkspace !== workspace.worktreeId ? [{ worktreeId: activeWorkspace, hostId: 'local', isActive: true }] : [])] };
    }
    if (method === 'worktree.activate') { workspaceRequested = true; return { activated: true, hostWindow: 'requested' }; }
    if (method === 'session.tabs.activate') {
      assert.equal(activeWorkspace, workspace.worktreeId, 'must not send focus before actual workspace readback');
      tabRequested = true;
      return { ...tabs.snapshots[0], activeTabId: activeTab };
    }
    if (method === 'session.tabs.list') {
      if (tabRequested && clock >= (options.cross ? 720 : 360)) activeTab = 'target';
      if (activeTab === 'target') targetSamples++;
      const result = { ...tabs.snapshots[0], activeTabId: activeTab };
      options.onTabs?.({ controller, clock, tabRequested, targetSamples, result });
      return result;
    }
    if (method === 'agentActivity.setRead') return { applied: true };
    throw Error(method);
  } }), { now: () => clock, pause: async () => { clock += 120; } });
  return { runtime, row, controller, calls };
}

test('cross-workspace acknowledgement is not readiness; one exact activation follows actual selection and delayed stable readback', async () => {
  const fixture = navigationFixture({ cross: true });
  const result = await fixture.runtime.open(fixture.row, fixture.controller.signal, fixture.row.stateChangedAt);
  assert.equal(result.exact, true);
  const activation = fixture.calls.filter(c => c.method === 'session.tabs.activate');
  assert.equal(activation.length, 1);
  assert.ok(activation[0].at >= 360);
  const mark = fixture.calls.filter(c => c.method === 'agentActivity.setRead');
  assert.equal(mark.length, 1);
  assert.ok(mark[0].at >= 840, 'two consecutive exact samples precede mark-read');
  assert.deepEqual(mark[0].params, { paneKeys: [pane], read: true, upToTimestamp: 100 });
});

test('same-workspace delayed tab publication is observed, not retried', async () => {
  const f = navigationFixture();
  assert.equal((await f.runtime.open(f.row)).exact, true);
  assert.equal(f.calls.filter(c => c.method === 'session.tabs.activate').length, 1);
  assert.equal(f.calls.some(c => c.method === 'worktree.activate'), false);
});

test('cancellation while waiting for workspace sends neither tab activation nor read mark', async () => {
  const f = navigationFixture({ cross: true, onWorkspace: ({ controller, clock }) => { if (clock >= 120) controller.abort(); } });
  assert.equal((await f.runtime.open(f.row, f.controller.signal)).exact, false);
  assert.equal(f.calls.some(c => ['session.tabs.activate', 'agentActivity.setRead'].includes(c.method)), false);
});

test('delivered but never selected workspace times out without exact-tab mutation or acknowledgement', async () => {
  const f = navigationFixture({ cross: true, workspaceDelay: Infinity });
  assert.equal((await f.runtime.open(f.row)).exact, false);
  assert.equal(f.calls.filter(c => c.method === 'worktree.activate').length, 1);
  assert.equal(f.calls.some(c => ['session.tabs.activate', 'agentActivity.setRead'].includes(c.method)), false);
});

test('abort during exact readback never acknowledges even when both active IDs match', async () => {
  const f = navigationFixture({ onTabs: ({ controller, targetSamples }) => { if (targetSamples === 2) controller.abort(); } });
  assert.equal((await f.runtime.open(f.row, f.controller.signal)).exact, false);
  assert.equal(f.calls.some(c => c.method === 'agentActivity.setRead'), false);
});

test('later workspace/tab intent wins before or after activation; no retries or read marks', async () => {
  for (const options of [
    { cross: true, onWorkspace: ({ clock, setActive }) => { if (clock >= 120) setActive('newer-workspace'); } },
    { onTabs: ({ tabRequested, result }) => { if (tabRequested) result.activeTabId = 'newer-tab'; } },
    { onTabs: ({ targetSamples, result }) => { if (targetSamples >= 2) result.activeTabId = 'other'; } },
    { cross: true, onTabs: ({ clock, result }) => { if (clock >= 360) result.activeTabId = 'newer-tab'; } },
  ]) {
    const f = navigationFixture(options);
    assert.equal((await f.runtime.open(f.row)).exact, false);
    assert.equal(f.calls.some(c => c.method === 'agentActivity.setRead'), false);
    assert.ok(f.calls.filter(c => c.method === 'session.tabs.activate').length <= 1);
  }
});

test('target replacement, duplicate session, or unconfirmed timeout never marks read', async () => {
  for (const change of [
    result => { result.tabs = result.tabs.map(t => ({ ...t, sessionId: 'replacement' })); },
    result => { result.tabs = [...result.tabs, { ...result.tabs[0], id: 'duplicate-session' }]; },
    result => { result.activeTabId = 'other'; },
  ]) {
    const f = navigationFixture({ onTabs: ({ tabRequested, result }) => { if (tabRequested) change(result); } });
    assert.equal((await f.runtime.open(f.row)).exact, false);
    assert.equal(f.calls.filter(c => c.method === 'session.tabs.activate').length, 1);
    assert.equal(f.calls.some(c => c.method === 'agentActivity.setRead'), false);
  }
});

test('an exact click without a displayed turn, or on an older displayed turn, cannot acknowledge', async () => {
  for (const clickedAt of [undefined, 99, 101, NaN]) {
    const f = navigationFixture();
    assert.equal((await f.runtime.open(f.row, f.controller.signal, clickedAt)).exact, true);
    assert.equal(f.calls.some(c => c.method === 'agentActivity.setRead'), false);
  }
});

test('a new turn after the click is never marked read', async () => {
  const agent = workspace.agents[0], prev = agent.stateStartedAt;
  try {
    const f = navigationFixture({ onWorkspace({ tabRequested }) { if (tabRequested) agent.stateStartedAt = prev + 1; } });
    assert.equal((await f.runtime.open(f.row, f.controller.signal, prev)).exact, true);
    assert.equal(f.calls.some(c => c.method === 'agentActivity.setRead'), false);
  } finally { agent.stateStartedAt = prev; }
});


test('listed local Bot side chat without an existing tab can be restored exactly; never guess a workspace', async () => {
  const home = { ...workspace, botHome: true, bot: 'Skynet', agents: [{ ...workspace.agents[0], conversationName: 'Manual' }] };
  const bot = { id: 'bot-side', hostId: 'local', folderWorkspaceId: 'demo', name: home.bot };
  const shown = { kind: 'chat', orcaSessionId: 'orca_session_id:side-root', places: [{ hostId: 'local', worktreeId: home.worktreeId, paneKey: pane }] };
  const list = { bot: bot.name, chats: [{ id: 'home-root', closed: false, home: true }, { id: 'side-root', closed: false, home: false }] };
  for (const mode of ['ok', 'new-turn', 'changed-root', 'closed', 'wrong-result', 'wrong-active', 'ambiguous-tab', 'tab-never-created']) {
    let opened = 0, marked = 0, clock = 1, samples = 0;
    const snapshot = () => {
      const target = { type: 'agent-session', sessionId: 'current', id: 'new-slot-23' };
      const visible = opened && ++samples >= 2 && mode !== 'tab-never-created';
      return { worktree: home.worktreeId, activeTabId: visible && mode !== 'wrong-active' ? target.id : 'original',
        tabs: visible ? mode === 'ambiguous-tab' ? [target, { ...target, id: 'other-slot' }] : [target] : [] };
    };
    const runtime = createLocalRuntime(async () => ({ metadata: { runtimeId: 'runtime' }, read: async (method, params) => {
      if (method === 'worktree.ps') return { worktrees: [{ ...home, agents: home.agents.map(a => ({
        ...a, stateStartedAt: opened && mode === 'new-turn' ? 101 : 100 })) }], truncated: false };
      if (method === 'session.tabs.listAll') return { snapshots: [snapshot()] };
      if (method === 'session.tabs.list') return snapshot();
      if (method === 'agentActivity.orchestration') return { contexts: {} };
      if (method === 'agentActivity.marks') return { marks: null };
      if (method === 'bots.list') return { bots: [bot] };
      if (method === 'agent.show') return shown;
      if (method === 'bots.chats') return list;
      if (method === 'bots.chats.open') { opened++; assert.deepEqual(params, { bot: bot.id, chatId: 'side-root', focus: true });
        return { focused: true, bot: home.bot, chatId: 'side-root', sessionId: mode === 'wrong-result' ? 'wrong' : 'current' }; }
      if (method === 'agentActivity.setRead') { marked++; assert.deepEqual(params, { paneKeys: [pane], read: true, upToTimestamp: 100 }); return {}; }
      assert.fail('unexpected route: ' + method);
    } }), { now: () => clock, pause: async () => { clock += 1000; } });
    const row = (await runtime.inventory()).sessions[0];
    assert.equal(row.tabId, null);
    assert.equal(row.navigation, 'bot');
    assert.ok(!row.botHomeChat);
    const altered = { ...row, ...(mode === 'changed-root' ? { botTargetKey: 'old-target' } : {}) };
    if (mode === 'closed') list.chats[1].closed = true;
    const result = await runtime.open(altered, undefined, 100);
    list.chats[1].closed = false;
    assert.equal(result.exact, ['ok', 'new-turn'].includes(mode), mode);
    assert.equal(opened, mode === 'changed-root' || mode === 'closed' ? 0 : 1, mode);
    assert.equal(marked, mode === 'ok' ? 1 : 0, mode);
  }
});

test('local canonical Bot portrait uses only the owner avatar RPC, deduplicated by uploaded revision', async () => {
  const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const bot = {id:'the-bot', hostId:'local', folderWorkspaceId:'demo', name:'Fixture', avatar:'upload:one', avatarRevision:1};
  let assets = 0;
  let rotateDuringRead = false;
  let workspaces = [{ ...workspace, botHome:true, bot:bot.name }];
  let roster = [bot];
  const runtime = createLocalRuntime(async () => ({metadata:{runtimeId:'fixture-host'},read:async (method, input) => {
    switch(method) {
      case 'worktree.ps':return {worktrees:workspaces};
      case 'session.tabs.listAll':return tabs;
      case 'bots.list':return {bots:roster};
      case 'bots.chats':return {bot:bot.name,chats:[{id:'root',home:true,closed:false}]};
      case 'agent.show':return {kind:'chat',orcaSessionId:'root',places:[{hostId:'local',worktreeId:workspace.worktreeId,paneKey:pane}]};
      case 'bots.avatar.read':
        assert.deepEqual(input,{botId:bot.id});
        assets++;
        if (rotateDuringRead) bot.avatarRevision++;
        return {png:base64};
      default: return {};
    }
  }}));
  let row = (await runtime.inventory()).sessions[0];
  assert.match(row.botAvatarKey,/^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(row).includes(base64),false);
  assert.deepEqual(await Promise.all([runtime.avatar(row),runtime.avatar(row)]),Array(2).fill('data:image/png;base64,' + base64));
  assert.equal(await runtime.avatar({...row, sessionId:'other'}),null);
  assert.equal(await runtime.avatar({...row, workspaceId:'folder:other'}),null);
  assert.equal(assets,1);
  const prior = row;
  bot.avatarRevision++;
  row = (await runtime.inventory()).sessions[0];
  assert.notEqual(prior.botAvatarKey,row.botAvatarKey);
  assert.equal(await runtime.avatar(prior),null);
  rotateDuringRead = true;
  assert.equal(await runtime.avatar(row),null, 'a revision changed during the PNG read');
  assert.equal(await runtime.avatar(row),null, 'the new bytes never populate the stale key');
  assert.equal(assets,2);
  rotateDuringRead = false;
  row = (await runtime.inventory()).sessions[0];
  assert.equal(await runtime.avatar(row),'data:image/png;base64,' + base64);
  assert.equal(assets,3);
  roster = [{...bot,hostId:'ssh:remote'}];
  row = (await runtime.inventory()).sessions[0];
  assert.equal(row.botAvatarKey,undefined);
  assert.equal(await runtime.avatar(row),null);
  assert.equal(assets,3);
});

test('portrait reads span atomic inventory swaps but not replacement, missing proof or revoked grants', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const bot = {id:'fixture', hostId:'local', folderWorkspaceId:'demo', name:'Fixture', avatar:'upload:one', avatarRevision:1};
  const home = {...workspace, botHome:true, bot:bot.name, worktreeInstanceId:'one'};
  let allowed = true, fail = false, missing = false, hold, duringRead;
  const runtime = createLocalRuntime(async () => ({metadata:{runtimeId:'local'},read:async method => {
    switch (method) {
      case 'worktree.ps': await hold; return {worktrees:[home]};
      case 'session.tabs.listAll': return tabs;
      case 'bots.list': return {bots:[bot]};
      case 'bots.chats': return {bot:bot.name,chats:[{id:'root',home:true,closed:false}]};
      case 'agent.show': return missing ? {} : {kind:'chat',orcaSessionId:'root',places:[{hostId:'local',worktreeId:home.worktreeId,paneKey:pane}]};
      case 'bots.avatar.read':
        await duringRead?.();
        if (fail) throw Object.assign(new Error('synthetic'), {code:'local_unavailable'});
        return {png};
      default: return {};
    }
  }}), {authorize:async () => allowed});
  const refresh = async () => (await runtime.inventory()).sessions[0];
  const row = await refresh();
  const src = 'data:image/png;base64,' + png;
  duringRead = refresh;
  assert.equal(await runtime.avatar(row),src, 'equivalent refresh during PNG read');
  let release;
  hold = new Promise(resolve => { release = resolve; });
  const loading = refresh();
  assert.equal(await runtime.avatar(row),src, 'prior generation available during rebuild');
  release();
  await loading;
  allowed = false;
  assert.equal(await runtime.avatar(row),null, 'grant checked even on cache hit');
  allowed = true;
  bot.avatarRevision++;
  const next = await refresh();
  fail = true;
  assert.equal(await runtime.avatar(next),'retry');
  fail = false;
  assert.equal(await runtime.avatar(next),src, 'transport failure not negatively cached');
  bot.avatarRevision++;
  const replaced = await refresh();
  duringRead = async () => { home.worktreeInstanceId = 'two'; await refresh(); };
  assert.equal(await runtime.avatar(replaced),null);
  duringRead = undefined;
  fail = true;
  assert.equal(await runtime.avatar(await refresh()),'retry','replacement cannot inherit previous instance bytes');
  bot.avatarRevision++;
  const last = await refresh();
  duringRead = async () => { missing = true; await refresh(); };
  assert.equal(await runtime.avatar(last),null, 'missing proof cannot extend a cached portrait');
});

test('PNG projection rejects path/URL, invalid signature/base64 and oversize dimension or payload', () => {
  const {pngSource} = require('../src/plus/bot-avatar.cjs');
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const valid=data.toString('base64');
  assert.equal(pngSource(valid),'data:image/png;base64,' + valid);
  for(const rejected of ['https://example.com/a.png','C:\\profile\\avatar.png', valid.slice(0,-4), 'Z'.repeat(875000)]) assert.equal(pngSource(rejected),null);
  data.writeUInt32BE(65535,16);
  data.writeUInt32BE(65535,20);
  assert.equal(pngSource(data.toString('base64')),null);
});
