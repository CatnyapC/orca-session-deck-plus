'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (['../../filter-settings', './session-window'].includes(specifier) && context.parentURL?.includes('/src/plus/classic/'))
      return next(specifier + '.ts', context);
    return next(specifier, context);
  }
});
const { inactiveBotRows } = require('../src/plus/classic/inactive-bots.ts');
const { readControls } = require('../src/plus/classic/light-visuals.ts');
const { counts, visibleSessions } = require('../src/plus/classic/model.ts');
hook.deregister();

const now = Date.UTC(2026, 11, 9, 12);
const bot = { id: 'bot', botId: 'b', botHome: true, botHomeChat: true, workspaceId: 'home', botNeedsYou: false,
  status: 'done', unread: false, stateChangedAt: now - 7200000, lastMessageAt: now - 7200000 };
const child = { ...bot, id: 'child', botId: undefined, botHome: false, botHomeChat: false, workspaceId: 'project' };
const parentLink = { from: bot.id, to: child.id, kind: 'parent' };

test('30 minutes applies independently to every Bot chat, worker and unknown tab even when siblings are active', () => {
  const edge = now - 30 * 60000;
  const recent = { ...bot, id: 'recent', lastMessageAt: edge };
  const stale = { ...bot, id: 'old', lastMessageAt: edge - 1, stateChangedAt: now, unread: true };
  const gray = { ...child, id: 'gray', status: 'unknown', lastMessageAt: null, stateChangedAt: now, unread: null };
  const rows = [recent, stale, gray, { ...gray, id: 'new', createdAt: now },
    { ...child, lastMessageAt: edge - 1 }, { ...child, id: 'fresh-worker', lastMessageAt: now },
    { ...stale, id: 'error', status: 'error' }, { ...stale, id: 'future', lastMessageAt: now + 5000 },
    { ...stale, id: 'working', status: 'working' }, { ...stale, id: 'waiting', status: 'waiting' },
    { ...stale, id: 'attention', botNeedsYou: true }];
  const visible = time => visibleSessions(rows, 'all', '30', time).map(row => row.id);
  assert.deepEqual(visible(now), ['recent', 'new', 'fresh-worker', 'working', 'waiting', 'attention']);
  assert.deepEqual(visible(now + 1), ['new', 'fresh-worker', 'working', 'waiting', 'attention']);
  assert.deepEqual(visibleSessions(rows, 'all', 'all', now), rows);
  assert.deepEqual(visibleSessions(rows, 'unknown', '30', now).map(r => r.id), ['new']);
});

test('the Bot activity window is opt-in; old sleep preference is deliberately retired', () => {
  assert.equal(readControls(null).completed, '60');
  assert.equal(readControls({ hideSleepingBots: true }).hideInactiveBots, false);
  const prefs = readControls({ completed: '180', hideInactiveBots: true, hidePausedBots: true, hideSleepingWorkers: true });
  assert.equal(prefs.completed, '180');
  assert.ok(prefs.hideInactiveBots && prefs.hidePausedBots && prefs.hideSleepingWorkers);
  for (const [range, hidden] of [['30', true], ['60', true], ['180', false], ['all', false], ['hide', false]]) {
    assert.equal(inactiveBotRows([bot, child], [parentLink], range, now, null).has(bot.id), hidden);
  }
});

test('never hide a Bot with an unknown, active, recent or selected associated session', () => {
  const hide = (rows, selected = null) => inactiveBotRows(rows, [parentLink], '60', now, selected).has(bot.id);
  assert.equal(hide([bot, child]), true);
  for (const changes of [{ lastMessageAt: now }, { lastMessageAt: null }, { unread: true }, { unread: null }, { status: 'working' }, { status: 'waiting' }, { status: 'unknown' }]) {
    assert.equal(hide([{ ...bot, ...changes }, child]), false);
    assert.equal(hide([bot, { ...child, ...changes }]), false);
  }
  for (const attention of [true, null, undefined]) assert.equal(hide([{ ...bot, botNeedsYou: attention }]), false);
  for (const current of [bot.id, child.id]) assert.equal(hide([bot, child], current), false);
  assert.equal(hide([bot, { ...bot, id: 'unmatched', botId: undefined }]), false);
});

test('inactivity must not hide a side chat with Needs You or unknown attention', () => {
  const side = { ...bot, id: 'side', botHomeChat: false };
  const hidden = rows => [...inactiveBotRows(rows, [], '60', now, null)];
  assert.deepEqual(hidden([bot, side]), ['bot', 'side']);
  for (const attention of [true, null, undefined]) {
    assert.deepEqual(hidden([bot, { ...side, botNeedsYou: attention }]), []);
  }
});

test('Needs You stays visible through Waiting/time filters, while working counts remain accurate', () => {
  const active = { ...bot, status: 'working', botNeedsYou: true };
  const done = { ...bot, status: 'done', botNeedsYou: true };
  const wait = { ...bot, status: 'waiting', botNeedsYou: true };
  assert.deepEqual(visibleSessions([active, done, wait, bot], 'waiting', 'hide', now), [active, done, wait]);
  assert.equal(counts([active, done, wait, bot]).waiting, 3);
  assert.equal(counts([active, done, wait, bot]).working, 1);
});
