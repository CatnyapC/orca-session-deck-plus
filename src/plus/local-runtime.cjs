// Inventory and navigation from Moyf/orca-session-deck v0.1.3 (MIT).
// Transport intentionally scoped to Session Deck Plus; never shared with the catalog edition.
const { connectLocal } = require('./local-connection.cjs');
const { avatarKey, createBotAvatarCache } = require('./bot-avatar.cjs');
const { readSessionTimestamps } = require('./native-timestamps.cjs');
const { annotateChatAttention, readChatAttention } = require('./bot-attention.cjs');

const { ordinaryChats } = require('./ordinary-chats.cjs');
const bare = value => String(value || '').replace(/^orca_session_id:/, '');
const selector = id => /^(folder|identity|id):/.test(id) ? id : `id:${id}`;
// workspace.readContext uses the plugin selector; tab snapshots use the raw id.
// worktree.ps has one activeWorktreeId per execution host, not global focus.
function matchingWorkspaces(ps, id) {
  return ps.worktrees.filter(w => w.worktreeId === id ||
    (w.identity?.key && `identity:${w.identity.key}` === id));
}
const key = (workspace, pane) => JSON.stringify([workspace, pane]);
const currentId = pane => /^structured-agent-session-(?!bot-group-member-)([^:]+):[^:]+$/.exec(pane || '')?.[1];
function statusOf(agent) {
  if (agent.interrupted) return 'idle';
  if (agent.state === 'done') {
    if (agent.mainAgent?.outcome === 'failure') return 'error';
    if (['cancellation', 'superseded'].includes(agent.mainAgent?.outcome)) return 'idle';
    if (['unconfirmed', 'interruption'].includes(agent.mainAgent?.outcome)) return 'unknown';
    return 'done';
  }
  return ['waiting', 'blocked', 'permission'].includes(agent.state) ? 'waiting'
    : ['working', 'running'].includes(agent.state) ? 'working' : 'unknown';
}
function markedUnread(agent, pane, marks) {
  if (typeof agent.activity?.unread === 'boolean') return agent.activity.unread;
  const at = Number(agent.stateStartedAt);
  if (!(at > 0) || !marks) return null;
  // Explicit host marks only. Compare a recorded acknowledgement with the current
  // turn, never wall-clock elapsed time; no mark/verdict means Unknown.
  const manual = marks.manuallyUnreadTurnsByPaneKey?.[pane];
  if (typeof manual === 'number' && manual >= at) return true;
  const read = marks.acknowledgedAgentsByPaneKey?.[pane];
  return typeof read === 'number' && read > 0 ? read < at : null;
}
function annotateBotHome(row, bot, chats, shown) {
  if (!row.botHome || row.hostId !== 'local' || !row.sessionId || !row.paneKey ||
      bot.hostId !== 'local' || `folder:${bot.folderWorkspaceId}` !== row.workspaceId ||
      !bot.name || bot.name !== row.botName || chats.bot !== bot.name || !Array.isArray(chats.chats) ||
      shown.kind !== 'chat' || !shown.orcaSessionId || shown.places?.length !== 1 ||
      shown.places[0].hostId !== 'local' || shown.places[0].worktreeId !== row.workspaceId ||
      shown.places[0].paneKey !== row.paneKey) return row;
  const homes = chats.chats.filter(chat => chat.home === true && chat.closed === false);
  const exact = chats.chats.filter(chat => bare(chat.id) === bare(shown.orcaSessionId));
  if (!bot.id || exact.length !== 1 || exact[0].closed !== false) return row;
  const isHome = homes.length === 1 && exact[0] === homes[0];
  return { ...row, botId: bot.id, navigation: 'bot', botTargetKey: JSON.stringify([bot.id, bare(shown.orcaSessionId)]),
    ...(isHome ? { botHomeChat: true, botName: bot.name } : {}) };
}
function projectInventory(inventory, tabsResult, contexts = {}, marks = null) {
  const snapshots = tabsResult.snapshots || [];
  const sessions = [], warnings = [], seen = new Set(), ambiguous = new Set();
  let missing = 0, remote = 0, noTab = 0;
  for (const workspace of inventory.worktrees || []) {
    for (const agent of workspace.agents || []) {
      if (workspace.hostId !== 'local') { remote++; continue; }
      const paneKey = agent.paneKey;
      if (!paneKey) { missing++; continue; }
      const id = key(workspace.worktreeId, paneKey);
      if (seen.has(id)) { ambiguous.add(id); continue; }
      seen.add(id);
      const sid = currentId(paneKey);
      const terminalId = !sid && /^term_/.test(agent.address || '') ? agent.address : null;
      const places = snapshots.filter(snapshot => snapshot.worktree === workspace.worktreeId);
      const terminalTabs = !sid && places.length === 1 ? places[0].tabs.filter(tab =>
        tab.type === 'terminal' && tab.parentTabId && tab.leafId &&
        `${tab.parentTabId}:${tab.leafId}` === paneKey) : [];
      const terminalTab = terminalTabs.length === 1 ? terminalTabs[0] : null;
      const tabs = places.flatMap(snapshot => snapshot.tabs.filter(tab => tab.type === 'agent-session' && tab.sessionId === sid));
      const exactTab = sid && tabs.length === 1 ? tabs[0] : null;
      if (sid && !exactTab) noTab++;
      const title = exactTab?.customTitle || exactTab?.title || terminalTab?.customTitle || agent.conversationName || agent.displayName || agent.taskTitle;
      sessions.push({ id, source: 'orca', workspaceId: workspace.worktreeId,
        workspace: workspace.displayName || 'Workspace', branch: workspace.branch || null, hostId: 'local',
        title: title || `Session · ${workspace.displayName || 'Workspace'} (title unavailable)`,
        titleExact: !!exactTab, provider: agent.agentType || 'agent', sessionId: sid || bare(agent.orcaSessionId) || null,
        terminalId, paneKey, ...(!sid && (terminalTab || terminalId || agent.hasLivePty === true) ? { terminalPane: true,
          terminalSurface: JSON.stringify([terminalTab?.id || null, terminalTab?.ptyId || null, terminalTab?.incarnationId || null]) } : {}),
        tabId: exactTab?.id || null, runtimeId: inventory.runtimeId,
        botHome: workspace.botHome === true, botName: workspace.bot || null,
        status: statusOf(agent), stateChangedAt: Number(agent.stateStartedAt) || 0,
        unread: markedUnread(agent, paneKey, marks),
        parentPaneKey: contexts[paneKey]?.parentPaneKey || agent.parentPaneKey || null,
      });
    }
    // Tabs with no accepted status/provider handle are still real chats. Keep them
    // as Unknown rather than silently losing them or inventing a completed turn.
    if (workspace.hostId === 'local') {
      const places = snapshots.filter(snapshot => snapshot.worktree === workspace.worktreeId);
      for (const tab of places.flatMap(snapshot => snapshot.tabs.filter(tab => tab.type === 'agent-session'))) {
        if (!tab.sessionId || !tab.id) continue;
        const paneKey = tab.leafId ? `structured-agent-session-${tab.sessionId}:${tab.leafId}` : null;
        const id = key(workspace.worktreeId, paneKey || `tab:${tab.id}`);
        if (seen.has(id)) continue;
        const matches = places.flatMap(snapshot => snapshot.tabs.filter(candidate => candidate.type === 'agent-session' && candidate.sessionId === tab.sessionId));
        if (matches.length !== 1 || sessions.some(row => row.workspaceId === workspace.worktreeId && row.sessionId === tab.sessionId)) continue;
        seen.add(id);
        const status = tab.chatStatus || {};
        sessions.push({ id, source: 'orca', workspaceId: workspace.worktreeId, workspace: workspace.displayName || 'Workspace', branch: workspace.branch || null,
          hostId: 'local', title: tab.customTitle || tab.title || 'Chat (title unavailable)', titleExact: true,
          provider: tab.agent || 'agent', sessionId: tab.sessionId, terminalId: null, paneKey, tabId: tab.id,
          runtimeId: inventory.runtimeId, botHome: workspace.botHome === true, botName: workspace.bot || null,
          status: statusOf(status), stateChangedAt: Number(status.mainAgent?.stateStartedAt) || 0,
          unread: typeof tab.unread === 'boolean' ? tab.unread : null,
          parentPaneKey: paneKey ? contexts[paneKey]?.parentPaneKey || null : null, tabOnly: true,
        });
      }
    }
  }
  const unique = sessions.filter(row => !ambiguous.has(row.id));
  const relations = [];
  for (const child of unique) {
    if (!child.parentPaneKey) continue;
    const parents = unique.filter(parent => parent.paneKey === child.parentPaneKey);
    if (parents.length === 1 && parents[0].id !== child.id)
      relations.push({ from: parents[0].id, to: child.id, kind: 'parent', label: 'Verified creating session (Orca dispatch parent)' });
  }
  if (inventory.truncated) warnings.push('Orca workspace listing was truncated; session counts are partial.');
  if (missing) warnings.push(`${missing} agent rows omitted: no stable pane identity.`);
  if (remote) warnings.push(`${remote} remote agent rows not included: local identity/navigation only.`);
  if (ambiguous.size) warnings.push(`${ambiguous.size} ambiguous duplicate pane identities omitted.`);
  if (noTab) warnings.push(`${noTab} chat rows have no unique open tab; only chats with a verified identity can be reopened.`);
  const orphanTabs = snapshots.filter(snapshot => !inventory.worktrees?.some(workspace => workspace.worktreeId === snapshot.worktree))
    .flatMap(snapshot => snapshot.tabs || []).filter(tab => tab.type === 'agent-session').length;
  if (orphanTabs) warnings.push(`${orphanTabs} saved chat tabs have no workspace in the live inventory; omitted rather than guessing their owner.`);
  return { sessions: unique, relations, warnings,
    coverage: { workspaces: inventory.worktrees?.length || 0, agentRows: inventory.worktrees?.reduce((sum, workspace) => sum + (workspace.agents?.length || 0), 0) || 0,
      missing, remote, ambiguous: ambiguous.size, noTab,
      unreadUnknown: unique.filter(row => row.unread === null).length,
      botHomes: inventory.worktrees?.filter(workspace => workspace.botHome).length || 0,
      botRows: unique.filter(row => row.botHome).length,
      tabOnly: unique.filter(row => row.tabOnly).length,
      openChatTabs: snapshots.flatMap(snapshot => snapshot.tabs || []).filter(tab => tab.type === 'agent-session').length } };
}

