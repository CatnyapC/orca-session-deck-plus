'use strict';
const { createHash } = require('node:crypto');
const MAX_BYTES = 640 * 1024;
const MAX_CACHE = 32;
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

function avatarKey(bot) {
  if (typeof bot.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(bot.id) ||
      typeof bot.avatar !== 'string' || !bot.avatar.startsWith('upload:') || bot.avatar.length > 256) return null;
  const revision = Number.isSafeInteger(bot.avatarRevision) ? bot.avatarRevision : null;
  const epoch = typeof bot.avatarRevisionEpoch === 'string' && bot.avatarRevisionEpoch.length <= 64 ? bot.avatarRevisionEpoch : null;
  return createHash('sha256').update(JSON.stringify([bot.id, bot.avatar, epoch, revision])).digest('hex');
}
function pngSource(value) {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_BYTES / 3) * 4 ||
      value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const raw = Buffer.from(value, 'base64');
  if (raw.length < 45 || raw.length > MAX_BYTES || raw.toString('base64') !== value ||
      !raw.subarray(0, 8).equals(PNG) || raw.readUInt32BE(8) !== 13 ||
      raw.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = raw.readUInt32BE(16), height = raw.readUInt32BE(20);
  if (!width || width !== height || width > 1024) return null;
  if (raw.readUInt32BE(raw.length - 12) || raw.toString('ascii', raw.length - 8, raw.length - 4) !== 'IEND') return null;
  return 'data:image/png;base64,' + value;
}

function createBotAvatarCache({ now = Date.now } = {}) {
  const cache = new Map();
  return (key, load) => {
    const hit = cache.get(key);
    if (hit && (hit.pending || hit.until > now())) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.result;
    }
    cache.delete(key);
    if (cache.size >= MAX_CACHE) {
      const oldest = [...cache].find(([, entry]) => !entry.pending);
      if (!oldest) return Promise.resolve(null);
      cache.delete(oldest[0]);
    }
    const entry = { pending: true, until: 0, result: null };
    entry.result = Promise.resolve().then(load).then(x => x === 'retry' ? x : pngSource(x?.png), () => null).then(source => {
      entry.pending = false;
      entry.until = now() + (source === 'retry' ? 0 : source ? 30_000 : 5_000);
      return source;
    });
    cache.set(key, entry);
    return entry.result;
  };
}
module.exports = { avatarKey, createBotAvatarCache, pngSource };
