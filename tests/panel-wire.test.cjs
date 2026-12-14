'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');

// Use the production worker and its dependencies; only resolve the extensionless
// imports normally resolved by Orca's TS loader. No Orca profile or credentials.
function enableTypeScriptImports(t) {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.includes('/src/') && specifier.startsWith('.') &&
          !/\.\w+$/.test(specifier)) specifier += '.ts';
      return next(specifier, context);
    },
  });
  t.after(() => hook.deregister());
}

test('native, cached and offline snapshots cross Orca’s JSON-only panel boundary', async t => {
  enableTypeScriptImports(t);
  const { createDeckWorker } = await import('../src/plus/deck-worker.ts');
  const handlers = new Map(), pushes = [];
  let failed = false;
  const snapshotRow = {id:'synthetic', status:'idle', createdAt:undefined, unread:false,
    lastMessageAt:123};
  const worker = createDeckWorker(() => ({
    hostApiOnly:undefined,
    async inventory() {
      if (failed) throw Object.assign(new Error('synthetic inventory failure'), {code:'unavailable'});
      return { sessions:[snapshotRow], warnings:[], focusedWorkspaceId:null, relations:[] };
    },
  }));
  worker.activate({
    grantedCapabilities:[], events:{on:()=>({dispose(){}})}, commands:{register(){}},
    panels:{handle:(n,h)=>handlers.set(n,h),post:(_n,snapshot)=>pushes.push(snapshot)},
    host:{call:async()=>null},
  });
  t.after(worker.deactivate);
  function jsonOnly(value) {
    // The real host checks z.json() after structured clone, not JSON.stringify()
    // (which would silently omit undefined and mask the original regression).
    assert.deepStrictEqual(structuredClone(value), JSON.parse(JSON.stringify(value)));
  }
  const get = refresh => handlers.get('deck.get')({refresh});
  const first = await get(true);
  jsonOnly(first); jsonOnly(await get(false));
  assert.equal(first.sessions[0].unread, false);
  assert.equal(first.focusedWorkspaceId, null);
  assert.equal(first.sessions[0].lastMessageAt, 123);
  failed = true;
  const offline = await get(true);
  jsonOnly(offline);
  assert.match(offline.error,/local Orca session data unavailable \(unavailable\)/i);
  assert.equal(offline.sessions[0].status,'offline');
  assert.equal(offline.sessions[0].lastMessageAt,undefined);
  assert.equal(pushes.length,2);
  pushes.forEach(jsonOnly);
});

