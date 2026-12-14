import { assert, mockHost, mountWorker, test } from "orca/testing";
import { createPlusAdapter } from "./plus/adapter";
import { createDeckWorker } from "./plus/deck-worker";
import type { OrcaWorkerApi } from "orca/worker";
import type { Session, Snapshot } from "./protocol";
import type { LocalRuntime } from "./plus/local-runtime.cjs";

const capabilities = ["workspace:read", "agent:read", "workspace:write", "settings:own"];
const events = ["agent.status.changed", "workspace.changed", "workspace.created", "workspace.removed"];

test("without the full local runtime, Plus explains the offline state instead of fabricating public rows", async () => {
  const host = mockHost({capabilities, results: {"statusBar.update": {ok: true}}});
  const worker = createDeckWorker(orca => createPlusAdapter(orca, { runtime: {
    inventory: async () => { throw Object.assign(new Error("fixture"), {code: "local_unavailable"}); },
    avatar: async () => null,
    activeSession: async () => null,
    open: async () => ({ok:false, exact:false, message:"fixture"}),
  }}));
  const w = await mountWorker({default:worker.activate, deactivate:worker.deactivate}, {host, events});
  try {
    const snapshot = await w.request("deck.get", {refresh: true});
    assert.equal(snapshot.sessions.length, 0);
    assert.equal(snapshot.error, "Full local Orca session data unavailable (local_unavailable). Reopen this panel or refresh to retry.");
    assert.equal(host.callsOf("workspace.list").length, 0);
    assert.equal(host.callsOf("workspace.open").length, 0);
  } finally { await w.deactivate(); }
});

test("Plus binds native identities and honors navigation capability revocation", async () => {
  let runtimeId = "one", opens = 0, contextReads = 0;
  const workspaceId = "folder:demo";
  const grants = [...capabilities];
  const host = {
    grantedCapabilities: grants,
    host: { call: async (name: string) => {
      if (name === "workspace.readContext") { contextReads++; return {workspaceId}; }
      throw Error("Unexpected hosted method " + name);
    }},
  } as unknown as OrcaWorkerApi;
  const old: Session = {source:"orca", id:"pane", workspaceId, workspace:"Demo", hostId:"local",
    title:"Native title", titleExact:true, provider:"codex", terminalId:null, sessionId:"stable-chat",
    status:"done", stateChangedAt:101, paneKey:"pane", tabId:"tab", unread:true, sleepingBot:true};
  const native: LocalRuntime = {
    inventory: async () => ({sessions:[{...old,runtimeId}], relations:[], warnings:[],
      coverage:{workspaces:1,agentRows:1,missing:0,remote:0,ambiguous:0,noTab:0,unreadUnknown:0,botHomes:0,botRows:0,openChatTabs:1}}),
    avatar: async () => null,
    activeSession: async (_workspace, rows) => rows[0].id,
    open: async (_row, _signal, turn) => { assert.equal(turn,101); opens++; return {ok:true,exact:true,message:"fixture"}; },
  };
  const empty: Snapshot = {sessions:[], focusedWorkspaceId:null, checkedAt:0, warnings:[], error:null};
  const adapter = createPlusAdapter(host, {runtime:native});
  const first = await adapter.inventory(empty,new Map());
  const row = first.sessions[0];
  assert.equal(row.unread,true);
  assert.equal(await adapter.active!({...empty,...first}),row.id);
  assert.equal(contextReads,3);
  const signal = new AbortController().signal;
  assert.equal((await adapter.open(row,signal,101)).exact,true);
  runtimeId = "two";
  const second = await adapter.inventory(empty,new Map());
  assert.equal(second.sessions[0].id === row.id,false);
  grants.splice(grants.indexOf("workspace:write"),1);
  assert.equal((await adapter.open(second.sessions[0],signal,101)).ok,false);
  assert.equal(opens,1);
});

test("turning off paired hosts cannot republish a stale mixed inventory", async () => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const entering = new Promise<void>(resolve => { started = resolve; });
  let reads = 0, enabled = false;
  const remote: Session = { source: "orca", id: "remote", workspaceId: "folder:remote",
    workspace: "Remote", title: "Remote", hostId: "runtime:paired", provider: "codex",
    sessionId: "chat", terminalId: null, status: "working", stateChangedAt: 1, unread: null };
  const panels = new Map<string, (data: any) => Promise<Snapshot>>();
  const published: Snapshot[] = [];
  const statuses: string[] = [];
  const fakeOrca = {
    grantedCapabilities: [], settings: {},
    panels: { handle: (key: string, fn: (data: any) => Promise<Snapshot>) => panels.set(key, fn),
      post: (_key: string, value: Snapshot) => published.push(value) },
    host: { call: async (_key: string, data: { text: string }) => statuses.push(data.text) },
    commands: { register() {} }, events: { on: () => ({ dispose() {} }) }, log() {},
  } as unknown as OrcaWorkerApi;
  const worker = createDeckWorker(() => ({
    setPaired(value) { const changed = value !== enabled; enabled = value; return changed; },
    async inventory() {
      if (++reads !== 1) throw new Error("follow-up local refresh failed");
      const stale = { sessions: [remote], warnings: ["Paired fixture"], focusedWorkspaceId: null,
        offlineDevices: ["Remote"] };
      started();
      await gate;
      return stale;
    },
    async open() { throw new Error("Unexpected open"); },
  }));
  worker.activate(fakeOrca);
  try {
    const old = panels.get("deck.paired")!({ paired: true, refresh: true });
    await entering;
    const disabled = panels.get("deck.paired")!({ paired: false, refresh: true });
    release();
    const values = [await old, await disabled, ...published];
    assert.equal(values.some(value => value.sessions.length > 0 || "offlineDevices" in value), false);
    assert.equal(statuses.some(text => text.includes("1 working")), false);
    assert.equal(enabled, false);
  } finally { release(); worker.deactivate(); }
});