function projectBotFilters(rows, workspaces, snapshots, bots) {
  const flags = new Map();
  for (const workspace of workspaces) {
    if (workspace.hostId !== 'local' || !workspace.bot) continue;
    const views = snapshots.filter(view => view.worktree === workspace.worktreeId);
    const owner = bots.filter(bot => bot.hostId === 'local' && bot.name === workspace.bot &&
      `folder:${bot.folderWorkspaceId}` === workspace.worktreeId);
    // Orca counts open browsers and chats without a known Sleep mark as host activity.
    // A completed row alone doesn't tell us whether its workspace is asleep.
    const sleeping = workspace.isActive === false && workspace.status === 'inactive' &&
      workspace.hasAttachedPty === false && workspace.liveTerminalCount === 0 &&
      workspace.unverifiableTerminalCount === 0 && workspace.hasHostSidebarActivity === false &&
      views.length === 1 && !views[0].tabs.some(tab => tab.type === 'browser');
    flags.set(workspace.worktreeId, {
      sleepingBot: workspace.botHome === true && sleeping,
      pausedBot: workspace.botHome === true && owner.length === 1 && owner[0].paused === true,
      sleepingWorker: workspace.botHome !== true && sleeping,
    });
  }
  return rows.map(row => ({ ...row, ...flags.get(row.workspaceId) }));
}

