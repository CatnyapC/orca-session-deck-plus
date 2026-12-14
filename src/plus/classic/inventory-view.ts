import type { Snapshot } from "./protocol";

export function inventoryNote(warning: string): string {
  const orphan = /^(\d+) saved chat tabs have no workspace in the live inventory;/.exec(warning);
  if (orphan) return `${orphan[1]} saved tab${orphan[1] === "1" ? "" : "s"} skipped — workspace unavailable.`;
  return warning;
}

export function inventoryView(snapshot: Snapshot, shown: number, matching: number, connections: number) {
  const total = snapshot.sessions.length;
  const coverage = snapshot.coverage;
  return {
    total,
    filtered: Math.max(0, total - matching),
    limited: Math.max(0, matching - shown),
    notes: snapshot.warnings.map(inventoryNote),
    facts: [
      ...(coverage ? [
        ["Inventory", `${coverage.workspaces} workspaces · ${coverage.botRows} Bot chats`],
        ["Unread", coverage.unreadUnknown ? `${coverage.unreadUnknown} unknown` : "Known for all sessions"],
      ] : []),
      ["Connections", `${connections} verified in this view`],
      ["Scope", "Local sessions and paired Bot chats. Saved history excluded."],
    ],
  };
}
