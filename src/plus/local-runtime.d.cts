import type { Session, Relation, Snapshot, Navigation } from "../protocol";
export type LocalInventory = { sessions: Session[]; relations: Relation[]; warnings: string[]; coverage: NonNullable<Snapshot["coverage"]> };
export type LocalRuntime = {
  setPaired?(enabled: boolean, changed: () => void): boolean;
  avatar?(row: Session): Promise<string | null>;
  inventory(): Promise<LocalInventory>;
  activeSession(workspaceId: string | undefined, sessions: Session[]): Promise<string | null>;
  open(row: Session, signal?: AbortSignal, clickedAt?: number): Promise<Navigation>;
};
export function createLocalRuntime(connect?: undefined, options?: {
  authorize(write: boolean): Promise<boolean>;
  focused(signal?: AbortSignal): Promise<string | undefined>;
  openFolder(workspaceId: string, signal?: AbortSignal): Promise<boolean>;
}): LocalRuntime;
