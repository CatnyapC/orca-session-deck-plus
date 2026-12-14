import type { Session } from "./protocol";

type Entry = {
  source: string | null;
  retryAt: number;
  retries: number;
  pending: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
const cached = new Map<string, Entry>();
let pending = 0;
const MAX_SOURCE = 874_000;
const RETRY_MS = [1000, 3000];

function identity(row: Session) {
  const paired = row.hostId?.startsWith("runtime:");
  if (!row.runtimeId || (!paired && row.hostId !== "local") || row.status === "offline" || !("botAvatarKey" in row) ||
      typeof row.botAvatarKey !== "string" || !/^[a-f0-9]{64}$/.test(row.botAvatarKey)) return null;
  return { key: row.botAvatarKey, id: paired ? row.botAvatarKey : JSON.stringify([row.id, row.runtimeId, row.workspaceId, row.sessionId, row.botAvatarKey]) };
}

// Drop the entry itself so even a late response after offline → online cannot
// repopulate a new generation with the same key.
export function reconcileAvatars(rows: Session[]) {
  const visible = new Set(rows.map(row => identity(row)?.id));
  for (const [id, entry] of cached) {
    if (visible.has(id)) continue;
    clearTimeout(entry.timer);
    cached.delete(id);
  }
}

export function automaticAvatar(row: Session, repaint: () => void): string | null {
  const target = identity(row);
  if (!target) return null;
  const { id, key } = target;
  const previous = cached.get(id);
  if (pending >= 2 || previous?.pending || previous?.timer !== undefined ||
      (previous && previous.retryAt > Date.now())) return previous?.source ?? null;
  if (!previous && cached.size >= 32) {
    const expired = [...cached].find(([, e]) => !e.pending && e.timer === undefined && e.retryAt <= Date.now());
    if (!expired) return null;
    cached.delete(expired[0]);
  }
  const entry: Entry = previous ?? { source: null, retryAt: 0, retries: 0, pending: false };
  cached.set(id, entry);
  entry.pending = true;
  pending++;
  void orca.plugin.request("deck.avatar", { id: row.id, key }, { timeoutMs: 10000 })
    .then(result => {
      if (cached.get(id) !== entry) return;
      const src = result?.src;
      const source = typeof src === "string" && src.length <= MAX_SOURCE &&
        /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src) ? src : null;
      const delay = RETRY_MS[entry.retries];
      if (result?.retry === true && src === null && delay !== undefined) {
        entry.retries++;
        entry.timer = setTimeout(() => {
          entry.timer = undefined;
          repaint();
        }, delay);
        return;
      }
      entry.retries = 0;
      entry.source = source;
      entry.retryAt = Date.now() + (source ? 120_000 : 10_000);
    }, () => {
      // A failed bridge cannot attest that access is still granted.
      entry.source = null;
      entry.retries = 0;
      entry.retryAt = Date.now() + 10_000;
    }).finally(() => {
      pending--;
      entry.pending = false;
      repaint();
    });
  return entry.source;
}
