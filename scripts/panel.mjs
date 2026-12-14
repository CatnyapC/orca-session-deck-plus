// Reproduce the Plus presentation from the historical v0.1.3 directory source.
// No worker, transport, credential file, or historical bundle is imported here.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const ORIGINAL = 'a03f66cecb53a4c53b9e23f3045ae0ab665afdd7';
const files = ['bot-layout.ts', 'dots.css', 'dots.html', 'dots.ts', 'inventory-view.ts', 'light-visuals.ts', 'model.ts'];
const privateOverlay = new URL('./private-panel.overlay.patch', import.meta.url);
const oldFiles = [...files];
files.push('inactive-bots.ts');
const panel = new URL('../src/plus/classic/', import.meta.url);
const lockUrl = new URL('../classic-panel.lock.json', import.meta.url);
const [mode = '--check', checkout] = process.argv.slice(2);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function replaceOne(text, old, replacement) {
  if (text.split(old).length !== 2) throw Error('Classic panel source drift.');
  return text.replace(old, () => replacement);
}
function render(name, source) {
  if (name === 'dots.html') {
    source = replaceOne(source, '          <legend>Filters</legend>',
      `          <legend>Paired computers</legend>
          <label><input id="paired" type="checkbox" checked> Show paired Bot chats</label>
          <label><input id="offline-notices" type="checkbox"> Show offline device alerts</label>
        </fieldset>
        <fieldset class="settings-group">
          <legend>Filters</legend>`);
    source = replaceOne(source, '      <main id="board">', '      <p id="offline-alert" role="status" hidden></p>\n      <main id="board">');
    return replaceOne(source.replaceAll('Session Deck', 'Session Deck Plus'),
      'Time range for completed sessions and inactive bots',
      'Per session: last message, then status or creation time. No time? Choose All. Working, Waiting and Needs You bypass time limits.');
  }
  if (name === 'dots.css') return replaceOne(source, '.light-button { --light:',
    '.light-button { user-select: none; --light:') +
    '\n#offline-alert { margin: 0 0 6px; color: var(--orca-muted-foreground, GrayText); }' +
    '\n.session-name[data-origin] { text-align: left; line-height: 14px; }\n' +
    '.session-name[data-origin]::before { content: attr(data-origin); display: block; font-size: 10px; opacity: .8; overflow: hidden; text-overflow: ellipsis; }\n';
  if (name === 'bot-layout.ts') {
    source = replaceOne(source, '  if (row.terminalId || row.titleExact) return row;',
      '  if (row.terminalId || ("terminalPane" in row && row.terminalPane === true) || row.titleExact) return row;');
    return replaceOne(source, 'const bots = rows.filter((row) => !row.terminalId &&',
      'const bots = rows.filter((row) => !row.terminalId && !("terminalPane" in row && row.terminalPane === true) &&');
  }
  if (name === 'light-visuals.ts') {
    const start = source.indexOf('export const DEFAULT_CONTROLS = ');
    const end = source.indexOf('const titleOrder = ', start);
    if (start < 0 || end < 0) throw Error('Classic settings source drift.');
    return source.slice(0, start) + 'export { DEFAULT_CONTROLS, readControls } from "../../filter-settings";\n' + source.slice(end);
  }
  if (name === 'inactive-bots.ts') {
    source = replaceOne(source, 'groups.set(row.botId, [...(groups.get(row.botId) || []), row]);',
      '{ const key = JSON.stringify([row.hostId, row.botId]); groups.set(key, [...(groups.get(key) || []), row]); }');
    source = replaceOne(source, 'bots.some(bot => bot.workspaceId === row.workspaceId)', 'bots.some(bot => bot.hostId === row.hostId && bot.workspaceId === row.workspaceId)');
    source = 'import { timeRangeStart } from "../../filter-settings";\n' + source;
    const start = source.indexOf('  let threshold: number;');
    const end = source.indexOf('  const result = new Set<string>();', start);
    if (start < 0 || end < 0) throw Error('Classic inactivity source drift.');
    return source.slice(0, start) + '  const threshold = timeRangeStart(window, now);\n  if (threshold === null) return new Set();\n' + source.slice(end);
  }
  if (name === 'model.ts') {
    const start = source.indexOf('export function visibleSessions(');
    const end = source.indexOf('export function counts(');
    if (start < 0 || end <= start) throw Error('Classic visibility source drift.');
    return source.slice(0, start) + 'export { visibleSessions } from "./session-window";\n' + source.slice(end);
  }
  if (name === 'inventory-view.ts') return replaceOne(source, 'Local open / observed sessions; excludes saved Bot history.', 'Local sessions and paired Bot chats. Saved history excluded.');
  if (name !== 'dots.ts') return source;
  source = replaceOne(source, 'const filters = element("filters", "form");',
    `const filters = element("filters", "form");
const paired = element("paired", "input");
const offlineNotices = element("offline-notices", "input");
const offlineAlert = element("offline-alert", "p");`);
  source = replaceOne(source, '  board.dataset.layout = layout.value;',
    `  offlineNotices.disabled = !paired.checked;
  if (snapshot && !paired.checked && (snapshot.offlineDevices?.length || snapshot.sessions.some(row => row.hostId?.startsWith("runtime:")))) {
    snapshot = { ...snapshot, sessions: snapshot.sessions.filter(row => !row.hostId?.startsWith("runtime:")), offlineDevices: [] };
  }
  const offline = offlineNotices.checked && !snapshot?.error ? snapshot?.offlineDevices : null;
  offlineAlert.textContent = offline?.length ? offline.join(", ") + ": offline or unavailable. Retrying automatically." : "";
  offlineAlert.hidden = !offlineAlert.textContent;
  board.dataset.layout = layout.value;`);
  source = replaceOne(source, '    const value = await orca.plugin.request("deck.get", { refresh: force });',
    '    const value = await orca.plugin.request("deck.paired", { refresh: force, paired: paired.checked });');
  source = replaceOne(source, '  const saved = readControls(JSON.parse(localStorage.getItem(preferencesKey) || "null"));',
    `  const controls = JSON.parse(localStorage.getItem(preferencesKey) || "null");
  paired.checked = controls?.paired !== false;
  offlineNotices.checked = controls?.offlineNotices === true;
  const saved = readControls(controls);`);
  source = replaceOne(source, '    showNames: showNames.checked, showConnections: showConnections.checked,',
    '    paired: paired.checked, offlineNotices: offlineNotices.checked,\n    showNames: showNames.checked, showConnections: showConnections.checked,');
  source = replaceOne(source, 'refresh.addEventListener("click", () => {',
    'paired.addEventListener("change", () => void readDeck(true));\nrefresh.addEventListener("click", () => {');
  source = 'import { automaticAvatar, reconcileAvatars } from "./automatic-avatar";\n' + source;
  source = replaceOne(source, '  const ids = new Set(rows.map(row => row.id));',
    '  reconcileAvatars(rows.filter(row => botIds.has(row.id)));\n  const ids = new Set(rows.map(row => row.id));');
  source = replaceOne(source, '  const regular = visibleSessions(group.sessions, state.value, completed.value, Date.now());\n  const visibleBots = visibleSessions(group.bots, state.value, "all", Date.now());',
    '  const now = Date.now();\n  const regular = visibleSessions(group.sessions, state.value, completed.value, now);\n  const visibleBots = visibleSessions(group.bots, state.value, completed.value, now);');
  source = replaceOne(source, 'document.addEventListener("visibilitychange", readCurrentSession);',
    'function updateWindow() {\n' +
    '  if (!document.hidden && !panelClosed && !["all", "hide"].includes(completed.value)) render();\n' +
    '}\nconst windowTimer = setInterval(updateWindow, 15000);\n' +
    'document.addEventListener("visibilitychange", updateWindow);\n' +
    'document.addEventListener("visibilitychange", readCurrentSession);');
  source = replaceOne(source, '  clearInterval(currentTimer);',
    '  reconcileAvatars([]);\n  clearInterval(currentTimer);\n  clearInterval(windowTimer);\n  document.removeEventListener("visibilitychange", updateWindow);');
  source = replaceOne(source, '    light.label.textContent = lightTitle(row);',
    '    light.label.textContent = lightTitle(row);\n    if (row.remoteLabel) light.label.dataset.origin = row.remoteLabel; else delete light.label.dataset.origin;');
  source = replaceOne(source, 'setAttribute("aria-label", `${lightTitle(row)} —',
    'setAttribute("aria-label", `${row.remoteLabel ? row.remoteLabel + " · " : ""}${lightTitle(row)} —');
  source = replaceOne(source, 'botLayout.filter(bot => bot.homeWorkspaceId === row.workspaceId)', 'botLayout.filter(bot => row.hostId === "local" && bot.homeWorkspaceId === row.workspaceId)');
  source = replaceOne(source, '    const source = isBot && sources.size === 1 ? [...sources][0] : null;',
    '    const automatic = isBot ? automaticAvatar(row, () => { if (!panelClosed) render(); }) : null;\n' +
    '    const manual = isBot && row.status !== "offline" && sources.size === 1 ? [...sources][0] : null;\n' +
    '    const source = automatic ?? manual;');
  source = replaceOne(source, '      avatar.addEventListener("error", () => avatar.remove(), { once: true });',
    '      avatar.addEventListener("error", () => {\n' +
    '        if (automatic && manual && avatar.getAttribute("src") === automatic) avatar.src = manual; else avatar.remove();\n' +
    '      });');
  source = replaceOne(source, '{ id: row.id }, { signal: request.controller.signal, timeoutMs: 30000 }',
    '{ id: row.id, reviewTurn: row.stateChangedAt }, { signal: request.controller.signal, timeoutMs: 30000 }');
  source = replaceOne(source, '  feedback.hidden = true;\n  try {',
    '  feedback.dataset.failed = "false";\n  feedback.textContent = "Opening session…";\n  feedback.hidden = false;\n  try {');
  source = replaceOne(source, '    void readCurrentSession();\n    feedbackTimer =',
    '    if (feedback.dataset.failed === "true") void readDeck(true);\n    else void readCurrentSession();\n    feedbackTimer =');
  source = replaceOne(source, '  const action = row.status === "offline"',
    '  const action = pendingOpen?.id === row.id ? "Opening session…" : row.status === "offline"');
  source = replaceOne(source, 'async function readDeck(force: boolean) {',
    'function requestFailure(error: unknown, fallback: string): string {\n' +
    '  const code = (error as { code?: unknown } | null)?.code;\n' +
    '  if (code === "timeout") return fallback + " Orca timed out; refresh to check the current state.";\n' +
    '  if (code === "unavailable" || code === "unknown_method") return fallback + " The Orca worker is unavailable (" + code + ").";\n' +
    '  return fallback + (typeof code === "string" && /^[a-z_]{1,32}$/.test(code) ? " (" + code + ")" : "");\n' +
    '}\nasync function readDeck(force: boolean) {');
  source = replaceOne(source, '  } catch {\n    if (revision === requestedAt) {\n      noticeError = "Session Deck worker unavailable.";',
    '  } catch (error) {\n    if (revision === requestedAt) {\n      noticeError = requestFailure(error, "Could not load the session list.");');
  source = replaceOne(source, '  } catch {\n    if (pendingOpen !== request || panelClosed) return;\n    feedback.textContent = "Navigation was not confirmed.";',
    '  } catch (error) {\n    if (pendingOpen !== request || panelClosed) return;\n    feedback.textContent = requestFailure(error, "Navigation was not confirmed.");');
  return replaceOne(source, '    ? "Click to focus this terminal" : row.tabId ? "Click to activate this tab" : "Tab activation unavailable";',
    '    ? "Click to focus this terminal" : "terminalPane" in row && row.terminalPane === true ? "Exact terminal focus unavailable"\n' +
    '      : row.navigation === "bot" ? "Click to request Bot chat focus"\n' +
    '        : "canReopenChat" in row && row.canReopenChat === true ? "Click to reopen this chat"\n' +
    '          : row.navigation === "workspace" || snapshot?.hostApiOnly ? "Click to open the workspace; select the chat in Orca"\n' +
    '            : row.tabId ? (row.status === "unknown" ? "No confirmed activity · Click to activate this tab" : "Click to activate this tab")\n' +
    '              : "No unique tab or verified saved chat · Click to recheck";');
}
if (mode === '--check') {
  const locked = JSON.parse(readFileSync(lockUrl, 'utf8'));
  if (locked.upstream !== ORIGINAL || locked.privateOverlaySha256 !== hash(readFileSync(privateOverlay)) || JSON.stringify(Object.keys(locked.files)) !== JSON.stringify(files))
    throw Error('Unexpected classic panel snapshot.');
  for (const name of files)
    if (hash(readFileSync(new URL(name, panel))) !== locked.files[name]) throw Error('Classic panel drift: ' + name);
} else if (mode === '--sync' || mode === '--verify-source') {
  if (!checkout) throw Error('Pass a checkout containing Session Deck v0.1.3');
  const manifest = { upstream: ORIGINAL, privateOverlaySha256: hash(readFileSync(privateOverlay)), files: {} };
  // Recreate only presentation sources; no private checkout or profile is needed.
  // The overlay captures be4b5d7 plus its subsequent, unreleased UI fixes.
  const staging = mkdtempSync(join(tmpdir(), 'session-deck-panel-'));
  try {
    mkdirSync(join(staging, 'src'));
    for (const name of oldFiles) {
      const source = execFileSync('git', ['-C', checkout, 'show', ORIGINAL + ':src/' + name]);
      writeFileSync(join(staging, 'src', name), source);
    }
    execFileSync('git', ['apply', '--unidiff-zero', '--whitespace=nowarn', fileURLToPath(privateOverlay)], { cwd: staging });
    mkdirSync(fileURLToPath(panel), { recursive: true });
    for (const name of files) {
      const output = render(name, readFileSync(join(staging, 'src', name), 'utf8'));
      const dest = new URL(name, panel);
      if (mode === '--sync') writeFileSync(dest, output);
      else if (readFileSync(dest, 'utf8') !== output) throw Error('Unexpected edit in classic panel: ' + name);
      manifest.files[name] = hash(output);
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  const encoded = JSON.stringify(manifest, null, 2) + '\n';
  if (mode === '--sync') writeFileSync(lockUrl, encoded);
  else if (readFileSync(lockUrl, 'utf8') !== encoded) throw Error('Classic panel lock drift');
} else {
  throw Error('Expected --check, --sync or --verify-source');
}