test('Plus uses only approved native inventory, distinguishes failed sessions from offline, and refuses stale actions', async t => {
  enableTypeScriptImports(t);
  const { createDeckWorker } = await import('../src/plus/deck-worker.ts');
  const { createPlusAdapter } = await import('../src/plus/adapter.ts');
  const grants = ['agent:read', 'workspace:read', 'workspace:write', 'settings:own'];
  const handlers = new Map(), calls = [], statuses = [];
  let available = true, readCount = 0, opened = 0, avatars = 0, show = true;
  const api = {
    grantedCapabilities:grants,
    events:{on:()=>({dispose(){}})}, commands:{register(){}},
    panels:{handle:(n,h)=>handlers.set(n,h),post(){}},
    settings:{get:async name=>{assert.equal(name,'showStatusBar');return show;},onDidChange:()=>({dispose(){}})},
    host:{async call(name,args){
      calls.push(name);
      if (name === 'workspace.readContext') return {workspaceId:'fixture'};
      if (name === 'statusBar.update') { statuses.push(args); return {ok:true}; }
      assert.fail('Unexpected host call: ' + name);
    }},
  };
  const runtime = {
    async inventory() {
      ++readCount;
      if (!available) throw Object.assign(new Error('private error detail'), {code:'local_unavailable'});
      return { sessions:[{ id:'a', runtimeId:'fixture', status:'error', stateChangedAt:2, botAvatarKey:'fixture' },
        { id:'b', runtimeId:'fixture', status:'working', stateChangedAt:1 }],
      warnings:[], relations:[] };
    },
    async avatar() { ++avatars; return 'data:image/png;base64,fixture'; },
    async open() { ++opened; return {ok:true, exact:true, message:'fixture'}; },
  };
  const worker = createDeckWorker(orca=>createPlusAdapter(orca,{runtime}));
  worker.activate(api);
  t.after(worker.deactivate);
  const get = () => handlers.get('deck.get')({refresh:true});
  const healthy = await get();
  assert.equal(healthy.error,null);
  assert.equal(statuses.at(-1).text,'Sessions 1 working · 1 fail');
  assert.equal(statuses.at(-1).tone,'accent');

  const signal = new AbortController().signal;
  const avatar = (id, key = 'fixture') => handlers.get('deck.avatar')({id,key},{signal});
  assert.deepEqual(await avatar(healthy.sessions[0].id),{src:'data:image/png;base64,fixture'});
  assert.deepEqual(await avatar(healthy.sessions[1].id),{src:null});
  assert.deepEqual(await avatar(healthy.sessions[0].id, 'old-revision'),{src:null});
  assert.equal(avatars,1);
  assert.ok(!JSON.stringify(healthy).includes('data:image/'));
  runtime.avatar = async () => 'retry';
  assert.deepEqual(await avatar(healthy.sessions[0].id),{src:null,retry:true});
  for (const result of ['retry', 'data:image/png;base64,fixture']) {
    runtime.avatar = async () => {
      grants.splice(grants.indexOf('agent:read'),1);
      return result;
    };
    assert.deepEqual(await avatar(healthy.sessions[0].id),{src:null});
    grants.push('agent:read');
  }
  show = false; available = false;
  const offline = await get();
  assert.match(offline.error,/Full local Orca session data unavailable \(local_unavailable\)/);
  assert.ok(!offline.error.includes('private error detail'));
  assert.ok(offline.sessions.every(row=>row.status==='offline'));
  assert.equal(statuses.at(-1).text,'Session Deck Plus offline');
  assert.equal(statuses.at(-1).tone,'danger');
  assert.equal(statuses.at(-1).tooltip,offline.error);
  assert.equal(statuses.at(-1).visible,false);
  const click = await handlers.get('deck.open')({id:healthy.sessions[0].id},{signal:new AbortController().signal});
  assert.equal(click.ok,false);
  assert.equal(opened,0);
  assert.deepEqual(await avatar(healthy.sessions[0].id),{src:null});
  assert.equal(avatars,1);
  assert.match(click.message,/Full local Orca session data unavailable/);

  const beforeRevoked = readCount;
  grants.splice(grants.indexOf('agent:read'),1);
  assert.match((await get()).error,/needs Orca permission/);
  assert.equal(readCount,beforeRevoked);
  assert.ok(calls.every(name=>['statusBar.update','workspace.readContext'].includes(name)));
});

test('worker status counts native attention once, preserves working, and keeps fail-only neutral', async t => {
  enableTypeScriptImports(t);
  const { createDeckWorker } = await import('../src/plus/deck-worker.ts');
  const handlers = new Map(), status = [];
  let rows = [{id:'1',status:'working',botNeedsYou:true},{id:'2',status:'waiting',botNeedsYou:true},{id:'3',status:'error'}];
  const worker = createDeckWorker(() => ({
    async inventory(){ return {sessions:rows,focusedWorkspaceId:null,relations:[],warnings:[]}; }
  }));
  worker.activate({grantedCapabilities:[],events:{on:()=>({dispose(){}})},commands:{register(){}},
    panels:{handle:(name,handler)=>handlers.set(name,handler),post(){}},
    host:{async call(name,value){ if(name==='statusBar.update')status.push(value); }}});
  t.after(worker.deactivate);
  const refresh = () => handlers.get('deck.get')({refresh:true});
  assert.equal((await refresh()).sessions[0].botNeedsYou,true);
  assert.equal(status.at(-1).text,'Sessions 1 working · 2 waiting · 1 fail');
  assert.equal(status.at(-1).tone,'warning');
  rows = [{id:'3',status:'error',botNeedsYou:null}];
  await refresh(); assert.equal(status.at(-1).text,'Sessions 0 working · 1 fail'); assert.equal(status.at(-1).tone,'neutral');
});
