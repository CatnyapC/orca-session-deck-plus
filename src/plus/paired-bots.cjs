'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { safePath, uuid } = require('./metadata.cjs');
const { avatarKey, createBotAvatarCache } = require('./bot-avatar.cjs');

// Resolve only modules shipped next to the desktop verified by connectLocal.
function desktop() {
  const resources = process.platform === 'win32' ? path.join(path.dirname(process.execPath), 'resources')
    : process.execPath.replace(/\/Contents\/(?:MacOS\/Orca|Frameworks\/Orca Helper\.app\/Contents\/MacOS\/Orca Helper)$/, '/Contents/Resources');
  const root = path.join(resources, 'app.asar.unpacked', 'out');
  const store = path.join(root, 'shared/remote-runtime/host-store/runtime-environment-store');
  const cli = path.join(root, 'cli/runtime/client.js');
  if (![store + '-execution.js', store + '.js', cli].every(safePath)) throw Error();
  const placement = require(store + '-execution.js');
  if (!placement.environmentStoreRunsInline()) placement.useInlineEnvironmentStoreForCli();
  const { listEnvironments } = require(store + '.js');
  const { RuntimeClient } = require(cli);
  const profile = process.env.ORCA_USER_DATA_PATH;
  return {
    list: () => listEnvironments(profile),
    client: id => new RuntimeClient(profile, 3000, null, id),
    mascot(id) {
      const dir = path.join(root, 'renderer/assets');
      const name = one(fs.readdirSync(dir).filter(f => /^([A-Z]\d)-[\w-]{8}\.webp$/.exec(f)?.[1] === id));
      if (!name) return null;
      const file = path.join(dir, name);
      if (!safePath(file) || fs.statSync(file).size > 640 * 1024) return null;
      return 'data:image/webp;base64,' + fs.readFileSync(file).toString('base64');
    }
  };
}

const one = list => list.length === 1 ? list[0] : null;
const clean = s => typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 160) : '';
const owner = (bots, workspace) => one(bots.filter(b => b.hostId === 'local' && 'folder:' + b.folderWorkspaceId === workspace));
const mascot = bot => /^mascot:([A-Z]\d)$/.exec(bot.avatar)?.[1];
function portrait(host, bot) {
  const version = mascot(bot) || avatarKey(bot);
  return version && createHash('sha256').update(JSON.stringify([host.id, host.runtimeId, host.pairingRevision,
    bot.folderWorkspaceId, bot.id, version])).digest('hex');
}

// null: focus not published yet. undefined: no unambiguous main window.
async function focusedWindow(read) {
  const { windows } = await read('window.list', {}, 1400);
  const live = windows.filter(w => w.live);
  if (!live.length) return null;
  const w = one(live);
  if (w?.kind !== 'main') return undefined;
  return w.focused ? w.view?.activeWorkspace ?? null : null;
}

