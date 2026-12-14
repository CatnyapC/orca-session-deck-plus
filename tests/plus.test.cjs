'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {collect}=require('../src/plus/metadata.cjs');
const {focusBot,packagedCli}=require('../src/plus/navigation.cjs');
const uid=i=>'abba0000-0000-4000-8000-'+String(i).padStart(12,'0');
function data(t){
 const profile=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'deck-plus-'))),botRoot=path.join(profile,'bots'),dir=path.join(botRoot,'desk');
 fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'bot.json'),JSON.stringify({id:uid(1)}));
 const db=new DatabaseSync(path.join(profile,'agent-session-domain.db'));
 t.after(()=>{db.close();fs.rmSync(profile,{recursive:true,force:true})});
 db.exec(`CREATE TABLE agent_session_records(session_id TEXT PRIMARY KEY,record_json TEXT,adopted_native_id TEXT GENERATED ALWAYS AS (
 json_extract(record_json,'$.providerHandleChain[#-1].handle.threadId')) VIRTUAL);
 CREATE INDEX agent_session_records_adopted_native ON agent_session_records(adopted_native_id);
 CREATE INDEX idx_agent_session_clear_successor ON agent_session_records(CASE WHEN json_valid(record_json) THEN json_extract(record_json,'$.conversationCommand.replacementSessionId') END)`);
 const workspace={id:'folder:'+uid(2),kind:'folder',hostId:null,path:dir};
 const row={id:'public-row',workspaceId:workspace.id,provider:'codex',hostId:null,terminalId:null,sessionId:'provider-abc',status:'waiting'};
 const current={provider:'codex',location:{workspaceId:workspace.id,executionHostId:'local'},providerHandleChain:[{handle:{provider:'codex',threadId:row.sessionId}}],
   conversationNameSource:'user', conversationName:'My chosen name', transcript:'DO-NOT-EXPOSE'};
 const add=(id,body)=>db.prepare('INSERT OR REPLACE INTO agent_session_records(session_id,record_json) VALUES(?,?)').run(id,JSON.stringify(body));
 const read=(rows=[row],locs=[workspace])=>collect(rows,locs,{profile,botRoot});
 const previous=(id,to,extra={})=>add(id,{...current,providerHandleChain:[],conversationCommand:{command:'clear',phase:'committed',replacementSessionId:to},...extra});
 return {profile,botRoot,dir,db,workspace,row,current,add,previous,read};
}
test('exact folder and local provider handle recover only chosen title and stable clear root',t=>{
 const f=data(t);f.add(uid(3),f.current);f.previous(uid(4),uid(3));
 a.deepEqual(f.read().get(f.row.id),{title:'My chosen name',target:{botId:uid(1),chatId:uid(4),sessionId:uid(3)}});
 f.add(uid(3),{...f.current,conversationNameSource:'generated'});a.equal(f.read().get(f.row.id).title,undefined);
});
test('wrong host, WSL, placeholder, terminal, duplicate aliases or stale public row cannot gain a target',t=>{
 const f=data(t);f.add(uid(3),f.current);
 for (const row of [{...f.row,hostId:'ssh:x'},{...f.row,terminalId:'term'},{...f.row,status:'offline'},{...f.row,provider:'agent'}]) a.equal(f.read([row]).size,0);
 a.equal(f.read([f.row,{...f.row,id:'duplicate'}]).size,0);a.equal(f.read([f.row],[f.workspace,f.workspace]).size,0);
 for (const patch of [{executionHostId:'remote'},{wslDistro:'ubuntu'},{workspaceId:'another'}]){
   f.add(uid(3),{...f.current,location:{...f.current.location,...patch}});a.equal(f.read().size,0);
 }
 f.add(uid(3),f.current);f.add(uid(4),f.current);a.equal(f.read().size,0);
});
test('ambiguous, cyclic, cross-host and obsolete clear identities never dispatch a Bot action',t=>{
 const f=data(t);f.add(uid(3),f.current);f.previous(uid(4),uid(3),{location:{...f.current.location,executionHostId:'remote'}});a.equal(f.read().get(f.row.id).target,undefined);
 f.previous(uid(4),uid(3));f.previous(uid(5),uid(3));a.equal(f.read().get(f.row.id).target,undefined);
 f.db.prepare('DELETE FROM agent_session_records WHERE session_id=?').run(uid(5));
 f.previous(uid(6),uid(4));f.previous(uid(4),uid(6));f.add(uid(3),{...f.current,conversationCommand:{command:'clear',phase:'committed',replacementSessionId:uid(4)}});a.equal(f.read().size,0);
});
test('workspace named like a bot or symlinked bot manifest is not local identity proof',t=>{
 const f=data(t);f.add(uid(3),f.current);
 a.equal(f.read([f.row],[{...f.workspace,path:path.dirname(f.botRoot)}]).size,0);
 const manifest=path.join(f.dir,'bot.json');fs.renameSync(manifest,manifest+'.actual');fs.symlinkSync(manifest+'.actual',manifest);
 a.equal(f.read().size,0);
});
test('ordinary explicitly local chats only gain user-set metadata, missing schema fails closed',t=>{
 const f=data(t);f.add(uid(3),f.current);const ordinary={...f.workspace,path:path.dirname(f.botRoot),hostId:'local'};
 a.deepEqual(f.read([{...f.row,hostId:'local'}],[ordinary]).get(f.row.id),{title:'My chosen name'});
 f.db.exec('DROP INDEX idx_agent_session_clear_successor');a.equal(f.read().size,0);
});
test('only exact CLI result accepted, runs once with no shell and explicit local environment',async()=>{
 const target={botId:uid(1),chatId:uid(2),sessionId:uid(3)};
 const body={chatId:target.chatId,sessionId:target.sessionId,focused:true, title:'not propagated'};
 for(const [result,ok] of [[body,true],[{...body,chatId:uid(8)},false],[{...body,sessionId:uid(7)},false],[{...body,focused:false},false]]){
  let count=0;const run=(exe,args,opts,cb)=>{count++;a.equal(exe,'test-cli');a.deepEqual(args,['bot','chats','open',target.chatId,'--bot',target.botId,'--focus','--environment','local','--json']);a.equal(opts.shell,false);a.equal(opts.env.ORCA_PAIRING_CODE,undefined);a.equal(opts.env.ORCA_USER_DATA_PATH,os.tmpdir());cb(null,JSON.stringify({ok:true,result}));};
  a.equal(await focusBot(target,new AbortController().signal,{profile:os.tmpdir(),cli:()=>'test-cli',run}),ok);a.equal(count,1);
 }
});
test('invalid or cancelled request never launches; unknown executable layouts are unsupported',async()=>{
 const target={botId:'not-an-id',chatId:uid(2),sessionId:uid(3)}, never=()=>a.fail('launched');
 const opt={profile:os.tmpdir(),cli:()=>'fixed',run:never};
 a.equal(await focusBot(target,new AbortController().signal,opt),false);
 a.equal(await focusBot({...target,botId:uid(1)},AbortSignal.abort(),opt),false);
 a.equal(packagedCli({},'/something','linux'),null);
});
