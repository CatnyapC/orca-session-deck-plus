// Portable semantics adapted from Agent Session Deck's session-catalog.cjs.
import type { Session, Status } from "./protocol";

export function statusOf(value: string, outcome?: string): Status {
  if (value === "done") {
    if (outcome === "failure") return "error";
    if (outcome === "cancellation" || outcome === "superseded") return "idle";
    if (outcome === "interruption" || outcome === "unconfirmed") return "unknown";
    return "done";
  }
  if (["working", "running", "thinking", "compacting"].includes(value)) return "working";
  if (
    ["permission", "question", "blocked", "waiting", "waiting_permission", "needs_input"].includes(
      value,
    )
  )
    return "waiting";
  if (["idle", "closed", "stopped", "interrupted", "active"].includes(value)) return "idle";
  if (["error", "errored", "failed", "systemError"].includes(value)) return "error";
  return "unknown";
}
export function cleanTitle(value: string | null | undefined, fallback: string): string {
  return (value || fallback)
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .trim()
    .slice(0, 160);
}
export function sessionKey(
  workspaceId: string,
  terminalId: string | null,
  sessionId: string | null,
): string | null {
  // Every native chat has terminalId:null, so never key by terminal alone.
  return sessionId || terminalId ? JSON.stringify([workspaceId, sessionId, terminalId]) : null;
}
export { visibleSessions } from "./session-window";
export function counts(rows: Session[]) {
  const count = (status: Status) => rows.filter((row) => row.status === status).length;
  return {
    working: count("working"),
    waiting: rows.filter((row) => row.status === "waiting" || row.botNeedsYou === true).length,
    done: count("done"),
    error: count("error"),
  };
}
