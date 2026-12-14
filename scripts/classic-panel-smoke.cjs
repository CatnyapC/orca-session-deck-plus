// Optional real Chromium regression for the actual HTML panel source. No live Orca data.
// DECK_TEST_PLAYWRIGHT / DECK_TEST_ESBUILD can name an existing local install.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { chromium } = require(process.env.DECK_TEST_PLAYWRIGHT || 'playwright');
const esbuild = require(process.env.DECK_TEST_ESBUILD || 'esbuild');
const root = join(__dirname, '../src/plus/classic');
const { createLocalRuntime } = require('../src/plus/local-runtime.cjs');

async function clickUnknownChat(page) {
  let focus = 'identity:a', activeTabId = 'old';
  const calls = [];
  const runtime = createLocalRuntime(async () => ({ metadata: { runtimeId: 'fixture' }, read: async (method, params) => {
    const worktrees = ['a', 'b'].map(key => ({
      worktreeId: `workspace-${key}`, displayName: 'Example', identity: { key }, hostId: 'local', agents: [], isActive: key === 'a',
    }));
    const snapshots = worktrees.map(({ worktreeId }) => ({
      worktree: worktreeId, activeTabId, tabs: [{ id: 'chat', sessionId: `session-${worktreeId}`,
        type: 'agent-session', title: 'Example Chat', agent: 'opencode2' }],
    }));
    switch (method) {
      case 'worktree.ps': return { worktrees };
      case 'session.tabs.listAll': return { snapshots };
      case 'bots.list': return { bots: [] };
      case 'agentActivity.orchestration': case 'agentActivity.marks': return {};
      case 'session.tabs.list': return snapshots[1];
      case 'worktree.activate':
        calls.push(params.worktree);
        focus = params.worktree;
        return { activated: true, hostWindow: 'requested', worktreeId: 'workspace-b' };
      case 'session.tabs.activate':
        calls.push([params.worktree, params.tabId]);
        activeTabId = params.tabId;
        return snapshots[1];
      default: calls.push(method); throw Error(method);
    }
  }}), { focused: async () => focus });
  const inventory = await runtime.inventory();
  const target = inventory.sessions[1];
  await page.exposeFunction('openSynthetic', ({ id, reviewTurn }) => {
    assert.equal(id, target.id);
    return runtime.open(target, new AbortController().signal, reviewTurn);
  });
  await page.evaluate(data => {
    const request = window.orca.plugin.request;
    window.orca.plugin.request = (name, input, options) => name === 'deck.open'
      ? window.openSynthetic(input) : request(name, input, options);
    Object.assign(window.fixture, data);
    window.callbacks.forEach(fn => fn(window.fixture));
  }, inventory);
  const button = page.locator(await page.evaluate(id => `.light-button[data-id="${CSS.escape(id)}"]`, target.id));
  await button.hover();
  assert.match(await page.locator('#tooltip').innerText(), /Unknown \/ Unread state unknown\nNo confirmed activity/);
  await button.press('Enter');
  await page.waitForFunction(() => document.querySelector('#feedback').textContent.includes('confirmed the exact chat'));
  assert.deepEqual(calls, ['identity:b', ['identity:b', 'chat']]);
}
const row = (id, botHome, unread) => ({ id, title: id, botHome, unread, source: 'orca',
  workspaceId: botHome ? 'bot' : 'workers', workspace: 'Fixture', hostId: 'local', provider: 'test',
  sessionId: id, terminalId: null, tabId: id, titleExact: true, status: 'done', stateChangedAt: Date.now() });
const snapshot = { sessions: [row('parent', true, false), row('owner', true, null),
  row('unread', false, true), row('read', false, false), row('unknown', false, null)],
  checkedAt: Date.now(), focusedWorkspaceId: null,
  warnings: ['1 saved chat tabs have no workspace in the live inventory; omitted rather than guessing their owner.'], error: null,
  coverage: { workspaces: 185, agentRows: 5, missing: 0, remote: 0, ambiguous: 0, noTab: 0, unreadUnknown: 2, botHomes: 1, botRows: 2, openChatTabs: 5 },
  relations: [{ from: 'parent', to: 'unread', kind: 'parent', label: 'Verified creating session' },
    { from: 'owner', to: 'read', kind: 'owner', label: 'Verified Bot owner; exact creating chat unknown' }] };
