// Plus-only policy layered on the audited shared worker. The public copy and
// its lock remain byte-identical; no Plus capability is added to that worker.
import { readFileSync, writeFileSync } from 'node:fs';
const here = rel => new URL(rel, import.meta.url);
let source = readFileSync(here('../src/deck-worker.ts'), 'utf8');
function change(old, next) {
  if (source.split(old).length !== 2) throw Error('Shared worker changed; re-audit Plus policy.');
  source = source.replace(old, () => next);
}
for (const unit of ['protocol', 'model']) change(`from "./${unit}";`, `from "../${unit}";`);
change('import { deckErrorCode, type CreateDeckAdapter } from "./deck-adapter";',
  'import { deckErrorCode } from "../deck-adapter";\nimport type { PlusDeckAdapter } from "./adapter";');
change('createAdapter: CreateDeckAdapter', 'createAdapter: (orca: OrcaWorkerApi) => PlusDeckAdapter');
change('        const result = await adapter.open(row, navigationSignal);',
  '        // The classic panel transmits the completion it was actually showing.\n' +
  '        // Never replace it with the potentially newer completion from refresh().\n' +
  '        const result = await adapter.open(row, navigationSignal, reviewTurn);');
change('        if (result.ok && result.exact && reviewTurn !== undefined && row.reviewTurn === reviewTurn) {',
  '        if (result.ok && result.exact && adapter.hostApiOnly !== true) {\n' +
  '          // Native read receipts remain authoritative; refresh them and the actual selection.\n' +
  '          void serial(async () => { if (!navigationSignal.aborted && !disposed) await refresh(); }).catch(() => undefined);\n' +
  '        } else if (result.ok && result.exact && reviewTurn !== undefined && row.reviewTurn === reviewTurn) {');
change('          const matches = snapshot.sessions.filter(',
  '          // Do not display an old native unread bit on a new completed turn.\n' +
  '          if (adapter.hostApiOnly !== true) { scheduleRefresh(); return; }\n' +
  '          const matches = snapshot.sessions.filter(');
change('          tooltip: "Session Deck — Orca session counts; toggle the right sidebar",',
  '          tooltip: "Session Deck Plus — Orca session counts; toggle the right sidebar",');

// Orca uses advanced IPC serialization and validates panel responses with z.json().
change('      await updateStatusBar();',
  '      // Omit optional unset fields on the JSON wire, including native hostApiOnly.\n' +
  '      snapshot = JSON.parse(JSON.stringify(snapshot));\n' +
  '      await updateStatusBar();');
change("`Sessions ${c.working} working${c.waiting ? ` · ${c.waiting} waiting` : \"\"}${c.error ? ` · ${c.error} error` : \"\"}`",
  "`Sessions ${c.working} working${c.waiting ? ` · ${c.waiting} waiting` : \"\"}${c.error ? ` · ${c.error} fail${c.error === 1 ? \"\" : \"s\"}` : \"\"}`");
change("\"Sessions offline\"",
  "\"Session Deck Plus offline\"");
change("          tooltip: \"Session Deck Plus — Orca session counts; toggle the right sidebar\",",
  "          tooltip: snapshot.error ?? \"Session Deck Plus — counts of Orca conversations; failed sessions are not plugin errors.\",");
change("          error: `Session inventory unavailable (${deckErrorCode(error)}). Refresh to retry.`,",
  "          warnings: [],\n          error: deckErrorCode(error) === \"capability_denied\"\n            ? \"Session Deck Plus needs Orca permission to read workspaces and agent sessions.\"\n            : `Full local Orca session data unavailable (${deckErrorCode(error)}). Reopen this panel or refresh to retry.`,");
change("            message: \"Session is missing or offline. Refresh before retrying.\",",
  "            message: fresh.error ?? \"Session is missing or offline. Refresh before retrying.\",");