function createLocalRuntime(connect, timing = {}) {
  const ordinary = ordinaryChats(timing.verifyOrdinaryRecords);
  const avatarCache = createBotAvatarCache();
  let avatarTargets = new Map();
  const now = timing.now || Date.now;
  const pause = timing.pause || ((signal) => new Promise(resolve => {
    const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
    const timer = setTimeout(finish, 120);
    signal?.addEventListener('abort', finish, { once: true });
    if (signal?.aborted) finish();
  }));
  // Wait for the panel’s saved preference before contacting any paired computer.
  let paired, pairedWasEnabled = false;
  async function connection() {
    if (connect) return connect();
    return connectLocal(timing.authorize);
  }
  return {
    setPaired(enabled, changed) {
      if (enabled === !!paired) return false;
      if (!enabled) {
        paired.dispose();
        paired = null;
      } else {
        pairedWasEnabled = true;
        paired = require('./paired-bots.cjs').createPairedBots({ ...timing, statusOf, currentId, pause, changed });
      }
      return true;
    },
    async activeSession(workspaceId, sessions) {
      if (!workspaceId) return null;
      const { metadata, read } = await connection();
      if (paired && sessions.some(r => r.workspaceId === workspaceId && r.hostId?.startsWith('runtime:')))
        return paired.active(workspaceId, sessions, read);
      const snapshot = await read('session.tabs.list', { worktree: selector(workspaceId) }, 3000);
      if (!snapshot.activeTabId) return null;
      const tabs = snapshot.tabs.filter(tab => tab.id === snapshot.activeTabId);
      if (tabs.length !== 1) return null;
      const [tab] = tabs;
      const matches = sessions.filter(row => {
        if (row.hostId !== 'local' || row.runtimeId !== metadata.runtimeId || row.workspaceId !== snapshot.worktree || row.status === 'offline') return false;
        if (tab.type === 'agent-session') return !!tab.sessionId && row.sessionId === tab.sessionId && row.tabId === tab.id;
        return tab.type === 'terminal' && !!row.terminalId && !!tab.parentTabId && !!tab.leafId && row.paneKey === `${tab.parentTabId}:${tab.leafId}`;
      });
      return matches.length === 1 ? matches[0].id : null;
    },
    async avatar(row) {
      if (paired && row.hostId?.startsWith('runtime:')) return paired.avatar(row);
      const target = avatarTargets.get(row.botAvatarKey);
      const current = () => {
        const latest = avatarTargets.get(row.botAvatarKey);
        return latest && latest.botId === row.botId && latest.runtimeId === row.runtimeId &&
          latest.workspaceId === row.workspaceId && latest.instance === row.workspaceInstance &&
          latest.sessions.get(row.sessionId) === row.botTargetKey && !!row.botTargetKey &&
          row.hostId === 'local' && row.status !== 'offline' && row.botHome;
      };
      if (!current()) return null;
      try {
        const { metadata, read } = await connection();
        if (metadata.runtimeId !== target.runtimeId) return null;
        const cacheKey = JSON.stringify([target.runtimeId, target.workspaceId, target.instance, row.botAvatarKey]);
        const src = await avatarCache(cacheKey, async () => {
          const matches = async () => {
            const roster = (await read('bots.list', undefined, 3000)).bots;
            const exact = roster.filter(bot => bot.id === target.botId);
            return exact.length === 1 && exact[0].hostId === 'local' &&
              'folder:' + exact[0].folderWorkspaceId === target.workspaceId &&
              avatarKey(exact[0]) === row.botAvatarKey;
          };
          if (!await matches()) return null;
          let image;
          try {
            image = await read('bots.avatar.read', { botId: target.botId }, 3000);
          } catch (error) {
            // Only an interrupted image read bracketed by positive ownership
            // checks can extend a portrait. Missing proof is a hard miss.
            return error?.code === 'local_unavailable' && await matches() ? 'retry' : null;
          }
          // The host's current-PNG read has no revision fence. Only cache bytes if the same portrait still owns them.
          return image?.png && await matches() ? image : null;
        });
        if (timing.authorize && !await timing.authorize(false)) return null;
        return current() ? src : null;
      } catch { return null; }
    },
    async inventory() {
      const targets = new Map();
      const { metadata, read } = await connection();
      const [inventory, tabs, contexts, marks, roster] = await Promise.all([
        read('worktree.ps', { limit: 10000 }), read('session.tabs.listAll'),
        read('agentActivity.orchestration', {}).catch(() => ({ contexts: {} })),
        read('agentActivity.marks', {}).catch(() => ({ marks: null })),
        read('bots.list').catch(() => ({ bots: [] })),
      ]);
      const projected = projectInventory({ ...inventory, runtimeId: metadata.runtimeId }, tabs, contexts.contexts, marks.marks);
      const chatLists = new Map(), superseded = new Map();
      // A PTY in a Bot's workspace is still a terminal. Match its stable pane and
      // workspace, never its title or an arbitrary terminal from the workspace.
      const resolveTerminal = async row => {
        if (row.terminalId) return row;
        try {
          const { terminal: t } = await read('terminal.resolvePane', { paneKey: row.paneKey, worktreeId: row.workspaceId });
          const [tab, pty, incarnation] = JSON.parse(row.terminalSurface);
          if (t?.worktreeId === row.workspaceId && `${t.tabId}:${t.leafId}` === row.paneKey &&
              typeof t.handle === 'string' && /^term_.+/.test(t.handle) && (tab || (t.connected && t.ptyId)) && (!t.executionHostId || t.executionHostId === 'local') &&
              (!pty || t.ptyId === pty) && (!incarnation || t.incarnationId === incarnation))
            return { ...row, terminalId: t.handle,
              terminalSurface: JSON.stringify([tab, t.ptyId || null, t.incarnationId || null]) };
        } catch { /* A retained tab can outlive its terminal. Never turn it into a chat. */ }
        return row;
      };
      const enrichBot = async row => {
        if (row.terminalPane) return resolveTerminal(row);
        if (row.terminalId || !row.botHome || !row.paneKey || !row.sessionId) return row;
        const bots = roster.bots.filter(bot => bot.hostId === 'local' &&
          `folder:${bot.folderWorkspaceId}` === row.workspaceId && bot.name === row.botName);
        if (bots.length !== 1 || roster.bots.filter(bot => bot.id === bots[0].id).length !== 1) return row;
        const bot = bots[0];
        if (!chatLists.has(bot.id)) chatLists.set(bot.id, read('bots.chats', { botId: bot.id }));
        try {
          const [chats, shown] = await Promise.all([chatLists.get(bot.id),
            read('agent.show', { id: `orca_session_id:${row.sessionId}` })]);
          if (shown.kind === 'terminal' && bare(shown.orcaSessionId) === row.sessionId && shown.places?.length === 1 &&
              shown.places[0].hostId === 'local' && shown.places[0].worktreeId === row.workspaceId && shown.places[0].paneKey === row.paneKey)
            return resolveTerminal({ ...row, terminalPane: true, terminalSurface: '[null,null,null]' });
          const verified = annotateBotHome(row, bot, chats, shown);
          // On /clear, worktree.ps can still contain the predecessor. agent.show
          // resolves the root to its running pane; only discard the old row if
          // that exact successor is independently proven by the roster as well.
          const place = shown.places?.length === 1 && shown.places[0];
          if (!verified.botTargetKey && !row.tabId && currentId(row.paneKey) === row.sessionId &&
              shown.kind === 'chat' && bare(shown.orcaSessionId) && place?.hostId === 'local' &&
              place.worktreeId === row.workspaceId && place.paneKey !== row.paneKey && currentId(place.paneKey))
            superseded.set(row.id, { paneKey: place.paneKey, target: JSON.stringify([bot.id, bare(shown.orcaSessionId)]) });
          const key = verified.botTargetKey && avatarKey(bot);
          if (!key) return verified;
          return { ...verified, botAvatarKey: key };
        } catch { return row; }
      };
      // Bound metadata fanout in large workspaces. Never spawn one connection per row at once.
      for (let start = 0; start < projected.sessions.length; start += 4) {
        const slice = projected.sessions.slice(start, start + 4);
        projected.sessions.splice(start, slice.length, ...await Promise.all(slice.map(enrichBot)));
      }
      if (superseded.size) {
        const removed = new Set();
        projected.sessions = projected.sessions.filter(row => {
          const proof = superseded.get(row.id);
          if (!proof || projected.sessions.filter(candidate => candidate.workspaceId === row.workspaceId &&
              candidate.paneKey === proof.paneKey && candidate.botTargetKey === proof.target).length !== 1) return true;
          removed.add(row.id);
          return false;
        });
        // Never transfer the predecessor's read mark, status or relationships.
        projected.relations = projected.relations.filter(edge => !removed.has(edge.from) && !removed.has(edge.to));
      }
      projected.coverage.botRows = projected.sessions.filter(row => row.botHome && !row.terminalPane && !row.terminalId).length;
      projected.sessions = projectBotFilters(projected.sessions, inventory.worktrees, tabs.snapshots || [], roster.bots);
      ordinary.qualify(projected.sessions, inventory, tabs.snapshots || [], metadata.runtimeId);
      // Include newly qualified closed chats before looking up their own timestamps.
      if (!connect) projected.sessions = readSessionTimestamps(process.env.ORCA_USER_DATA_PATH, projected.sessions);
      const local = new Map(inventory.worktrees.filter(w => w.hostId === 'local').map(w => [w.worktreeId, w]));
      for (const row of projected.sessions) {
        const w = local.get(row.workspaceId);
        if (w?.worktreeInstanceId) row.workspaceInstance = w.worktreeInstanceId;
        if (row.botAvatarKey && row.botTargetKey && row.status !== 'offline') {
          const target = targets.get(row.botAvatarKey) || {
            runtimeId: metadata.runtimeId, workspaceId: row.workspaceId, instance: row.workspaceInstance,
            botId: row.botId, sessions: new Map()
          };
          target.sessions.set(row.sessionId, row.botTargetKey);
          targets.set(row.botAvatarKey, target);
        }
      }
      // Read only metadata for this inventory's unique, verified local Bot chats.
      projected.sessions = annotateChatAttention(projected.sessions, pairs => connect
        ? timing.readChatAttention?.(pairs, now())
        : readChatAttention(process.env.ORCA_USER_DATA_PATH, pairs, now()));
      projected.coverage.unreadUnknown = projected.sessions.filter(row => row.unread === null).length;
      // Inventory calls are serialized by the worker; publish only complete generations.
      avatarTargets = targets;
      paired?.merge(projected, read);
      return projected;
    },
    async open(row, signal, clickedAt) {
      const { metadata, read: call } = await connection();
      const read = (method, params, timeout, lifetime) => call(method, params, timeout,
        signal && lifetime ? AbortSignal.any([signal, lifetime]) : signal ?? lifetime);
      if (row.terminalPane) return { ok: false, exact: false, message: 'This terminal pane has no verified current terminal handle; no chat was opened.' };
      if (paired && row.hostId?.startsWith('runtime:')) return paired.open(row, read, signal);
      const cancelled = () => signal?.aborted === true;
      const failure = message => ({ ok: false, exact: false, message });
      const cancelledResult = () => failure('Navigation cancelled or superseded; no further activation or read mark sent.');
      if (cancelled()) return cancelledResult();
      // bots.chats.open can create the missing tab. Only a uniquely proven,
      // still-current local bot chat gets this exception to the existing-tab rule.
      const restoreBot = !row.tabId && row.botHome && row.navigation === 'bot' && !!row.botTargetKey &&
        currentId(row.paneKey) === row.sessionId && !row.tabOnly;
      const restoreChat = row.canReopenChat === true && !row.botHome && !row.tabId;
      const restore = restoreBot || restoreChat;
      if (row.hostId !== 'local' || row.runtimeId !== metadata.runtimeId || !row.sessionId || (!row.tabId && !restore) || (!row.tabOnly && !currentId(row.paneKey)))
        return { ok: false, exact: false, message: 'Exact chat identity is unavailable; no workspace-only navigation was attempted.' };
      const inv = await read('worktree.ps', { limit: 10000 });
      const homes = inv.worktrees.filter(workspace => workspace.worktreeId === row.workspaceId);
      if (inv.truncated || homes.length !== 1 || homes[0].hostId !== 'local' || (!row.tabOnly && homes[0].agents?.filter(agent => agent.paneKey === row.paneKey).length !== 1))
        return { ok: false, exact: false, message: 'Chat pane changed or became ambiguous; refresh before retrying.' };
      if (restoreChat && !ordinary.check(row, homes[0])) return failure('This saved chat is no longer available in this workspace.');
      const home = homes[0];
      if (row.workspaceInstance && row.workspaceInstance !== home.worktreeInstanceId)
        return failure('Workspace was replaced. Refresh before retrying.');
      const folder = row.workspaceId.startsWith('folder:');
      const target = !folder && home.identity?.key ? `identity:${home.identity.key}` : selector(row.workspaceId);
      if (home.identity?.key && !folder && matchingWorkspaces(inv, target).length !== 1)
        return failure('Workspace identity is ambiguous. Refresh before retrying.');
      const before = await read('session.tabs.list', { worktree: target });
      let selectedTabId = row.tabId;
      const candidates = snapshot => snapshot.tabs.filter(tab => tab.type === 'agent-session' && tab.sessionId === row.sessionId);
      const absent = snapshot => snapshot.worktree === row.workspaceId && candidates(snapshot).length === 0;
      const exactTab = snapshot => {
        const found = candidates(snapshot);
        return snapshot.worktree === row.workspaceId && found.length === 1 && found[0].id === selectedTabId &&
          snapshot.tabs.filter(t => t.id === selectedTabId).length === 1 &&
          (!found[0].agent || !row.ordinaryTarget || found[0].agent === row.provider);
      };
      const exactWorkspace = ps => {
        const matches = ps.worktrees.filter(w => w.worktreeId === row.workspaceId);
        const w = matches[0];
        return !ps.truncated && matches.length === 1 && w.hostId === 'local' &&
          w.identity?.key === home.identity?.key && w.worktreeInstanceId === home.worktreeInstanceId &&
          w.botHome === home.botHome && w.bot === home.bot &&
          (row.tabOnly || w.agents?.filter(agent => agent.paneKey === row.paneKey).length === 1);
      };
      // Paired Bots live in folders. Keep checking the host until the switch is confirmed.
      let checkWindow = false;
      const activeWorkspace = async ps => {
        if (timing.focused) {
          const id = await timing.focused(signal);
          if (!id) return null;
          const local = matchingWorkspaces(ps, id).filter(w => w.hostId === 'local');
          checkWindow ||= id.startsWith('folder:');
          if (paired && checkWindow) return paired.workspace(id, local, read);
          if (checkWindow) {
            // A local-only preference doesn't change which host owns the desktop
            // window. A colliding workspace key alone cannot prove local focus.
            try {
              const window = await require('./paired-bots.cjs').focusedWindow(read);
              if (window === null) return null;
              if (!window || window.hostId !== 'local' || local.length !== 1) return undefined;
              const raw = local[0].worktreeId;
              const expected = raw.startsWith('folder:') ? raw : 'worktree:' + raw;
              return window.workspaceKey === expected ? raw : null;
            } catch {
              // Older local-only hosts can lack window.list. Never fall back
              // during a run known to have had pairing enabled.
              if (pairedWasEnabled) return undefined;
            }
          }
          return local.length === 1 ? local[0].worktreeId : undefined;
        }
        const active = ps.worktrees.filter(workspace => workspace.isActive);
        return active.length === 1 ? active[0].worktreeId : null;
      };
      const matches = restore ? absent(before) : exactTab(before);
      if (!matches || cancelled()) return failure('Exact chat tab is missing or navigation was cancelled.');
      let botProof = null;
      if (row.botHome) {
        const roster = await read('bots.list');
        const bots = roster.bots.filter(bot => bot.hostId === 'local' &&
          `folder:${bot.folderWorkspaceId}` === row.workspaceId && bot.name === homes[0].bot);
        const shown = await read('agent.show', { id: `orca_session_id:${row.sessionId}` });
        if (bots.length !== 1 || roster.bots.filter(bot => bot.id === bots[0].id).length !== 1 ||
            shown.kind !== 'chat' || shown.places?.length !== 1 || shown.places[0].paneKey !== row.paneKey ||
            shown.places[0].hostId !== 'local' || shown.places[0].worktreeId !== row.workspaceId)
          return { ok: false, exact: false, message: 'Bot ownership/current chat identity could not be verified.' };
        const chats = await read('bots.chats', { botId: bots[0].id });
        if (chats.bot !== bots[0].name || chats.chats.filter(chat => bare(chat.id) === bare(shown.orcaSessionId)).length !== 1 ||
            chats.chats.filter(chat => bare(chat.id) === bare(shown.orcaSessionId) && chat.closed === false).length !== 1)
          return { ok: false, exact: false, message: 'Bot chat root is missing, closed or ambiguous.' };
        if (row.botTargetKey && row.botTargetKey !== JSON.stringify([bots[0].id, bare(shown.orcaSessionId)]))
          return failure('Bot or chat identity changed since this row was listed; refresh before retrying.');
        botProof = { id: bots[0].id, name: bots[0].name, root: bare(shown.orcaSessionId) };
      }
      let origin = await activeWorkspace(inv);
      for (let i = 0; paired && timing.focused && origin === null && i < 8; i++) {
        await pause(signal);
        if (cancelled()) return cancelledResult();
        origin = await activeWorkspace(inv);
      }
      if (paired && timing.focused && origin === null) return failure('Workspace focus is not ready. Focus Orca and retry.');
      if (origin === undefined) return failure('Focused workspace is ambiguous or missing. Refresh before retrying.');
      if (origin !== row.workspaceId && !row.botHome) {
        if (cancelled()) return cancelledResult();
        const activated = folder && timing.openFolder
          ? { activated: await timing.openFolder(row.workspaceId, signal) }
          : await read('worktree.activate', { worktree: target, navigation: 'host' });
        if (activated.activated !== true || (activated.worktreeId && activated.worktreeId !== row.workspaceId) ||
            (activated.hostWindow && activated.hostWindow !== 'requested'))
          return failure('Orca did not accept this workspace in the desktop window. Refresh and try again.');
        // activated:true acknowledges delivery, not renderer selection. A tab focus
        // sent now can be ignored as a courtesy reveal of an inactive workspace.
        // Wait for the host to actually select it; never repeat the mutation.
        const deadline = now() + 9000;
        let ready = false;
        do {
          if (cancelled()) return cancelledResult();
          // Poll the small focused context, not the full PTY inventory. Recheck
          // the complete workspace and tab below before any further mutation.
          const ps = timing.focused ? inv : await read('worktree.ps', { limit: 10000 }, 3000);
          if (cancelled()) return cancelledResult();
          if (!exactWorkspace(ps)) return failure('Chat pane changed while opening its workspace; no tab activation sent.');
          const active = await activeWorkspace(ps);
          if (now() >= deadline || active === undefined) break;
          if (active === row.workspaceId) { ready = true; break; }
          if (active && active !== origin) return failure('Another workspace was selected; pending tab activation cancelled.');
          await pause(signal);
        } while (now() < deadline);
        if (!ready) return failure('Workspace selection was not confirmed. Refresh and retry once Orca has switched.');
      }
      if (cancelled()) return cancelledResult();
      // Revalidate after the asynchronous workspace switch. Preserve a newer tab
      // pick instead of overwriting it with the old panel click.
      const readyTabs = await read('session.tabs.list', { worktree: target }, 3000);
      if (cancelled()) return cancelledResult();
      if (!(restore ? absent(readyTabs) : exactTab(readyTabs))) return failure('Exact chat tab changed before activation; refresh before retrying.');
      if (readyTabs.activeTabId !== before.activeTabId && readyTabs.activeTabId !== row.tabId)
        return failure('Another tab was selected; pending activation cancelled.');
      const readyWorkspace = await read('worktree.ps', { limit: 10000 }, 3000);
      if (cancelled()) return cancelledResult();
      const readyActive = await activeWorkspace(readyWorkspace);
      if (cancelled()) return cancelledResult();
      if (!exactWorkspace(readyWorkspace) || (!botProof && readyActive !== row.workspaceId) ||
          (botProof && readyActive !== row.workspaceId && readyActive !== origin))
        return failure('Workspace selection changed before tab activation; navigation cancelled.');
      if (botProof) {
        // Same official Bot opener as `orca bot chats open`, with the original Deck's root/current fencing.
        const opened = await read('bots.chats.open', { bot: botProof.id, chatId: botProof.root, focus: true });
        if (opened.focused !== true || opened.bot !== botProof.name || opened.chatId !== botProof.root || opened.sessionId !== row.sessionId)
          return { ok: false, exact: false, message: 'Bot opener did not confirm the exact current chat; no request repeated.' };
      } else if (restoreChat) {
        // Last possible check of the PRIMARY KEY, provider and local workspace; never a title/provider handle.
        if (!ordinary.check(row, readyWorkspace.worktrees.find(w => w.worktreeId === row.workspaceId)) || cancelled())
          return failure('Saved chat identity changed; no reopen was requested.');
        const opened = await read('agentSession.reveal', { sessionId: row.sessionId });
        if (opened?.ok !== true || opened?.sessionId !== row.sessionId || opened.workspaceId !== row.workspaceId ||
            opened.agent !== row.provider || opened.readable !== true)
          return failure('Orca could not reopen the exact saved chat. No new chat was created.');
      } else await read('session.tabs.activate', { worktree: target, tabId: row.tabId, navigation: 'host', intent: 'user' });
      // Readback, never a repeat mutation. Require two consecutive exact samples:
      // the first selection publication may still be followed by workspace restore.
      let lastWorkspace, lastTabs;
      let confirmed = 0;
      let reachedWorkspace = !botProof || origin === row.workspaceId;
      const deadline = now() + 6000;
      do {
        if (cancelled()) return cancelledResult();
        const after = await read('session.tabs.list', { worktree: target }, 3000);
        const ps = await read('worktree.ps', { limit: 10000 }, 3000);
        if (cancelled()) return cancelledResult();
        if (restore && !selectedTabId && after.worktree === row.workspaceId) {
          const found = candidates(after);
          if (found.length === 1 && found[0].id) selectedTabId = found[0].id;
        }
        const awaitingTab = restore && !selectedTabId && absent(after);
        if ((!awaitingTab && !exactTab(after)) || !exactWorkspace(ps)) return failure('Exact chat identity changed after activation; success cannot be confirmed.');
        const active = await activeWorkspace(ps);
        if (now() >= deadline || active === undefined) break;
        const workspaceActive = active === row.workspaceId;
        if (workspaceActive) reachedWorkspace = true;
        else if (reachedWorkspace || (active && active !== origin))
          return failure('Another workspace was selected; navigation confirmation cancelled.');
        if (after.activeTabId !== selectedTabId && (confirmed || after.activeTabId !== readyTabs.activeTabId))
          return failure('Another tab was selected; navigation confirmation cancelled.');
        confirmed = selectedTabId && after.activeTabId === selectedTabId && workspaceActive ? confirmed + 1 : 0;
        lastWorkspace = ps; lastTabs = after;
        if (confirmed >= 2) break;
        await pause(signal);
      } while (now() < deadline);
      if (cancelled()) return cancelledResult();
      if (confirmed < 2) return failure('Tab activation was requested once, but stable active tab/workspace readback did not confirm it.');
      if (botProof) {
        const shown = await read('agent.show', { id: `orca_session_id:${row.sessionId}` });
        if (bare(shown.orcaSessionId) !== botProof.root || shown.kind !== 'chat' || shown.places?.length !== 1 ||
            shown.places[0].paneKey !== row.paneKey || shown.places[0].worktreeId !== row.workspaceId || shown.places[0].hostId !== 'local')
          return { ok: false, exact: false, message: 'Bot identity changed after activation; success cannot be confirmed.' };
        if (cancelled()) return cancelledResult();
        const finalTabs = await read('session.tabs.list', { worktree: target }, 3000);
        const finalWorkspace = await read('worktree.ps', { limit: 10000 }, 3000);
        if (cancelled()) return cancelledResult();
        if (!exactTab(finalTabs) || finalTabs.activeTabId !== selectedTabId || !exactWorkspace(finalWorkspace) || await activeWorkspace(finalWorkspace) !== row.workspaceId)
          return failure('Bot selection changed during identity confirmation; no read mark sent.');
        lastWorkspace = finalWorkspace; lastTabs = finalTabs;
      }
      // Only the exact selected pane may be acknowledged, and only after all
      // readbacks confirmed it. Failed/unconfirmed navigation never clears unread.
      if (cancelled()) return cancelledResult();
      const latestTurn = row.tabOnly
        ? lastTabs?.tabs.find(t => t.id === row.tabId)?.chatStatus?.mainAgent?.stateStartedAt
        : lastWorkspace?.worktrees.find(w => w.worktreeId === row.workspaceId)?.agents?.find(a => a.paneKey === row.paneKey)?.stateStartedAt;
      if (row.status !== 'unknown' && row.paneKey && Number.isSafeInteger(clickedAt) && clickedAt > 0 &&
          clickedAt === row.stateChangedAt && clickedAt === latestTurn) {
        await read('agentActivity.setRead', { paneKeys: [row.paneKey], read: true,
          upToTimestamp: clickedAt }).catch(() => undefined);
      }
      return { ok: true, exact: true, message: 'Orca confirmed the exact chat tab and workspace.' };
    },
  };
}
module.exports = { createLocalRuntime, projectInventory, markedUnread, currentId, statusOf, annotateBotHome };