Object.assign(snapshot.sessions[0], { title: '主聊天', botHomeChat: true, botName: 'Fixture Bot', sleepingBot: true });
Object.assign(snapshot.sessions[1], { title: 'Home', botHomeChat: false, botName: 'Fixture Bot', pausedBot: true });
Object.assign(snapshot.sessions[2], { branch: 'refs/heads/feature/deck' });
const recent = Date.now() - 60000;
Object.assign(snapshot.sessions[2], { createdAt: recent, lastMessageAt: recent + 300 });
Object.assign(snapshot.sessions[3], { createdAt: recent + 100, lastMessageAt: recent + 200, sleepingWorker: true });
let avatarFile = 'fixture.png';
const avatarPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
(async () => {
  const bundle = await esbuild.build({ entryPoints: [join(root, 'dots.ts')], bundle: true, write: false, format: 'esm', platform: 'browser' });
  const init = `window.fixture=${JSON.stringify(snapshot)};window.currentSession='parent';window.callbacks=[];window.orca={plugin:{request:async(name)=>name==='deck.active'?{id:window.currentSession}:name==='deck.open'?{ok:false,exact:false,message:'Fixture failed activation'}:window.fixture,on:(_,fn)=>{window.callbacks.push(fn);return{dispose(){}}}}};window.fixtureUpdate=(id,unread)=>{window.fixture.sessions=window.fixture.sessions.map(r=>r.id===id?{...r,unread}:r);window.callbacks.forEach(fn=>fn(window.fixture))};`;
  const server = createServer((request, response) => {
    if (request.url === '/dots.ts') { response.setHeader('Content-Type', 'text/javascript'); response.end(bundle.outputFiles[0].text); }
    else if (request.url === '/dots.css') { response.setHeader('Content-Type', 'text/css'); response.end(readFileSync(join(root, 'dots.css'))); }
    else if (request.url === '/bot-layout.local.json') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify([{ homeWorkspaceId: 'bot', avatar: avatarFile, children: [] }])); }
    else if (request.url.startsWith('/avatars/')) { response.setHeader('Content-Type', 'image/png'); response.end(avatarPng); }
    else { response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(readFileSync(join(root, 'dots.html'), 'utf8').replace('<head>', `<head><script>${init}</script>`)); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.DECK_TEST_CHROMIUM ? { executablePath: process.env.DECK_TEST_CHROMIUM } : {}) });
    const page = await browser.newPage({ viewport: { width: 515, height: 965 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      if (!localStorage.getItem('session-deck.controls.v1')) {
        localStorage.setItem('session-deck.controls.v1', JSON.stringify({ focused: true }));
      }
    });
    let releaseLayout;
    const layoutReady = new Promise(resolve => { releaseLayout = resolve; });
    await page.route('**/bot-layout.local.json', async route => { await layoutReady; await route.continue(); });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.locator('[data-id="unread"]').waitFor();
    assert.equal(await page.locator('[data-id="unread"]').evaluate(node => getComputedStyle(node).userSelect), 'none');
    await page.locator('#search').fill('unread');
    assert.deepEqual(await page.locator('#search').evaluate(input => {
      input.select();
      return [input.selectionStart, input.selectionEnd];
    }), [0, 6]);
    await page.locator('#search').fill('');
    const settings = page.getByRole('button', { name: 'Settings' });
    assert.equal(await page.locator('#settings-options').isVisible(), false);
    assert.equal(await page.locator('#search').isVisible(), true);
    const border = () => page.locator('#settings-options').evaluate(node => getComputedStyle(node).borderBottomWidth);
    assert.equal(await border(), '0px');
    await settings.click();
    assert.equal(await border(), '1px');
    assert.equal(await settings.getAttribute('aria-expanded'), 'true');
    await page.locator('#layout').focus();
    await page.keyboard.press('Escape');
    assert.equal(await settings.getAttribute('aria-expanded'), 'false');
    assert.equal(await border(), '0px');
    assert.equal(await settings.evaluate(node => node === document.activeElement), true);
    await settings.click();
    await page.locator('[data-id="parent"][aria-current="true"]').waitFor();
    assert.equal(await page.locator('[data-id="parent"] .session-name').evaluate(node => {
      const style = getComputedStyle(node);
      return style.borderBottomWidth === '1px' && style.borderBottomColor === style.color;
    }), true);
    await page.evaluate(() => { window.currentSession = 'owner'; });
    await page.locator('[data-id="owner"][aria-current="true"]').waitFor();
    assert.equal(await page.locator('[aria-current="true"]').count(), 1);
    await page.locator('#show-names').uncheck();
    assert.deepEqual(await page.locator('[data-id="owner"]').evaluate(node => {
      const style = getComputedStyle(node, '::after');
      return [style.width, style.height, style.top, style.left, style.translate, style.clipPath, style.backgroundColor];
    }), ['7px', '6px', '-2px', '16px', '-50%', 'polygon(0px 0px, 100% 0px, 50% 100%)', 'rgb(230, 121, 125)']);
    await page.locator('#show-names').check();
    await page.evaluate(() => {
      Object.assign(window.fixture.sessions[0], { botNeedsYou: true, status: 'working' });
      window.callbacks.forEach(fn => fn(window.fixture));
    });
    assert.equal(await page.locator('[data-id="parent"]').getAttribute('data-state'), 'waiting');
    assert.match(await page.locator('[data-id="parent"]').getAttribute('aria-label'), /Needs you · Working/);
    assert.equal(await page.locator('[data-id="owner"]').getAttribute('data-state'), 'done');
    await page.locator('#state').selectOption('waiting');
    assert.equal(await page.locator('[data-id="parent"]').count(), 1);
    assert.equal(await page.locator('[data-id="owner"]').count(), 0);
    await page.locator('#state').selectOption('all');
    await page.evaluate(() => {
      Object.assign(window.fixture.sessions[0], { botNeedsYou: false, status: 'done' });
      window.callbacks.forEach(fn => fn(window.fixture));
    });
    assert.equal(await page.locator('[data-id="parent"]').getAttribute('data-state'), 'done');
    await page.evaluate(() => { window.currentSession = null; });
    await page.locator('[aria-current="true"]').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#inventory-count').textContent(), '5 / 5 sessions');
    assert.deepEqual(await page.locator('#filters input, #filters select').evaluateAll(nodes => nodes.map(node => node.id)),
      ['layout', 'sort', 'show-names', 'show-connections', 'paired', 'offline-notices', 'state', 'completed',
        'hide-inactive-bots', 'hide-paused-bots', 'hide-sleeping-workers', 'search']);
    const settingsBox = await page.locator('#settings-options').boundingBox();
    const searchBox = await page.locator('#search').boundingBox();
    assert.ok(settingsBox.y + settingsBox.height <= searchBox.y);
    assert.equal(await page.locator('#filters').evaluate(node => getComputedStyle(node).borderBottomWidth), '0px');
    assert.equal(await page.locator('#hide-inactive-bots').isChecked(), false);
    await page.locator('#hide-inactive-bots').check();
    await page.locator('#hide-inactive-bots').uncheck();
    assert.equal(await page.getByRole('combobox', { name: 'Time range' }).count(), 1);
    assert.equal(await page.getByRole('checkbox', { name: 'Show names', exact: true }).isChecked(), true);
    assert.equal(await page.locator('#inventory-details').getAttribute('open'), null);
    assert.equal(await page.locator('#inventory-facts').isVisible(), false);
    const detailsToggle = page.locator('#inventory-details summary');
    assert.equal(await detailsToggle.textContent(), 'Details');
    const footer = page.locator('#inventory');
    const footerPosition = await footer.boundingBox();
    assert.equal(footerPosition.y + footerPosition.height, 965);
    const collapsedPosition = await detailsToggle.boundingBox();
    await detailsToggle.click();
    assert.deepEqual(await detailsToggle.boundingBox(), collapsedPosition);
    const expanded = await page.locator('.inventory-detail-body').boundingBox();
    assert.ok(expanded.y + expanded.height < footerPosition.y);
    assert.equal(await page.locator('#inventory-facts').isVisible(), true);
    assert.equal(await page.locator('#inventory-notes').textContent(), '1 saved tab skipped — workspace unavailable.');
    await page.locator('#search').fill('unread');
    assert.equal(await page.locator('#inventory-filtered').textContent(), '4 filtered');
    assert.equal(await page.locator('#inventory-details').getAttribute('open'), '');
    await page.locator('#search').fill('nothing-matches');
    assert.equal(await page.locator('#notice').textContent(), 'No sessions match these filters.');
    await page.locator('#search').fill('');
    await page.locator('#inventory-details summary').click();
    assert.equal(await page.locator('[data-id="parent"] .session-name').textContent(), 'Fixture Bot');
    assert.equal(await page.locator('[data-id="parent"] .session-name').evaluate(node => getComputedStyle(node).fontWeight), '700');
    assert.equal(await page.locator('[data-id="owner"] .session-name').textContent(), 'Home');
    assert.equal(await page.locator('[data-id="owner"] .session-name').evaluate(node => getComputedStyle(node).fontWeight), '400');
    const sessionOrder = () => page.locator('#deck .light-button').evaluateAll(nodes => nodes.map(node => node.dataset.id));
    assert.equal(await page.locator('#sort').inputValue(), 'default');
    assert.deepEqual(await sessionOrder(), ['unread', 'read', 'unknown']);
    await page.locator('#sort').selectOption('created');
    assert.deepEqual(await sessionOrder(), ['read', 'unread', 'unknown']);
    await page.locator('#sort').selectOption('message');
    assert.deepEqual(await sessionOrder(), ['unread', 'read', 'unknown']);
    await page.locator('#sort').selectOption('name');
    assert.deepEqual(await sessionOrder(), ['read', 'unknown', 'unread']);
    assert.deepEqual(await page.locator('#bot-deck .light-button').evaluateAll(nodes => nodes.map(node => node.dataset.id)), ['parent', 'owner']);
    await page.locator('#sort').selectOption('default');
    assert.deepEqual(await sessionOrder(), ['unread', 'read', 'unknown']);
    assert.equal(await page.locator('#bot-deck img').count(), 0);
    releaseLayout();
    await page.waitForFunction(() => [...document.querySelectorAll('#bot-deck img')].length === 2 &&
      [...document.querySelectorAll('#bot-deck img')].every(image => image.complete && image.naturalWidth > 0));
    const originalLamp = await page.locator('[data-id="parent"] .lamp').elementHandle();
    avatarFile = 'updated.png';
    await page.locator('#refresh').click();
    await page.waitForFunction(() => document.querySelector('#refresh-status').textContent === 'Refreshed');
    await page.waitForFunction(() => [...document.querySelectorAll('#bot-deck img')].every(image => image.getAttribute('src') === './avatars/updated.png' && image.complete && image.naturalWidth > 0));
    assert.equal(await originalLamp.evaluate(node => node === document.querySelector('[data-id="parent"] .lamp')), true);
    const counts = () => page.evaluate(() => ({ paths: document.querySelectorAll('#links path:not(.link-flow)').length,
      active: document.querySelectorAll('#links .active-link').length, nodes: document.querySelectorAll('.linked-node').length }));
    assert.equal(await page.locator('#show-connections').isChecked(), true);
    assert.deepEqual(await counts(), { paths: 2, active: 0, nodes: 0 });
    assert.equal(await page.locator('#links path').first().evaluate(path => /^M [\d.]+ [\d.]+ C /.test(path.getAttribute('d'))), true);
    await page.locator('[data-id="unread"]').hover();
    assert.equal(await page.locator('#tooltip').textContent(), '[feature/deck] unread\nDone / Unread\nClick to activate this tab');
    assert.deepEqual(await counts(), { paths: 2, active: 1, nodes: 2 });
    await page.evaluate(() => {
      window.fixture.relations.push({ from: 'parent', to: 'unknown', kind: 'parent' });
      window.callbacks.forEach(fn => fn(window.fixture));
    });
    assert.deepEqual(await page.locator('.sibling-node').evaluateAll(nodes => nodes.map(node => node.dataset.id)), ['unknown']);
    const siblingLink = page.locator('#links .sibling-link');
    assert.equal(await siblingLink.count(), 1);
    assert.deepEqual(await siblingLink.evaluate(path => {
      const style = getComputedStyle(path);
      return [style.strokeDasharray, style.animationName, style.strokeOpacity];
    }), ['none', 'none', '0.4']);
    assert.equal(await page.locator('#links .link-flow').count(), 1);
    assert.deepEqual(await counts(), { paths: 3, active: 1, nodes: 2 });
    await page.mouse.move(510, 950);
    await page.locator('#search').focus();
    await page.keyboard.press('Tab'); // Real keyboard focus enters parent Bot.
    assert.equal(await page.locator('[data-id="parent"]').evaluate(node => node.matches(':focus-visible')), true);
    assert.equal(await page.locator('#tooltip').textContent(), '[Fixture Bot] 主聊天\nDone / Read\nClick to activate this tab');
    assert.deepEqual(await counts(), { paths: 3, active: 2, nodes: 3 });
    assert.equal(await page.locator('.sibling-node, #links .sibling-link').count(), 0);
    await page.keyboard.press('Tab'); // Owner fallback is visually/semantically distinct.
    assert.equal(await page.locator('#tooltip').textContent(), '[Fixture Bot] Home\nDone / Unread state unknown\nClick to activate this tab');
    await page.locator('#show-connections').uncheck();
    assert.deepEqual(await counts(), { paths: 0, active: 0, nodes: 0 });
    await page.reload(); await page.locator('[data-id="unread"]').waitFor();
    assert.equal(await page.locator('#show-connections').isChecked(), false);
    assert.equal(await page.locator('#settings-options').isVisible(), false);
    await settings.click();
    await page.locator('#show-connections').check();
    const botFilters = page.getByRole('group', { name: 'Filters' });
    assert.deepEqual(await page.locator('#settings-options fieldset legend').allTextContents(), ['Display', 'Paired computers', 'Filters']);
    for (const [label, affected] of [
      ['Hide paused bots', 'owner'], ['Hide inactive worker workspaces', 'read'],
    ]) {
      const control = botFilters.getByRole('checkbox', { name: label });
      assert.equal(await control.isChecked(), false);
      await control.check();
      assert.equal(await page.locator(`[data-id="${affected}"]`).count(), 0);
    }
    assert.equal(await page.locator('#inventory-count').textContent(), '3 / 5 sessions');
    await page.reload();
    await page.locator('[data-id="unread"]').waitFor();
    assert.equal(await page.locator('#inventory-count').textContent(), '3 / 5 sessions');
    await settings.click();
    for (const control of await botFilters.locator('#hide-paused-bots, #hide-sleeping-workers').all()) {
      assert.equal(await control.isChecked(), true);
      await control.uncheck();
    }
    // A real HTML interaction checks the new setting and old preference independently.
    await page.evaluate(() => {
      window.currentSession = 'parent';
      window.fixture.sessions.push({ ...window.fixture.sessions[0], id: 'old-bot', sessionId: 'old-bot',
        tabId: 'old-bot', workspaceId: 'old-home', botId: 'old-bot-id', botHomeChat: false, botNeedsYou: false,
        sleepingBot: false, pausedBot: false, lastMessageAt: Date.now() - 2 * 60 * 60 * 1000 });
      window.callbacks.forEach(fn => fn(window.fixture));
    });
    await page.locator('[data-id="parent"][aria-current="true"]').waitFor();
    assert.equal(await page.locator('[data-id="old-bot"]').count(), 0);
    await page.locator('#hide-inactive-bots').check();
    assert.equal(await page.locator('[data-id="old-bot"]').count(), 0);
    await page.locator('#completed').selectOption('all');
    assert.equal(await page.locator('[data-id="old-bot"]').count(), 1);
    await page.locator('#completed').selectOption('60');
    assert.equal(await page.locator('[data-id="old-bot"]').count(), 0);
    await page.reload(); await settings.click();
    assert.equal(await page.locator('#hide-inactive-bots').isChecked(), true);
    await page.locator('#hide-inactive-bots').uncheck();
    const visual = id => page.locator(`[data-id="${id}"] .lamp`).evaluate(node => ({ animation: getComputedStyle(node).animationName, opacity: getComputedStyle(node).opacity }));
    assert.equal((await visual('unread')).animation, 'breathe-unread');
    assert.deepEqual(await visual('read'), { animation: 'none', opacity: '0.75' });
    assert.deepEqual(await visual('unknown'), { animation: 'none', opacity: '1' });
    await page.locator('[data-id="unread"]').click();
    await page.waitForFunction(() => document.querySelector('#feedback').textContent.includes('failed'));
    assert.equal(await page.locator('[data-id="unread"]').getAttribute('data-unread'), 'true');
    // Drive the real button handler: a second row supersedes the old request,
    // duplicate pending clicks do not resend, and stale replies cannot repaint it.
    await page.evaluate(() => {
      const request = window.orca.plugin.request;
      window.opens = [];
      window.orca.plugin.request = (name, input, options) => name !== 'deck.open' ? request(name, input, options) :
        new Promise(resolve => { window.opens.push({ id: input.id, reviewTurn: input.reviewTurn, options, resolve }); });
    });
    await page.locator('[data-id="unread"]').click();
    await page.locator('[data-id="unread"]').click();
    assert.equal(await page.locator('#feedback').innerText(), 'Opening session…');
    assert.equal(await page.evaluate(() => window.opens.length), 1);
    assert.equal(await page.evaluate(() => window.opens[0].reviewTurn === window.fixture.sessions.find(r => r.id === 'unread').stateChangedAt), true);
    await page.locator('[data-id="read"]').click();
    assert.deepEqual(await page.evaluate(() => window.opens.map(o => [o.id, o.options.signal.aborted])), [['unread', true], ['read', false]]);
    await page.evaluate(() => window.opens[1].resolve({ ok: true, exact: true, message: 'New target confirmed' }));
    await page.waitForFunction(() => document.querySelector('#feedback').textContent === 'New target confirmed');
    await page.evaluate(() => window.opens[0].resolve({ ok: false, exact: false, message: 'Stale old failure' }));
    assert.equal(await page.locator('#feedback').textContent(), 'New target confirmed');
    assert.equal(await page.locator('[aria-busy="true"]').count(), 0);
    await page.evaluate(() => window.fixtureUpdate('unread', false));
    assert.deepEqual(await visual('unread'), { animation: 'none', opacity: '0.75' });
    await page.evaluate(() => window.fixtureUpdate('unread', true));
    assert.equal((await visual('unread')).animation, 'breathe-unread');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal((await visual('unread')).animation, 'none');
    await page.evaluate(() => {
      window.fixture.sessions = window.fixture.sessions.map(r => r.botHome ? r : { ...r, title: `${r.title} — A lengthy session title to exercise narrow grid columns` });
      window.callbacks.forEach(fn => fn(window.fixture));
    });
    await page.setViewportSize({ width: 390, height: 740 });
    assert.equal(await page.locator('#layout').inputValue(), 'flow');
    assert.equal(await page.locator('#deck').evaluate(node => getComputedStyle(node).display), 'flex');
    const [first, second, third] = await page.locator('#deck .light-button').evaluateAll(nodes => nodes.map(node => {
      const { x, y, width } = node.getBoundingClientRect();
      return { x, y, width };
    }));
    assert.equal(first.y, second.y);
    assert.equal(first.width, second.width);
    assert.ok(second.x > first.x && third.y > first.y);
    assert.equal(await page.locator('#deck .session-name').first().evaluate(node => node.scrollWidth > node.clientWidth), true);
    await page.evaluate(() => {
      window.fixture.sessions = window.fixture.sessions.map(r => r.id === 'unknown' ? { ...r, title: 'Short' } : r);
      window.callbacks.forEach(fn => fn(window.fixture));
    });
    assert.ok((await page.locator('[data-id="unknown"]').boundingBox()).width < first.width);
    await page.locator('#layout').selectOption('grid');
    await page.locator('#sort').selectOption('created');
    assert.equal(await page.locator('#deck').evaluate(node => getComputedStyle(node).display), 'grid');
    assert.equal((await page.locator('[data-id="unknown"]').boundingBox()).width,
      (await page.locator('[data-id="unread"]').boundingBox()).width);
    await page.reload();
    await page.locator('[data-id="unread"]').waitFor();
    await settings.click();
    assert.equal(await page.locator('#sort').inputValue(), 'created');
    await page.locator('#sort').selectOption('default');
    assert.equal(await page.locator('#layout').inputValue(), 'grid');
    await page.setViewportSize({ width: 265, height: 740 });
    const doubleColumn = await page.locator('#deck .light-button').evaluateAll(nodes => nodes.slice(0, 3).map(node => node.getBoundingClientRect().y));
    assert.equal(doubleColumn[1], doubleColumn[0]);
    assert.ok(doubleColumn[2] > doubleColumn[0]);
    await page.setViewportSize({ width: 245, height: 740 });
    const singleColumn = await page.locator('#deck .light-button').evaluateAll(nodes => nodes.slice(0, 2).map(node => node.getBoundingClientRect().y));
    assert.ok(singleColumn[1] > singleColumn[0]);
    await page.locator('#show-names').uncheck();
    assert.equal(await page.locator('#deck').evaluate(node => getComputedStyle(node).display), 'flex');
    await page.locator('#show-names').check();
    for (const layout of ['grid', 'flow']) {
      await page.locator('#layout').selectOption(layout);
      for (const width of [265, 320, 375, 414, 768]) {
        await page.setViewportSize({ width, height: 740 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.equal(await border(), '1px');
        await page.locator('#inventory-details').evaluate(node => { node.open = true; });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.locator('#inventory-details').evaluate(node => { node.open = false; });
      }
    }
    await page.setViewportSize({ width: 515, height: 965 });
    await page.evaluate(() => {
      const native = window.fixture.sessions.find(row => row.id === 'unread');
      const bot = window.fixture.sessions.find(row => row.id === 'parent');
      window.fixture.sessions.push(
        { ...native, id: 'reopen', title: 'Closed chat', tabId: null, canReopenChat: true },
        { ...native, id: 'no-route', title: 'Unmatched chat', tabId: null },
        { ...bot, id: 'no-pty', title: 'Terminal without PTY', status: 'working', sleepingBot: false, terminalPane: true, tabId: null, terminalId: null }
      );
      window.callbacks.forEach(fn => fn(window.fixture));
    });
    for (const [id, action] of [
      ['reopen', 'Click to reopen this chat'],
      ['no-route', 'No unique tab or verified saved chat · Click to recheck'],
      ['no-pty', 'Exact terminal focus unavailable']
    ]) {
      await page.locator(`#deck [data-id="${id}"]`).hover();
      assert.ok((await page.locator('#tooltip').textContent()).endsWith(action));
    }
    await page.evaluate(() => {
      window.fixture.sessions = window.fixture.sessions.filter(row => !['reopen', 'no-route', 'no-pty'].includes(row.id));
      const initial = window.fixture.sessions.find(row => row.id === 'unread');
      window.fixture.sessions.push(...Array.from({length: 100}, (_, i) => ({...initial, id: `extra-${i}`, title: `Long session ${i} — enough text to occupy a column`})));
      window.callbacks.forEach(fn => fn(window.fixture));
      document.querySelector('#session-scroll').scrollTop = 1000;
    });
    assert.ok(await page.locator('#session-scroll').evaluate(node => node.scrollTop > 0));
    const scrolledFooter = await footer.boundingBox();
    assert.equal(scrolledFooter.y + scrolledFooter.height, 965);
    await detailsToggle.click();
    assert.deepEqual(await footer.boundingBox(), scrolledFooter);
    assert.ok((await page.locator('.inventory-detail-body').boundingBox()).y < scrolledFooter.y);
    await detailsToggle.click();
    if (process.env.DECK_TEST_SCREENSHOT) {
      await page.screenshot({ path: process.env.DECK_TEST_SCREENSHOT });
      await page.locator('#inventory-details').evaluate(node => { node.open = true; });
      await page.screenshot({ path: process.env.DECK_TEST_SCREENSHOT.replace(/\.png$/, '-expanded.png') });
    }
    await page.evaluate(() => {
      window.fixture.error = 'Fixture inventory offline';
      window.callbacks.forEach(fn => fn(window.fixture));
    });
    assert.equal(await page.locator('#notice').isVisible(), true);
    assert.equal(await page.locator('#notice').textContent(), 'Fixture inventory offline');
    assert.equal(await page.locator('#notice').getAttribute('data-error'), 'true');
    await page.locator('#refresh').click();
    await page.waitForFunction(() => document.querySelector('#refresh-status').textContent === 'Refresh failed');
    await page.clock.install();
    await page.reload();
    await page.locator('[data-id="unread"]').waitFor();
    await settings.click();
    await page.locator('#completed').selectOption('30');
    for (const id of ['hide-inactive-bots', 'hide-paused-bots', 'hide-sleeping-workers'])
      await page.locator('#' + id).check();
    await page.evaluate(() => {
      const now = Date.now();
      const [bot] = window.fixture.sessions;
      Object.assign(bot, { botId: 'same', botNeedsYou: false, lastMessageAt: now - 1790000 });
      window.fixture.sessions.push({ ...bot, id: 'sibling', sessionId: 'sibling', lastMessageAt: now - 1801000 });
      Object.assign(window.fixture.sessions[4], { status: 'unknown', stateChangedAt: 0 });
      window.callbacks.forEach(fn => fn(window.fixture));
    });
    const ids = () => page.locator('.light-button').evaluateAll(nodes => nodes.map(node => node.dataset.id).sort());
    assert.deepEqual(await ids(), ['parent', 'unread']);
    await page.clock.fastForward(16000);
    assert.deepEqual(await ids(), ['unread']);
    await page.locator('#completed').selectOption('all');
    assert.deepEqual(await ids(), ['parent', 'sibling', 'unknown', 'unread']);
    await clickUnknownChat(page);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ ok: true, checks: ['late-avatar-layout', 'refresh-avatar-source', 'stable-lamp', 'default-on', 'saved-off', 'child-hover', 'keyboard-parent', 'owner-label', 'curves', 'read/unread/unknown', 'failed-open-preserves-unread', 'new-click-cancels-old', 'pending-duplicate-deduped', 'stale-open-reply-ignored', 'read-to-new-unread', 'narrow-layout', 'private-display-filters', 'time-range-inactive-bots', 'needs-you-and-working', 'exact-route-hints'], errors: 0 }));
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
