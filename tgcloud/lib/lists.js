// Spam-list checks. Nothing about chats or people is stored. The only thing kept is a
// short-lived cached copy of each downloaded list (public data, refreshed every 3 hours),
// split into pieces because a cache value can hold at most 64 KB.
import { api, fetch, cache } from 'sdk';
import { LISTS } from './config.js';
import { esc, mention, send } from './util.js';

const BUCKETS = 16;
const LIST_TTL = 24 * 3600;        // an old copy is better than none if refreshing fails
const REFRESH_MS = 3 * 3600000;    // how old a copy may get before it's downloaded again

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '') + BUCKETS; // piece count is part of the key

function parseList(format, text) {
  const ids = new Set();
  if (format === 'countersign') {
    const j = JSON.parse(text);
    for (const k of Object.keys((j && j.data) || {})) if (/^\d{5,15}$/.test(k)) ids.add(Number(k));
  } else if (format === 'json_array') {
    const j = JSON.parse(text);
    const arr = Array.isArray(j) ? j : (j.ids || j.data || []);
    for (const v of arr) {
      const id = String(typeof v === 'object' && v ? (v.id ?? v.user_id) : v);
      if (/^\d{5,15}$/.test(id)) ids.add(Number(id));
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      const id = line.split(',')[0].trim();
      if (/^\d{5,15}$/.test(id)) ids.add(Number(id));
    }
  }
  return ids;
}

// Download a list. Returns a Set of IDs, or null if it couldn't be fetched or looks broken.
// `note` is told why it failed.
export async function downloadList(src, note) {
  try {
    const res = await fetch(src.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ids = parseList(src.format, await res.text());
    if (ids.size < (src.minIds ?? 100)) throw new Error(`only ${ids.size} IDs`);
    return ids;
  } catch (e) {
    console.warn(`${src.name} download failed:`, e.message);
    note?.(e.message);
    return null;
  }
}

// Refresh the cached copy of a list. Returns the Set (or null on failure).
async function refreshCache(src, note) {
  const ids = await downloadList(src, note);
  if (!ids) return null;
  const buckets = Array.from({ length: BUCKETS }, () => []);
  for (const id of ids) buckets[id % BUCKETS].push(id);
  const s = slug(src.name);
  let cacheable = true;
  try { await Promise.all(buckets.map((ids, b) => cache.set(`list:${s}:${b}`, ids, { ttl: LIST_TTL }))); }
  catch (e) { cacheable = false; } // a piece over 64 KB: fall back to downloading each time
  if (cacheable) await cache.set(`list:${s}:meta`, { count: ids.size, at: Date.now() }, { ttl: LIST_TTL - 60 });
  return ids;
}

// For /update: { ok, count } or { ok: false, why }.
export async function updateList(src) {
  let why = 'the download failed';
  const ids = await refreshCache(src, (m) => { why = m; });
  return ids ? { ok: true, count: ids.size } : { ok: false, why };
}

// Run hourly. A download that fails is tried again an hour later.
export async function refreshOldLists() {
  for (const src of LISTS.filter((l) => l.kind === 'list')) {
    const meta = await cache.get(`list:${slug(src.name)}:meta`);
    if (!meta?.at || Date.now() - meta.at > REFRESH_MS) await refreshCache(src);
  }
}

// The whole list, from the cached copy when it's complete, otherwise downloaded.
export async function loadList(src) {
  const s = slug(src.name);
  if (await cache.get(`list:${s}:meta`)) {
    const pieces = await cache.getMany(Array.from({ length: BUCKETS }, (_, b) => `list:${s}:${b}`));
    if (pieces.every(Boolean)) return new Set(pieces.flat());
  }
  return refreshCache(src);
}

async function onDownloadedList(src, userId) {
  const s = slug(src.name);
  if (await cache.get(`list:${s}:meta`)) {
    const bucket = await cache.get(`list:${s}:${userId % BUCKETS}`);
    if (bucket) return bucket.includes(userId);
  }
  const ids = await refreshCache(src);
  return ids ? ids.has(userId) : false; // fail-open
}

function pick(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

async function onLookupList(src, userId) {
  try {
    const res = await fetch(src.url.replace('{id}', String(userId)), { headers: { Accept: 'application/json' } });
    const body = await res.json().catch(() => null);
    if (!body || typeof body !== 'object') return false;
    if (src.format === 'ok') return body.ok === true;
    if (src.format.startsWith('field:')) return !!pick(body, src.format.slice(6));
  } catch (e) {
    console.warn(`${src.name} lookup failed:`, e.message);
  }
  return false; // fail-open
}

// Is this person on any list? Returns the list's config entry, or null.
export async function checkUser(userId) {
  for (const src of LISTS) {
    const hit = src.kind === 'lookup' ? await onLookupList(src, userId) : await onDownloadedList(src, userId);
    if (hit) return src;
  }
  return null;
}

// Kick: ban (which also deletes their messages), then lift the ban right away.
// They aren't blocked for good; if they rejoin they're checked again.
export async function kick(chatId, userId) {
  try {
    await api.banChatMember({ chat_id: chatId, user_id: userId, revoke_messages: true });
  } catch (e) {
    console.warn('kick failed', e.description || e.message);
    return false;
  }
  try { await api.unbanChatMember({ chat_id: chatId, user_id: userId, only_if_banned: true }); } catch {}
  return true;
}

// Tell the whole chat, so everyone can see the bot working.
export async function announceRemoval(chatId, user, src) {
  await send(chatId,
    `🛡️ Removed ${mention(user)}: they're on the <b>${esc(src.name)}</b> spam list.` +
    (src.appeal ? `\nListed by mistake? Appeal at ${esc(src.appeal)}` : ''));
}

export async function announceCantRemove(chatId, user, src) {
  await send(chatId,
    `⚠️ Heads up: ${mention(user)} is on the <b>${esc(src.name)}</b> spam list. I can't remove them, so an admin should.\n` +
    `<i>Make me an admin with "Ban users" and I'll remove listed accounts myself.</i>`);
}
