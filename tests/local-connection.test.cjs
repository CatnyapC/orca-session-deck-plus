// Exercises the actual transport with in-memory owner-session metadata and a synthetic pipe.
// No operating-system credential, pipe, file, host, or user data is accessed.
const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/plus/local-connection.cjs'), 'utf8');
const { endpointFor: resolveEndpoint } = require('../src/plus/local-connection.cjs');
const endpointFor = meta => resolveEndpoint(meta, "win32");
const endpoint = '\\\\.\\pipe\\orca-14-abcd';
const fixture = () => ({ pid:14, runtimeId:'abcd-1234', authToken:'fixture-only', transports:[{kind:'named-pipe', endpoint}] });
function mock(factory = request => ({ ...request, ok:true, result:{worktrees:[]}, _meta:{runtimeId:'abcd-1234'} }), mac = false) {
  let meta = fixture();
  if (mac) meta.transports = [{kind: "unix", endpoint: "/profile/o-14-abcd.sock"}];
  const calls = [], pipes = [];
  const metadata = () => Buffer.from(JSON.stringify(meta));
  const io = { openSync:()=>1, closeSync(){}, fstatSync:()=>({isFile:()=>true, size:metadata().length}),
    readSync:(fd,buf)=>metadata().copy(buf),
    lstatSync:p=>({isDirectory:()=>p==="/profile",isSocket:()=>p==="/profile/o-14-abcd.sock",uid:501,mode:0o700}) };
  const net = {createConnection(target) {
    pipes.push(target);
    const socket = new EventEmitter();
    socket.destroy = () => {}; socket.setEncoding = () => {};
    socket.write = line => {
      const request = JSON.parse(line); calls.push(request);
      const reply = factory(request);
      queueMicrotask(() => socket.emit('data', JSON.stringify(reply) + '\n'));
    };
    queueMicrotask(() => socket.emit('connect'));
    return socket;
  }};
  const module = {exports:{}};
  const deps = {'node:path':mac ? path.posix : path.win32, 'node:fs':io, 'node:net':net, 'node:crypto':{...require('node:crypto'),randomUUID:()=> 'request'},
    './metadata.cjs':{safePath:()=>true,localAbsolute:()=>true}};
  vm.runInNewContext(source, { module, require:m => { if (!deps[m]) throw Error(m); return deps[m]; },
    Buffer, process:{platform:mac ? "darwin" : "win32",execPath:mac ? "/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper" : 'C:\\Orca\\Orca.exe',getuid:()=>501,env:{ORCA_USER_DATA_PATH:mac ? "/profile" : 'C:\\profile'}},
    setTimeout, clearTimeout });
  return { connect:module.exports.connectLocal, calls, pipes, change: next=>{ meta=next; } };
}
test('only the single same-machine, same-PID and same-instance named pipe is accepted', () => {
  assert.equal(endpointFor(fixture()), endpoint);
  for (const bad of ['tcp://127.0.0.1:3000','\\\\remote\\pipe\\orca-14-abcd','\\\\.\\pipe\\orca-14-ffff','\\\\.\\pipe\\orca-42-abcd'])
    assert.throws(() => endpointFor({...fixture(), transports:[{kind:'named-pipe',endpoint:bad}]}));
  for (const t of [[],[...fixture().transports,...fixture().transports],[{kind:'websocket',endpoint}]])
    assert.throws(() => endpointFor({...fixture(), transports:t}));
  assert.throws(() => endpointFor({...fixture(),authToken:null}));
});
test('request goes only to owner endpoint; auth stays out of stable metadata and errors', async () => {
  const h=mock(); const c=await h.connect(async write => !write);
  assert.deepEqual(Object.keys(c.metadata),['runtimeId']);
  assert.deepEqual((await c.read('worktree.ps',{limit:10000})).worktrees.length,0);
  for (const m of ['file.read','agent.send','agentActivity.setRead','bots.chats.open']) await assert.rejects(c.read(m,{}));
  assert.equal(h.calls.length,1); assert.deepEqual(h.pipes,[endpoint]);
  assert.equal(h.calls[0].authToken,'fixture-only');
  const bad=mock(() => ({ id:'request',ok:false,error:{message:'fixture-only'} }));
  await assert.rejects((await bad.connect(async()=>true)).read('worktree.ps'), e=>!String(e).includes('fixture-only'));
});
test('denial, cancellation and a restarted host fail closed; no mutation is dispatched', async () => {
  const h=mock(); let allow=true;
  const c=await h.connect(async () => allow); allow=false;
  await assert.rejects(c.read('session.tabs.activate',{})); allow=true;
  await assert.rejects(c.read('session.tabs.activate',{},1000,AbortSignal.abort()));
  h.change({...fixture(),authToken:'rotated-fixture'});
  await assert.rejects(c.read('session.tabs.activate',{}));
  assert.equal(h.pipes.length,0);
});
test('a mismatched instance, missing identity, or different response ID is rejected', async () => {
  for (const delta of [{id:'wrong'}, {_meta:undefined}, {_meta:{runtimeId:'other'}}]) {
    const h=mock(() => ({id:'request',ok:true,result:{},_meta:{runtimeId:'abcd-1234'},...delta}));
    await assert.rejects((await h.connect(async()=>true)).read('worktree.ps'));
  }
});
test('Bot proof returns identity only, never summaries supplied by a host', async () => {
  const h=mock(()=>({ id:'request', ok:true, _meta:{runtimeId:'abcd-1234'}, result:{
    kind:'chat', orcaSessionId:'test', places:[{hostId:'local',worktreeId:'folder:test',paneKey:'pane',lastReply:'fixture summary'}]
  }}));
  const proof=await (await h.connect(async()=>true)).read('agent.show',{id:'orca_session_id:test'});
  assert.equal(JSON.stringify(proof),JSON.stringify({kind:'chat',orcaSessionId:'test',places:[{hostId:'local',worktreeId:'folder:test',paneKey:'pane'}]}));
});
test('macOS packaged helper exchanges the same fenced RPC over its Unix socket', async () => {
  const h = mock(undefined, true);
  const c = await h.connect(async write => !write);
  assert.equal((await c.read('worktree.ps')).worktrees.length, 0);
  assert.deepEqual(h.pipes, ['/profile/o-14-abcd.sock']);
  await assert.rejects(c.read('agentActivity.setRead', {}));
  h.change({...fixture(), transports:[{kind:'unix',endpoint:'/another/o-14-abcd.sock'}]});
  await assert.rejects(c.read('worktree.ps'));
  assert.equal(h.pipes.length, 1);
});