function createPairedBots({ authorize: allowed, changed, focused, statusOf, currentId, pause, api }) {
  const avatars = createBotAvatarCache();
  const entries = new Map();
  let next = 0, busy = false, error;
  const lifetime = new AbortController();
  const live = () => lifetime.signal.throwIfAborted();
  const authorize = async write => !lifetime.signal.aborted && await allowed(write) && !lifetime.signal.aborted;
  async function desktopRead(read, method, params, timeout) {
    live();
    const result = await read(method, params, timeout, lifetime.signal);
    live();
    return result;
  }
  const readWindow = read => focusedWindow((...args) => desktopRead(read, ...args));
  async function hosts() {
    if (!await authorize(false)) throw Error();
    api ??= desktop();
    const list = await api.list();
    lifetime.signal.throwIfAborted();
    return list.filter(h => uuid(h.id) && uuid(h.runtimeId) && Number.isSafeInteger(h.pairingRevision))
      .map(({ id, name, runtimeId, pairingRevision }) => ({ id, name: clean(name) || id, runtimeId, pairingRevision }));
  }
  async function resolve(row) {
    return one((await hosts()).filter(h => 'runtime:' + h.id === row.hostId &&
      h.runtimeId === row.runtimeId && h.pairingRevision === row.pairingRevision));
  }
  function reader(host) {
    const rpc = api.client(host.id);
    return async (method, params = {}) => {
      if (!await authorize(false)) throw Error();
      const frame = await rpc.call(method, params);
      if (lifetime.signal.aborted || frame._meta.runtimeId !== host.runtimeId) throw Error();
      return frame.result;
    };
  }
  async function load(host, read) {
    live();
    const call = reader(host);
    const [ps, { bots }, { snapshots }] = await Promise.all([
      call('worktree.ps', { limit: 10000 }), call('bots.list'), desktopRead(read, 'layout.getRemoteSnapshots', {}, 3000)
    ]);
    live();
    const rows = [];
    const counts = new Map();
    for (const w of ps.worktrees) {
      if (w.hostId !== 'local' || w.botHome !== true || !/^folder:/.test(w.worktreeId) || !uuid(w.worktreeId.slice(7))) continue;
      const bot = owner(bots, w.worktreeId);
      if (!bot || !uuid(bot.id) || bot.name !== w.bot || bots.filter(b => b.id === bot.id).length !== 1) continue;
      const name = '[' + host.name + '] ' + clean(bot.name);
      const botAvatarKey = portrait(host, bot);
      const layout = snapshots[host.id]?.workspaces?.[w.worktreeId];
      for (const agent of w.agents) {
        const sid = agent.orcaSessionId;
        if (!uuid(sid) || typeof agent.paneKey !== 'string' || agent.paneKey.length > 256 || currentId(agent.paneKey) !== sid) continue;
        counts.set(sid, (counts.get(sid) || 0) + 1);
        const tabId = 'agent-session:' + sid;
        const tab = one((layout?.tabs || []).filter(t => t.type === 'agent-session' && t.sessionId === sid && t.id === tabId));
        rows.push({
          id: JSON.stringify(['plus/paired', host.id, host.pairingRevision, host.runtimeId, bot.id, w.worktreeId, sid, agent.paneKey]),
          source: 'orca', hostId: 'runtime:' + host.id, runtimeId: host.runtimeId, pairingRevision: host.pairingRevision,
          workspaceId: w.worktreeId, workspace: name, botHome: true, botId: bot.id, botName: name, pausedBot: bot.paused === true,
          botAvatarKey, remoteLabel: name, onlyChat: !ps.truncated && w.agents.length === 1, titleExact: true,
          title: clean(tab?.customTitle || tab?.title || agent.conversationName) || sid.slice(0, 8),
          provider: clean(agent.agentType) || 'agent', sessionId: sid, terminalId: null, tabId, navigation: 'bot',
          stateChangedAt: Number(agent.stateStartedAt) || 0, status: statusOf(agent),
          unread: typeof agent.activity?.unread === 'boolean' ? agent.activity.unread : null
        });
      }
    }
    return { rows: rows.filter(r => counts.get(r.sessionId) === 1), warning: ps.truncated && host.name + ': Bot list incomplete.' };
  }
  async function refresh(read) {
    if (lifetime.signal.aborted || busy || Date.now() < next) return;
    busy = true;
    try {
      const list = await hosts();
      error = null;
      for (const [id, entry] of entries) {
        if (!list.some(h => h.id === id && h.runtimeId === entry.runtimeId && h.pairingRevision === entry.pairingRevision)) {
          entries.delete(id);
          changed?.();
        }
      }
      await Promise.all(list.map(async host => {
        let entry;
        try { entry = { ...host, ...await load(host, read) }; }
        catch { entry = { ...host, rows: [], offline: host.name }; }
        if (!lifetime.signal.aborted) {
          entries.set(host.id, entry);
          changed?.();
        }
      }));
    } catch {
      if (lifetime.signal.aborted) return;
      error = 'Paired computers unavailable.';
      entries.clear();
      changed?.();
    } finally { busy = false; next = Date.now() + 12000; }
  }
  // Orca can update caller navigation without switching the visible chat.
  async function active(workspaceId, sessions, read) {
    lifetime.signal.throwIfAborted();
    const row = one(sessions.filter(r => r.workspaceId === workspaceId));
    if (!row?.onlyChat || row.status === 'offline') return null;
    const window = await readWindow(read);
    if (window?.hostId !== row.hostId || window.workspaceKey !== workspaceId) return null;
    const { snapshots } = await desktopRead(read, 'layout.getRemoteSnapshots', {}, 2000);
    const w = snapshots[row.hostId.slice(8)]?.workspaces?.[workspaceId];
    if (w?.worktree !== workspaceId || w.activeTabId !== row.tabId) return null;
    const tab = one(w.tabs);
    return tab?.isActive && tab.type === 'agent-session' && tab.id === row.tabId &&
      tab.sessionId === row.sessionId ? row.id : null;
  }
  return {
    dispose() { lifetime.abort(); entries.clear(); error = null; changed = null; },
    active,
    async workspace(id, local, read) {
      const window = await readWindow(read);
      if (!window) return window;
      const { hostId, workspaceKey } = window;
      if (hostId === 'local') {
        if (local.length > 1) return undefined;
        const raw = one(local)?.worktreeId;
        return raw && workspaceKey === (raw.startsWith('folder:') ? raw : 'worktree:' + raw) ? raw : null;
      }
      // A paired origin may have no cached layout. Never use it as a local target.
      if (workspaceKey !== id) return null;
      if (!hostId?.startsWith('runtime:')) return undefined;
      const entry = entries.get(hostId.slice(8));
      const rows = entry?.rows.filter(r => r.workspaceId === id);
      if (!rows?.length) return null;
      if (new Set(rows.map(r => r.botId)).size !== 1 || !await resolve({ ...entry, hostId })) return undefined;
      return JSON.stringify([hostId, id]);
    },
    merge(data, read) {
      if (lifetime.signal.aborted) return;
      void refresh(read);
      if (error) data.warnings.push(error);
      for (const { rows, warning, offline } of entries.values()) {
        if (offline) (data.offlineDevices ??= []).push(offline);
        if (warning) data.warnings.push(warning);
        data.sessions.push(...rows);
        const homes = new Set(rows.map(r => r.workspaceId)).size;
        data.coverage.botRows += rows.length;
        data.coverage.agentRows += rows.length;
        data.coverage.botHomes += homes;
        data.coverage.workspaces += homes;
        data.coverage.unreadUnknown += rows.filter(r => r.unread === null).length;
      }
    },
    async avatar(row) {
      const host = await resolve(row);
      if (!host || !row.botAvatarKey) return null;
      const call = reader(host);
      const current = async () => {
        const bot = owner((await call('bots.list')).bots, row.workspaceId);
        return bot?.id === row.botId && portrait(host, bot) === row.botAvatarKey ? bot : null;
      };
      const bot = await current();
      if (!bot || lifetime.signal.aborted) return null;
      const builtin = mascot(bot);
      if (builtin) return api.mascot(builtin);
      const src = await avatars(row.botAvatarKey, async () => {
        const image = await call('bots.avatar.read', { botId: row.botId });
        return await current() ? image : null;
      });
      return !lifetime.signal.aborted && await resolve(row) ? src : null;
    },
    async open(row, read, signal) {
      const fail = { ok: false, exact: false, message: 'Remote Bot unavailable or selection unconfirmed. Refresh and retry.' };
      try {
        const host = await resolve(row);
        if (!host || signal?.aborted) return fail;
        const fresh = (await load(host, read)).rows.find(r => r.id === row.id);
        if (!fresh || !await readWindow(read) || !await resolve(fresh) || lifetime.signal.aborted || signal?.aborted) return fail;
        // Reveal on this desktop. A remote focus request would switch the other computer.
        const { reveal } = await desktopRead(read, 'terminal.reveal', {
          executionHostId: fresh.hostId, worktreeId: fresh.workspaceId, tabId: fresh.tabId
        }, 3000);
        if (!reveal?.navigated || reveal.executionHostId !== fresh.hostId ||
            reveal.worktreeId !== fresh.workspaceId || reveal.tabId !== fresh.tabId) return fail;
        for (let i = 0; fresh.onlyChat && i < 24 && !signal?.aborted; i++) {
          await pause(signal);
          if (signal?.aborted || lifetime.signal.aborted) return fail;
          if (await active(fresh.workspaceId, [fresh], read) === fresh.id &&
              await focused(signal) === fresh.workspaceId && !signal?.aborted) {
            const currentHost = await resolve(fresh);
            if (!currentHost || signal?.aborted) return fail;
            const current = (await load(currentHost, read)).rows.find(r => r.id === fresh.id);
            if (!current?.onlyChat || signal?.aborted ||
                await active(current.workspaceId, [current], read) !== current.id ||
                await focused(signal) !== current.workspaceId || !await resolve(current) || signal?.aborted) break;
            return { ok: true, exact: true, message: 'Selected ' + current.remoteLabel + ' · ' + current.title };
          }
        }
        return { ok: false, exact: false, message: 'Chat selection unconfirmed. Check the Orca sidebar for “' + fresh.title + '”.' };
      } catch { /* Do not expose transport errors to the panel. */ }
      return fail;
    }
  };
}
module.exports = { createPairedBots, focusedWindow };
