// Plus's local adapter supplies Bot attention; the public contract stays pinned.
import type { Session as BaseSession, Snapshot as BaseSnapshot } from "../../protocol";
export type { Relation, Status } from "../../protocol";
export type Session = BaseSession & { botNeedsYou?: boolean | null; remoteLabel?: string };
export type Snapshot = Omit<BaseSnapshot, "sessions"> & { sessions: Session[]; offlineDevices?: string[] };
