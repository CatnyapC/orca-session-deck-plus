'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const vm = require('node:vm'), crypto = require('node:crypto'), net = require('node:net');
const source = fs.readFileSync(path.join(__dirname, '../src/plus/local-connection.cjs'), 'utf8');
const meta = endpoint => ({pid:14,runtimeId:'abcd-1234',authToken:'synthetic-only',transports:[{kind:'unix',endpoint}]});
function load(profile, options = {}) {
  const module = {exports:{}};
  const stats = p => ({uid:501,mode:0o700,isDirectory:()=>!p.endsWith('.sock'),isSocket:()=>p.endsWith('.sock'),...options.stat?.(p)});
  const deps = {'node:fs':{lstatSync:stats},'node:path':path.posix,'node:crypto':crypto,'node:net':net,
    './metadata.cjs':{safePath:()=>true,localAbsolute:p=>typeof p==='string' && p.startsWith('/') && !p.startsWith('//')},...options.deps};
  vm.runInNewContext(source,{module,require:n=>deps[n],Buffer,setTimeout,clearTimeout,
    process:{platform:'darwin',getuid:()=>501,env:{ORCA_USER_DATA_PATH:profile},
      execPath:'/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper',...options.process}});
  return module.exports;
}
test('Darwin accepts only one exact private local socket; Windows pipes and other hosts stay rejected', () => {
  const {endpointFor} = load('/profile');
  const target='/profile/o-14-abcd.sock';
  assert.equal(endpointFor(meta(target)),target);
  for (const endpoint of ['/elsewhere/o-14-abcd.sock','/profile/o-15-abcd.sock','/profile/o-14-ffff.sock','tcp://localhost:1234'])
    assert.throws(()=>endpointFor(meta(endpoint)));
  for (const transports of [[],[...meta(target).transports,...meta(target).transports],[{kind:'named-pipe',endpoint:target}]])
    assert.throws(()=>endpointFor({...meta(target),transports}));
  assert.throws(()=>endpointFor(meta(target),'linux'));
  for (const stat of [()=>({uid:502}),()=>({mode:0o755}),()=>({isDirectory:()=>false,isSocket:()=>false})])
    assert.throws(()=>load('/profile',{stat}).endpointFor(meta(target)));
});
test('long Unicode profiles use Orca’s UID/profile-hash short socket directory with private ancestors', () => {
  const profile='/profile/'+ '会话'.repeat(30);
  const root='/tmp/.orca-daemon-501';
  const target=`${root}/${crypto.createHash('sha256').update(profile).digest('hex').slice(0,12)}/o-14-abcd.sock`;
  assert.equal(load(profile).endpointFor(meta(target)),target);
  assert.throws(()=>load(profile,{stat:p=>p===root?{mode:0o777}:{}}).endpointFor(meta(target)));
  assert.throws(()=>load(profile).endpointFor(meta('/tmp/arbitrary/o-14-abcd.sock')));
});
test('unpackaged executables and unsupported platforms fail before metadata is opened', async () => {
  for (const process of [{execPath:'/usr/local/bin/node'},{execPath:'/tmp/Orca Helper'},{platform:'linux'}])
    await assert.rejects(load('/profile',{process}).connectLocal(async()=>true),{code:'local_unavailable'});
});
test('real Darwin Unix socket round trip uses only a synthetic profile and credential', {skip:process.platform!=='darwin'}, async t => {
  const profile=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'deck-ipc-')));
  const endpoint=path.join(profile,'o-14-abcd.sock');
  const server=net.createServer(socket=>socket.once('data',bytes=>{
    const req=JSON.parse(bytes.toString());
    assert.equal(req.authToken,'synthetic-only');
    assert.equal(req.method,'worktree.ps');
    socket.end(JSON.stringify({id:req.id,ok:true,_meta:{runtimeId:'abcd-1234'},result:{worktrees:[]}})+'\n');
  }));
  t.after(()=>{server.close();fs.rmSync(profile,{recursive:true,force:true});});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(endpoint,resolve);});
  fs.chmodSync(endpoint,0o600);
  fs.writeFileSync(path.join(profile,'orca-runtime.json'),JSON.stringify(meta(endpoint)),{mode:0o600});
  const actualMetadata=require('../src/plus/metadata.cjs');
  const execPath='/fixture/Orca.app/Contents/MacOS/Orca';
  const metadata={...actualMetadata,safePath:p=>p===execPath || actualMetadata.safePath(p)};
  const c=await load(profile,{deps:{'node:fs':fs,'./metadata.cjs':metadata},process:{execPath,getuid:()=>process.getuid()}}).connectLocal(async write=>!write);
  assert.equal((await c.read('worktree.ps')).worktrees.length,0);
  fs.chmodSync(endpoint,0o666);
  await assert.rejects(c.read('worktree.ps'),{code:'local_unavailable'});
});
