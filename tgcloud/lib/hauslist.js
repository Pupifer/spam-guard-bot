// A local copy of URLhaus's own list of malware links from the past 30 days, so known ones are
// caught without asking. It comes straight from URLhaus. This is their links-only file: the
// full table (recent.csv) is over the 30 MB the platform lets one response be. Kept as fingerprints, in pieces because a cache value holds at most 64 KB.
import { fetch, kv, cache, tasks } from 'sdk';

const PIECES = 128;
const KEEP = 3 * 86400;          // seconds: an old copy is better than none if refreshing fails
const REFRESH_MS = 3 * 3600000;  // how old the copy may get before it's downloaded again
const MIN_LINKS = 100;           // fewer than this is treated as a broken download

// Same link with http or https, with or without a final slash or #fragment.
function normal(url) {
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^/?#]+)([^#]*)/i.exec(url);
  return m ? m[1].toLowerCase() + m[2].replace(/\/$/, '') : null;
}

function fingerprint(s) {
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619) >>> 0;
    b = Math.imul(b ^ c, 2246822519) >>> 0;
  }
  return { piece: a % PIECES, print: a.toString(36) + '.' + b.toString(36) };
}

// The malware link in one line of either file. Table rows also hold a link to URLhaus's own page about it.
function linkIn(row) {
  if (/^https?:\/\//i.test(row)) return row.trim(); // the links-only file: one per line
  for (const m of row.matchAll(/(?:^|,)\s*(?:"(https?:\/\/(?:[^"]|"")*)"|(https?:\/\/[^,\s"]+))/gi)) {
    const u = m[1] ? m[1].replace(/""/g, '"') : m[2];
    if (!/^https?:\/\/urlhaus\.abuse\.ch\//i.test(u)) return u;
  }
  return null;
}

// Is this link on the copy? null when there's no copy yet (one is then requested).
export async function onLocalList(url) {
  try {
    const n = normal(url);
    if (!n) return false;
    const { piece, print } = fingerprint(n);
    const [meta, prints] = await cache.getMany(['uhl:meta', `uhl:${piece}`]);
    if (!meta || !prints) {
      if (await cache.add('uhl:asked', 1, { ttl: 600 })) await tasks.enqueue('hauslist', {});
      return null;
    }
    return prints.includes(print);
  } catch (e) {
    console.warn('local list lookup failed', e.message);
    return null;
  }
}

export const listInfo = () => cache.get('uhl:meta');

// How the last download went, for /test: { at, what }. "started" that stays means it was cut off.
export const lastDownload = () => cache.get('uhl:last');
const note = async (what) => { try { await cache.set('uhl:last', { at: Date.now(), what }, { ttl: KEEP }); } catch {} };

// Download a fresh copy if the current one is old. Run every hour by a schedule, so a download
// that fails or hangs is tried again an hour later. Returns { ok, count } or { ok: false, why }.
export async function refreshList({ force = false } = {}) {
  const meta = await listInfo();
  if (!force && meta && Date.now() - meta.at < REFRESH_MS) return { ok: true, count: meta.count };
  const key = await kv.get('key:urlhaus');
  if (!key) return { ok: false, why: 'no URLhaus key set' };
  let text;
  await note('started, but no answer yet');
  try {
    const res = await fetch(`https://urlhaus-api.abuse.ch/v2/files/exports/${encodeURIComponent(key)}/urls_recent.txt`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    text = await res.text();
  } catch (e) {
    // The key is part of the address, so keep it out of the log.
    const why = String(e.message).split(key).join('***').slice(0, 200);
    console.warn('URLhaus list download failed:', why);
    await note(`failed: ${why}`);
    return { ok: false, why };
  }
  await note(`downloaded ${Math.round(text.length / 1024)} KB, but reading it didn't finish`);
  const pieces = Array.from({ length: PIECES }, () => new Set());
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    const u = line.startsWith('#') ? null : linkIn(line);
    const n = u && normal(u);
    if (!n) continue;
    const { piece, print } = fingerprint(n);
    pieces[piece].add(print);
    count++;
  }
  if (count < MIN_LINKS) {
    const why = `only ${count} links in ${Math.round(text.length / 1024)} KB`;
    console.warn('URLhaus list looks broken:', why);
    await note(why);
    return { ok: false, why };
  }
  try {
    await Promise.all(pieces.map((p, i) => cache.set(`uhl:${i}`, [...p], { ttl: KEEP })));
    await cache.set('uhl:meta', { at: Date.now(), count }, { ttl: KEEP - 60 });
  } catch (e) {
    console.warn('URLhaus list could not be saved:', e.message);
    const why = `couldn't save ${count} links: ${String(e.message).slice(0, 200)}`;
    await note(why);
    return { ok: false, why };
  }
  await note('ok');
  return { ok: true, count };
}
