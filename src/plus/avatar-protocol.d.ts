import "orca";
declare module "orca" {
  interface PluginRequests {
    "deck.paired": { input: { paired: boolean; refresh: boolean }; output: import("../protocol").Snapshot };
    "deck.avatar": { input: { id: string; key: string }; output: { src: string | null; retry?: boolean } };
  }
}
