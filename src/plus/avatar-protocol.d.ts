import "orca";
declare module "orca" {
  interface PluginRequests {
    "deck.avatar": { input: { id: string; key: string }; output: { src: string | null; retry?: boolean } };
  }
}