change("    orca.panels.handle(\"deck.active\", async () => {",
  `    orca.panels.handle("deck.avatar", async ({ id, key }, { signal }) => {
      const current = () => !disposed && !signal.aborted && !snapshot.error &&
        orca.grantedCapabilities.includes("agent:read") && orca.grantedCapabilities.includes("workspace:read") &&
        snapshot.sessions.find(candidate => candidate.id === id && candidate.status !== "offline" &&
          "botAvatarKey" in candidate && typeof key === "string" && candidate.botAvatarKey === key);
      const row = current();
      if (!row || !adapter.avatar) return { src: null };
      try {
        const src = await adapter.avatar(row);
        if (!current()) return { src: null };
        return src === "retry" ? { src: null, retry: true } : { src };
      } catch {
        return { src: null };
      }
    });
    orca.panels.handle("deck.active", async () => {`);
const dest = here('../src/plus/deck-worker.ts');
change('      const c = counts(snapshot.sessions);',
  '      const c = counts(snapshot.sessions);\n' +
  '      c.waiting += snapshot.sessions.filter(row => row.status !== "waiting" && "botNeedsYou" in row && row.botNeedsYou === true).length;');
change('              : c.error\n                ? "danger"\n                : c.working\n                  ? "accent"\n                  : "neutral",',
  '              : c.working\n                ? "accent"\n                : "neutral",');
change("    async function refresh(): Promise<Snapshot> {",
  "    let pairedGeneration = 0;\n" +
  "    async function refresh(): Promise<Snapshot> {\n" +
  "      const generation = pairedGeneration;");
change("        const inventory = await adapter.inventory(snapshot, outcomes);",
  "        const inventory = await adapter.inventory(snapshot, outcomes);\n" +
  "        if (disposed || generation !== pairedGeneration) return snapshot;");
change("      } catch (error) {\n        snapshot = {",
  "      } catch (error) {\n" +
  "        if (disposed || generation !== pairedGeneration) return snapshot;\n" +
  "        snapshot = {");
change("    let opening: { id: string; controller: AbortController } | null = null;",
  "    let opening: { id: string; controller: AbortController; remote: boolean } | null = null;");
change("      const request = { id, controller: new AbortController() };",
  "      const generation = pairedGeneration;\n" +
  "      const request = { id, controller: new AbortController(), remote: isPairedRow(snapshot.sessions.find(row => row.id === id)) };");
change('        if (navigationSignal.aborted || disposed)\n          return { ok: false, exact: false, message: "Navigation cancelled before switching." };',
  '        request.remote ||= isPairedRow(row);\n' +
  '        if (navigationSignal.aborted || disposed || (request.remote && generation !== pairedGeneration))\n' +
  '          return { ok: false, exact: false, message: "Navigation cancelled before switching." };');
change('    orca.panels.handle("deck.get", ({ refresh: force }) =>',
  `    const isPairedRow = (row: Session | undefined) => row?.hostId?.startsWith("runtime:") === true;
    orca.panels.handle("deck.paired", ({ paired, refresh: force }) => {
      const changed = typeof paired === "boolean" && adapter.setPaired?.(paired, scheduleRefresh);
      if (changed) {
        pairedGeneration++;
        if (!paired) {
          if (opening?.remote) opening.controller.abort();
          const sessions = snapshot.sessions.filter(row => !isPairedRow(row));
          const localIds = new Set(sessions.map(row => row.id));
          snapshot = { ...snapshot, sessions,
            relations: snapshot.relations?.filter(r => localIds.has(r.from) && localIds.has(r.to)),
            warnings: [], coverage: undefined };
          if ("offlineDevices" in snapshot) delete snapshot.offlineDevices;
          void publish();
        }
      }
      return serial(() => (changed || force || !snapshot.checkedAt ? refresh() : Promise.resolve(snapshot)));
    });
    orca.panels.handle("deck.get", ({ refresh: force }) =>`);
change('      disposed = true;', '      disposed = true;\n      adapter.setPaired?.(false, scheduleRefresh);');
const output = '// Generated by scripts/plus-worker.mjs; do not edit.\n' + source;
if (process.argv[2] === '--check') {
  if (readFileSync(dest, 'utf8') !== output) throw Error('Plus worker is stale.');
} else writeFileSync(dest, output);
