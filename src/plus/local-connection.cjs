// Narrow Windows adapter for the installed Orca local runtime. Mirrors Orca's
// runtime-rpc-socket-metadata, runtime-bootstrap and CLI connection/transport.
// This adapter never opens a network socket, launches a shell, or exposes an RPC
// dispatcher to the panel. Existing authenticated desktop owner session only.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createConnection } = require('node:net');
const { randomUUID } = require('node:crypto');
const { safePath, localAbsolute } = require('./metadata.cjs');

const reads = new Set(['window.list', 'layout.getRemoteSnapshots', 'worktree.ps', 'session.tabs.listAll', 'session.tabs.list',
  'agentActivity.orchestration', 'agentActivity.marks', 'bots.list', 'bots.chats', 'agent.show', 'bots.avatar.read', 'terminal.resolvePane']);
const writes = new Set(['terminal.reveal', 'worktree.activate', 'session.tabs.activate', 'agentSession.reveal', 'bots.chats.open', 'agentActivity.setRead']);
const fail = () => Object.assign(new Error('Local Orca session unavailable.'), { code: 'local_unavailable' });
function endpointFor(meta) {
  if (!meta || typeof meta.runtimeId !== 'string' || !/^[\w-]{4,128}$/.test(meta.runtimeId) ||
      !Number.isSafeInteger(meta.pid) || meta.pid < 1 || typeof meta.authToken !== 'string' ||
      !meta.authToken.length || meta.authToken.length > 4096) throw fail();
  const pipes = (Array.isArray(meta.transports) ? meta.transports : [meta.transport]).filter(t => t?.kind === 'named-pipe');
  const expected = '\\\\.\\pipe\\orca-' + meta.pid + '-' + meta.runtimeId.slice(0, 4);
  if (pipes.length !== 1 || pipes[0].endpoint !== expected) throw fail();
  return expected;
}
function readOwnerSession() {
  const profile = process.env.ORCA_USER_DATA_PATH;
  if (process.platform !== 'win32' || !localAbsolute(profile) ||
      !/^orca\.exe$/i.test(path.basename(process.execPath)) || !safePath(profile)) throw fail();
  const file = path.join(profile, 'orca-runtime.json');
  if (!safePath(file)) throw fail();
  const fd = fs.openSync(file, 'r');
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size < 1 || st.size > 65536) throw fail();
    const buf = Buffer.alloc(st.size + 1);
    try {
      if (fs.readSync(fd, buf, 0, buf.length, 0) !== st.size || !safePath(file)) throw fail();
      const meta = JSON.parse(buf.subarray(0, st.size).toString('utf8'));
      const endpoint = endpointFor(meta);
      return { runtimeId: meta.runtimeId, endpoint, authToken: meta.authToken };
    } finally { buf.fill(0); }
  } finally { fs.closeSync(fd); }
}
function exchange(owner, method, params, timeout, signal) {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const socket = createConnection(owner.endpoint);
    let size = 0, tail = '', settled = false;
    const finish = (ok, value) => {
      if (settled) return;
      settled = true; signal?.removeEventListener('abort', abort); clearTimeout(timer); socket.destroy(); tail = '';
      if (ok) resolve(value); else reject(fail()); // never expose raw IPC errors or payloads
    };
    const timer = setTimeout(() => finish(false), Math.max(1, Math.min(timeout, 15000)));
    const abort = () => finish(false);
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
    socket.once('connect', () => {
      if (signal?.aborted) return abort();
      socket.write(JSON.stringify({ id, method, params, authToken: owner.authToken }) + '\n');
    });
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      size += Buffer.byteLength(chunk);
      if (size > 16 * 1024 * 1024) return finish(false);
      tail += chunk;
      let nl;
      while (!settled && (nl = tail.indexOf('\n')) !== -1) {
        const line = tail.slice(0, nl); tail = tail.slice(nl + 1);
        if (!line.trim()) continue;
        try {
          const frame = JSON.parse(line);
          if (frame?._keepalive === true) continue;
          if (frame?.id !== id || frame.ok !== true || frame._meta?.runtimeId !== owner.runtimeId) return finish(false);
          finish(true, frame.result);
        } catch { finish(false); }
      }
    });
  });
}
async function connectLocal(authorize) {
  if (!authorize || !await authorize(false)) throw fail();
  const owner = readOwnerSession();
  return { metadata: { runtimeId: owner.runtimeId },
    async read(method, params, timeout = 15000, signal) {
      const write = writes.has(method);
      if ((!write && !reads.has(method)) || !await authorize(write)) throw fail();
      const current = readOwnerSession();
      if (current.runtimeId !== owner.runtimeId || current.endpoint !== owner.endpoint || current.authToken !== owner.authToken) throw fail();
      if (signal?.aborted) throw fail();
      const result = await exchange(current, method, params, timeout, signal);
      if (readOwnerSession().runtimeId !== owner.runtimeId) throw fail();
      // agent.show also includes display/last-reply summaries on some Orca versions.
      // Carry only the root and place identity used by Bot routing; never expose those extras.
      if (method === 'agent.show') return {
        kind: result?.kind, orcaSessionId: result?.orcaSessionId,
        places: Array.isArray(result?.places) ? result.places.map(({hostId, worktreeId, paneKey}) =>
          ({hostId, worktreeId, paneKey})) : []
      };
      return result;
    }
  };
}
module.exports = { connectLocal, endpointFor };
