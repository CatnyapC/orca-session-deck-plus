import { timeRangeStart } from "../../filter-settings";
import type { Session } from "./protocol";

// Prefer journal evidence over status re-publication. In particular, never
// renew a sibling from workspace activity, panel refresh or read receipts.
function activityAt(row: Session): number | undefined {
  if (row.lastMessageAt != null) return row.lastMessageAt;
  if (row.status !== "unknown" && row.status !== "offline" && row.stateChangedAt > 0)
    return row.stateChangedAt;
  return row.createdAt ?? undefined;
}

export function visibleSessions(rows: Session[], filter: string, range: string, now: number): Session[] {
  const start = timeRangeStart(range, now);
  return rows.filter(row => {
    if (filter !== "all" && row.status !== filter && !(filter === "waiting" && row.botNeedsYou === true)) return false;
    if (range === "all" || row.botNeedsYou === true || row.status === "working" || row.status === "waiting") return true;
    if (range === "hide") return false;
    const at = activityAt(row);
    return start !== null && at !== undefined && Number.isSafeInteger(at) && at > 0 && at >= start && at <= now;
  });
}
