'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { annotateChatAttention, readChatAttention } = require('../src/plus/bot-attention.cjs');

test('only verified, unique owner/chat pairs read active native attention; no item text or teammate rows', t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'plus-attention-fixture-')));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const db = new DatabaseSync(path.join(dir,'bot-items.sqlite'));
  db.exec('CREATE TABLE items(owner_bot_id TEXT,chat_id TEXT,status TEXT,acts_for_accounts TEXT,snoozed_until INTEGER,body TEXT); CREATE INDEX idx_items_owner_chat ON items(owner_bot_id,chat_id)');
  const add = db.prepare('INSERT INTO items VALUES (?,?,?,?,?,?)');
  for (const [owner,chat,state,forAccounts,snooze] of [
    ['a','orca_session_id:early','needs_you',null,99], ['a','future','needs_you',null,101],
    ['a','done','done',null,null], ['b','another','needs_you',null,null],
    ['a','other-human','needs_you','["mate"]',null], ['a','broken','needs_you',null,'bad-time']
  ]) add.run(owner,chat,state,forAccounts,snooze,'unrequested private content');
  db.close();
  const row = id => ({id,hostId:'local',botHome:true,navigation:'bot',botId:'a',botTargetKey:JSON.stringify(['a',id])});
  const rows = ['early','future','done','another','other-human','broken','dupe','orca_session_id:dupe'].map(row);
  rows.push({...row('terminal'),terminalId:'term_1'}, {...row('remote'),hostId:'remote'});
  const applied = annotateChatAttention(rows, pairs => {
    assert.equal(pairs.length, 6);
    return readChatAttention(dir,pairs,100);
  });
  assert.deepEqual(applied.map(r=>r.botNeedsYou), [true,false,false,false,false,null,null,null,undefined,undefined]);
  assert.ok(!JSON.stringify(applied).includes('unrequested private content'));
  assert.equal(annotateChatAttention(rows, () => { throw Error('unsupported'); })[0].botNeedsYou,null);
});

test('published runtime rows map verified owner+root even when displayed current session differs', async () => {
  const {createLocalRuntime}=require('../src/plus/local-runtime.cjs');
  const pane='structured-agent-session-current:leaf';
  const workspace={hostId:'local',worktreeId:'folder:home',displayName:'home',bot:'bot',botHome:true,
    agents:[{paneKey:pane,state:'working',agentType:'codex'}]};
  const view={worktree:'folder:home',tabs:[{id:'tab',type:'agent-session',sessionId:'current',title:'same title',leafId:'leaf'}]};
  let open=true,active=true;
  const runtime=createLocalRuntime(async()=>({metadata:{runtimeId:'runtime'},read:async(method)=>{
    switch (method) {
      case 'worktree.ps': return {worktrees:[workspace]};
      case 'session.tabs.listAll':return {snapshots:[view]};
      case 'agentActivity.orchestration':return {contexts:{}};
      case 'agentActivity.marks':return {marks:null};
      case 'bots.list':return {bots:[{id:'B',name:'bot',hostId:'local',folderWorkspaceId:'home'}]};
      case 'bots.chats':return {bot:'bot',chats:[{id:'root',home:false,closed:!open}]};
      case 'agent.show':return {kind:'chat',orcaSessionId:'orca_session_id:root',places:[{hostId:'local',worktreeId:'folder:home',paneKey:pane}]};
      default: throw Error('unexpected method '+method);
    }
  }}), {readChatAttention(pairs) {
    assert.deepEqual(pairs,[['B','root']]);
    return new Map([[JSON.stringify(pairs[0]),active]]);
  }});
  const rows=async()=> (await runtime.inventory()).sessions;
  assert.equal((await rows())[0].botNeedsYou,true);
  active=false; assert.equal((await rows())[0].botNeedsYou,false);
  open=false; assert.equal((await rows())[0].botNeedsYou,undefined);
});
