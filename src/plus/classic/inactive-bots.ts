import { timeRangeStart } from "../../filter-settings";
import type { Relation, Session } from "./protocol";

// Only exact roster/chat ownership and exact dispatch parent edges count.
export function inactiveBotRows(rows: Session[], links: Relation[], window: string, now: number, current: string | null): Set<string> {
  const threshold = timeRangeStart(window, now);
  if (threshold === null) return new Set();
  const result = new Set<string>();
  const groups = new Map<string, Session[]>();
  for (const row of rows) if (row.botHome && row.botId) { const key = JSON.stringify([row.hostId, row.botId]); groups.set(key, [...(groups.get(key) || []), row]); }
  for (const bots of groups.values()) {
    if (rows.some(row => row.botHome && bots.some(bot => bot.hostId === row.hostId && bot.workspaceId === row.workspaceId) && !row.botId)) continue;
    const attached = new Set(bots.map(row => row.id));
    let changed = true;
    while (changed) {
      changed = false;
      for (const edge of links) if (edge.kind === "parent" && attached.has(edge.from) && !attached.has(edge.to)) {
        const incoming = links.filter(link => link.kind === "parent" && link.to === edge.to);
        if (incoming.length === 1 && rows.some(row => row.id === edge.to && !row.botHome)) { attached.add(edge.to); changed = true; }
      }
    }
    const associated = rows.filter(row => attached.has(row.id));
    if (associated.some(row => row.id === current || (row.botHome && row.botId && row.botNeedsYou !== false) || row.unread !== false ||
      !["done", "idle", "error"].includes(row.status) ||
      typeof row.lastMessageAt !== "number" || !Number.isFinite(row.lastMessageAt) ||
      row.lastMessageAt <= 0 || row.lastMessageAt > now || row.lastMessageAt >= threshold)) continue;
    for (const row of bots) result.add(row.id);
  }
  return result;
}
