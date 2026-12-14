'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { registerHooks } = require('node:module');
const { createLocalRuntime } = require('../src/plus/local-runtime.cjs');
const { recordProof, key } = require('../src/plus/ordinary-chats.cjs');
function journal(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'deck-ordinary-')));
  const old = process.env.ORCA_USER_DATA_PATH; process.env.ORCA_USER_DATA_PATH = dir;
  const db = new DatabaseSync(path.join(dir,'agent-session-domain.db'));
  db.exec('CREATE TABLE agent_session_records(session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL)');
  const put = (id,extra={}) => db.prepare('INSERT OR REPLACE INTO agent_session_records VALUES (?,?)').run(id,
    JSON.stringify({provider:'opencode2',location:{workspaceId:'ws',executionHostId:'local'},...extra}));
  t.after(()=>{db.close(); if(old===undefined) delete process.env.ORCA_USER_DATA_PATH; else process.env.ORCA_USER_DATA_PATH=old;
    fs.rmSync(dir,{recursive:true,force:true});});
  return {db,put};
}
test('only the matching local native primary key is eligible: no transcript scans or title/provider-handle lookup', t=>{
  const {put} = journal(t); const row = {workspaceId:'ws',provider:'opencode2',sessionId:'native'};
  const exists = () => recordProof([row]).has(key(row));
  assert.equal(exists(),false);
  put('native'); assert.equal(exists(),true);
  for(const override of [{provider:'codex'},{location:{workspaceId:'wrong',executionHostId:'local'}},
    {location:{workspaceId:'ws',executionHostId:'other'}},{location:{workspaceId:'ws',executionHostId:'local',wslDistro:'Ubuntu'}},
    {conversationCommand:{phase:'committed',command:'clear',replacementSessionId:'new'}}]) {
    put('native',override); assert.equal(exists(),false);
  }
});
test('real panel handler on a recently closed tab restores that exact OpenCode conversation once; no create/ack of unknown turn',async t=>{
  const {put} = journal(t); put('one'); put('two');
  const hook = registerHooks({ resolve(s,c,n){return n(c.parentURL?.includes('/src/') && s.startsWith('.') && !/\.\w+$/.test(s)?s+'.ts':s,c);} });
  t.after(()=>hook.deregister());
  const { createDeckWorker } = await import('../src/plus/deck-worker.ts');
  const { createPlusAdapter } = await import('../src/plus/adapter.ts');
  const tab=id=>({id:'tab-'+id,sessionId:id,type:'agent-session',agent:'opencode2',title:'OpenCode 2 Chat'});
  let all=[tab('one'),tab('two')],active='tab-two',origin=true,clock=0;
  const effects=[],handlers=new Map();
  const snapshot = ()=>({worktree:'ws',activeTabId:active,tabs:all});
  const runtime=createLocalRuntime(async()=>({metadata:{runtimeId:'local-r'},read:async(m,p)=>{
    switch(m){
      case 'worktree.ps': return {worktrees:[{worktreeId:'ws',displayName:'demo',hostId:'local',isActive:!origin,agents:[]},
        {worktreeId:'elsewhere',hostId:'local',isActive:origin,agents:[]}]};
      case 'session.tabs.listAll':return {snapshots:[snapshot()]};
      case 'session.tabs.list':return snapshot();
      case 'agentActivity.orchestration':return {};
      case 'agentActivity.marks':return {};
      case 'bots.list':return {bots:[]};
      case 'worktree.activate':origin=false;effects.push(m);return {activated:true};
      case 'agentSession.reveal':assert.deepEqual(p,{sessionId:'one'});effects.push(m);all=[...all,tab('one')];active='tab-one';
        return {ok:true,sessionId:'one',workspaceId:'ws',agent:'opencode2',readable:true};
      default:assert.fail('Unexpected mutation or query: '+m);
    }
  }}),{now:()=>clock,pause:async()=>{clock+=100;}});
  const api={grantedCapabilities:['agent:read','workspace:read','workspace:write'],commands:{register(){}},events:{on(){return {dispose(){}}}},
    panels:{handle:(n,h)=>handlers.set(n,h),post(){}},host:{async call(n){return n==='workspace.readContext'?{workspaceId:'ws'}:null;}}};
  const worker=createDeckWorker(orca=>createPlusAdapter(orca,{runtime}));worker.activate(api);t.after(worker.deactivate);
  const get=()=>handlers.get('deck.get')({refresh:true});
  const old=(await get()).sessions.find(r=>r.sessionId==='one');all=[tab('two')];
  const closed=(await get()).sessions.find(r=>r.sessionId==='one');assert.equal(closed.canReopenChat,true);
  assert.equal(closed.id,old.id);assert.equal(closed.unread,null);assert.equal(closed.tabId,null);
  const result=await handlers.get('deck.open')({id:old.id},{signal:new AbortController().signal});
  assert.equal(result.exact,true,JSON.stringify(result));assert.deepEqual(effects,['worktree.activate','agentSession.reveal']);
  assert.equal((await get()).sessions.filter(r=>r.sessionId==='one').length,1);
  worker.deactivate();await new Promise(r=>setTimeout(r,5));
});
test('closed live pane: rejected reveal, wrong return, cancellation, ambiguity and missing records never acknowledge',async t=>{
 const {db,put}=journal(t);
 for(const mode of ['ok','refused','wrong-workspace','unreadable','no-tab','duplicate','deleted','abort','changed-owner','new-turn']){
  put('one');let target=false,count=0,ack=0,clock=0,bot=false;
  const ctl=new AbortController(),pane='structured-agent-session-one:leaf';
  const rt=createLocalRuntime(async()=>({metadata:{runtimeId:'r'}, read:async(m,p)=>{
    const tab={id:'new',sessionId:'one',agent:'opencode2',type:'agent-session'};
    const snapshot={worktree:'ws',tabs:target&&mode!=='no-tab'?(mode==='duplicate'?[tab,{...tab,id:'x'}]:[tab]):[],activeTabId:target&&mode!=='no-tab'?'new':'other'};
    switch(m){
      case 'worktree.ps':return {worktrees:[{worktreeId:'ws',hostId:'local',bot:bot?'some-bot':undefined,isActive:true,agents:[{paneKey:pane,state:'done',stateStartedAt:target&&mode==='new-turn'?101:100,agentType:'opencode2'}]}]};
      case 'session.tabs.listAll':return {snapshots:[snapshot]};case 'session.tabs.list':return snapshot;
      case 'agentActivity.orchestration':case 'agentActivity.marks':return {};case 'bots.list':return {bots:[]};
      case 'agentSession.reveal':count++;target=true;return {ok:mode!=='refused',readable:mode!=='unreadable',workspaceId:mode==='wrong-workspace'?'other':'ws',sessionId:'one',agent:'opencode2'};
      case 'agentActivity.setRead':ack++;assert.deepEqual(p,{paneKeys:[pane],read:true,upToTimestamp:100});return {};
      default:assert.fail(m);
    }
  }}),{now:()=>clock,pause:async()=>{clock+=1500;}});
  const row=(await rt.inventory()).sessions[0];assert.equal(row.canReopenChat,true,mode);
  if(mode==='deleted')db.exec('DELETE FROM agent_session_records');
  if(mode==='abort')ctl.abort();if(mode==='changed-owner')bot=true;
  const result=await rt.open(row,ctl.signal,100);
  assert.equal(result.exact,mode==='ok'||mode==='new-turn',mode);
  assert.equal(count,['abort','deleted','changed-owner'].includes(mode)?0:1,mode);assert.equal(ack,mode==='ok'?1:0,mode);
 }
});
