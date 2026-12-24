// Link checks. Clean links are checked live every time. Links found to be bad are remembered
// in a shared cache (by a hash of the URL only, never tied to a chat) so repeats are removed
// without new lookups.
import { fetch, kv, cache } from 'sdk';
import { askOnce } from './patience.js';
import { onLocalList } from './hauslist.js';
import { SHORTENERS, OLD_DOMAINS, FILE_HOSTS, SHARED_HOSTS, NEW_DOMAIN_DAYS } from './config.js';

const TWO_PART_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'me.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp',
  'com.br', 'com.mx', 'co.za', 'com.ar', 'com.tr', 'com.cn', 'com.hk', 'co.in', 'co.kr', 'com.sg',
]);

// Hostname from a URL-ish string, without relying on URL().
export function hostOf(raw) {
  let s = String(raw).trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^:/?#]+)/i.exec(s);
  return m ? m[1].toLowerCase().replace(/\.$/, '') : null;
}

export function registrable(host) {
  if (!host || /^[\d.]+$/.test(host) || host.startsWith('[')) return null; // IP address
  const parts = host.split('.');
  if (parts.length < 2) return null;
  const last2 = parts.slice(-2).join('.');
  if (TWO_PART_SUFFIXES.has(last2) && parts.length >= 3) return parts.slice(-3).join('.');
  return last2;
}

const BAD_TTL = 7 * 86400; // remember a bad link for a week

// Short, safe cache key for any URL (two FNV-1a hashes).
function badKey(u) {
  let a = 0x811c9dc5, b = 0x01000193 ^ u.length;
  for (let i = 0; i < u.length; i++) {
    const c = u.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619) >>> 0;
    b = Math.imul(b ^ c, 2246822519) >>> 0;
  }
  return `bad:${a.toString(16)}${b.toString(16)}`;
}

async function rememberBad(urls, verdict, ttl) {
  for (const u of new Set(urls)) {
    try { await cache.set(badKey(u), verdict, { ttl: Math.max(60, Math.min(ttl, BAD_TTL)) }); } catch {}
  }
}

const withScheme = (u) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : 'http://' + u);

// Every link in a message or caption, from Telegram's own entity parsing (this also
// catches links hidden behind text).
export function extractUrls(msg, limit = 10) {
  const out = [];
  const scan = (text, entities) => {
    if (!text || !entities) return;
    for (const e of entities) {
      if (e.type === 'url') out.push(text.substr(e.offset, e.length));
      else if (e.type === 'text_link' && e.url) out.push(e.url);
    }
  };
  scan(msg.text, msg.entities);
  scan(msg.caption, msg.caption_entities);
  return [...new Set(out.map(withScheme))].slice(0, limit);
}

// Where a short link really goes. A HEAD request is made from Telegram's servers and
// redirects are followed there; the page itself is never downloaded or opened.
// Returns the final URL, or null if it couldn't be worked out.
export async function unshorten(url, failed) {
  try {
    let res = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': 'Mozilla/5.0 (link check)' } });
    if (res.url && res.url !== url) return res.url;
    if (res.status === 405 || res.status === 400 || res.status === 403) {
      // Some shorteners refuse HEAD. GET, but never read the body.
      res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (link check)' } });
      if (res.url && res.url !== url) return res.url;
    }
  } catch (e) {
    console.warn('unshorten failed', e.message);
    failed?.();
  }
  return null;
}

// `note`, on this and the next two, is told why a check failed (used by /test).
export async function safeBrowsing(urls, key, note) {
  try {
    const res = await fetch(`https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      body: fetch.body.json({
        client: { clientId: 'spam-guard-bot', clientVersion: '2.0' },
        threatInfo: {
          threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
          platformTypes: ['ANY_PLATFORM'],
          threatEntryTypes: ['URL'],
          threatEntries: urls.map((url) => ({ url })),
        },
      }),
    });
    if (!res.ok) { console.warn('safe browsing HTTP', res.status); note?.(`HTTP ${res.status}`); return null; }
    const hits = new Map();
    for (const m of (await res.json()).matches || []) hits.set(m.threat?.url, m.threatType);
    return hits;
  } catch (e) {
    console.warn('safe browsing failed', e.message);
    note?.(e.message);
    return null;
  }
}

export async function urlhaus(path, field, value, key, note) {
  try {
    const res = await fetch(`https://urlhaus-api.abuse.ch/v1/${path}/`, {
      method: 'POST', headers: { 'Auth-Key': key }, body: fetch.body.form({ [field]: value }),
    });
    if (!res.ok) { note?.(`HTTP ${res.status}`); return null; }
    return await res.json();
  } catch (e) {
    console.warn('urlhaus failed', e.message);
    note?.(e.message);
    return null;
  }
}

// .com and .net dates come straight from their registry. For everything else rdap.org finds the
// right registry and redirects there.
const REGISTRY = {
  com: 'https://rdap.verisign.com/com/v1/domain/',
  net: 'https://rdap.verisign.com/net/v1/domain/',
};
const DAY = 86400000;
const REMEMBER_DATE = 7 * 86400; // seconds; short enough to notice a domain that lapsed and was sold

// When the domain was registered (ms), via RDAP. null when it isn't published (HTTP 404, or no
// date in the answer) or the lookup failed; only a failure calls `note`.
async function registeredAt(domain, note) {
  const direct = REGISTRY[domain.split('.').pop()];
  try {
    const res = await fetch((direct || 'https://rdap.org/domain/') + domain, { headers: { Accept: 'application/rdap+json' } });
    if (res.status === 404) return null;
    if (!res.ok) { note?.(`HTTP ${res.status}`); return null; }
    const reg = ((await res.json()).events || []).find((e) => e.eventAction === 'registration');
    const t = reg ? Date.parse(reg.eventDate) : NaN;
    return Number.isNaN(t) ? null : t;
  } catch (e) {
    console.warn('rdap failed', domain, e.message);
    note?.(e.message);
    return null;
  }
}

const daysSince = (t) => (t == null ? null : Math.floor((Date.now() - t) / DAY));

// Always asks live (used by /test).
export const domainAgeDays = async (domain, note) => daysSince(await registeredAt(domain, note));

// The same, but a date already looked up this week is reused. It's public information, kept by
// domain name only, with nothing about who posted it or where.
async function rememberedAgeDays(ctx, domain, failed) {
  const key = `reg:${domain}`;
  try {
    const known = await cache.get(key);
    if (known) return daysSince(known);
  } catch {}
  // 0 stands for "no date published", so that isn't mistaken for a failure.
  const spec = { t: 'rdap', domain };
  const t = await askOnce(ctx, `rdap:${domain}`, () => linkAsk(spec), failed, spec) || null;
  if (t != null) { try { await cache.set(key, t, { ttl: REMEMBER_DATE }); } catch {} }
  return daysSince(t);
}

// Ask one question. Returns null when it couldn't be answered.
export async function linkAsk(q) {
  let failed = false;
  const fail = () => { failed = true; };
  if (q.t === 'rdap') { const r = await registeredAt(q.domain, fail); return failed ? null : r ?? 0; }
  if (q.t === 'short') { const d = await unshorten(q.url, fail); return failed ? null : d ?? ''; }
  if (q.t === 'google') { const m = await safeBrowsing(q.urls, await kv.get('key:gsb')); return m && [...m]; }
  const uhKey = await kv.get('key:urlhaus');
  if (q.t === 'uh') { const r = await urlhaus('url', 'url', q.url, uhKey); return r && { hit: r.query_status === 'ok' }; }
  if (q.t === 'uhsite') {
    const r = await urlhaus('host', 'host', q.host, uhKey);
    return r && { hit: r.query_status === 'ok' && (r.urls || []).some((x) => x.url_status === 'online') };
  }
  return null;
}

// Check the links in a group message. `bad` is [{ url, domain, via, reason }]; `missed` is true
// if some check couldn't be done.
export async function checkLinks(urls, ctx) {
  const { bad, clean } = await inspectLinks(urls, undefined, ctx);
  return { bad, missed: clean.some((c) => c.missed) };
}

// The full result: `bad` as above, and `clean` for the rest, saying which checks really ran:
// [{ url, dest, unresolved, google, urlhaus, days, ageOk, longEstablished, missed }]
// `trace`, used by /test, is told each step before it starts. `ctx` is the check these belong
// to, for retries (see patience.js).
export async function inspectLinks(urls, trace = async () => {}, ctx = null) {
  if (!urls.length) return { bad: [], clean: [] };
  await trace('reading the keys');
  const [gsbKey, uhKey] = await kv.getMany(['key:gsb', 'key:urlhaus']);
  const bad = [];
  const clean = [];

  const foundBad = async (it, flaggedUrl, reason, ttl = BAD_TTL) => {
    const domain = registrable(hostOf(flaggedUrl)) || hostOf(flaggedUrl);
    const v = { domain, via: flaggedUrl !== it.url ? it.via : null, reason };
    bad.push({ url: it.url, ...v });
    await rememberBad([it.url], v, ttl);
    if (flaggedUrl !== it.url) await rememberBad([flaggedUrl], { domain, via: null, reason }, ttl);
  };

  await trace('looking for known bad links');
  const items = [];
  for (const url of urls) {
    const known = await cache.get(badKey(url));
    if (known) { bad.push({ url, ...known }); continue; }
    // For a short link, also where it really goes.
    const host = hostOf(url);
    const it = { url, chain: [url], via: null, unresolved: false, missed: false };
    if (host && SHORTENERS.has(registrable(host) || host)) {
      const spec = { t: 'short', url };
      const dest = await askOnce(ctx, `short:${badKey(url)}`, () => linkAsk(spec), () => { it.missed = true; }, spec);
      if (dest) { it.chain.push(dest); it.via = host; }
      else it.unresolved = true;
      const knownDest = dest ? await cache.get(badKey(dest)) : null;
      if (knownDest) {
        const v = { domain: knownDest.domain, via: it.via, reason: knownDest.reason };
        bad.push({ url, ...v });
        await rememberBad([url], v, BAD_TTL);
        continue;
      }
    }
    items.push(it);
  }

  // Google takes them all at once.
  await trace('asking Google');
  let gsb = null;
  if (gsbKey && items.length) {
    const all = [...new Set(items.flatMap((i) => i.chain))];
    const spec = { t: 'google', urls: all };
    const hits = await askOnce(ctx, `google:${badKey(all.join(' '))}`, () => linkAsk(spec), () => { for (const it of items) it.missed = true; }, spec);
    gsb = hits && new Map(hits);
  }

  // The rest go from quickest to least reliable, so a stalled service holds up as little as
  // possible: the local list, the domain's age, and then URLhaus live.
  next: for (const it of items) {
    for (const u of it.chain) {
      if (gsb?.has(u)) {
        await foundBad(it, u, `flagged by Google Safe Browsing (${String(gsb.get(u)).toLowerCase().replace(/_/g, ' ')})`);
        continue next;
      }
    }
    for (const u of it.chain) {
      if (await onLocalList(u)) { await foundBad(it, u, 'a known malware link (URLhaus)'); continue next; }
    }

    let days = null;
    let ageOk = true; // false when the lookup failed, as opposed to no date being published
    if (NEW_DOMAIN_DAYS > 0) {
      for (const u of it.chain) {
        const d = registrable(hostOf(u));
        if (!d || OLD_DOMAINS.has(d) || SHORTENERS.has(d)) continue;
        await trace('looking up the domain age');
        days = await rememberedAgeDays(ctx, d, () => { ageOk = false; });
        if (days != null && days < NEW_DOMAIN_DAYS) {
          // Stop remembering it once the site is old enough.
          await foundBad(it, u, `a domain registered ${days} day${days === 1 ? '' : 's'} ago`, (NEW_DOMAIN_DAYS - days) * 86400);
          continue next;
        }
      }
    }

    let uhOk = !!uhKey;
    const uhFailed = () => { uhOk = false; it.missed = true; };
    if (uhKey) {
      for (const u of it.chain) {
        await trace('asking URLhaus about the link');
        const linkQ = { t: 'uh', url: u };
        const link = await askOnce(ctx, `uh:${badKey(u)}`, () => linkAsk(linkQ), uhFailed, linkQ);
        if (link?.hit) { await foundBad(it, u, 'a known malware link (URLhaus)'); continue next; }
        const h = hostOf(u);
        const d = registrable(h);
        if (!h || (d && (OLD_DOMAINS.has(d) || FILE_HOSTS.has(d) || SHARED_HOSTS.has(d))) || SHORTENERS.has(d || h)) continue;
        await trace('asking URLhaus about the site');
        const siteQ = { t: 'uhsite', host: h };
        const site = await askOnce(ctx, `uhsite:${badKey(h)}`, () => linkAsk(siteQ), uhFailed, siteQ);
        if (site?.hit) { await foundBad(it, u, 'a site that is serving malware (URLhaus)'); continue next; }
      }
    }

    const dest = it.chain[it.chain.length - 1];
    clean.push({
      url: it.url, dest, unresolved: it.unresolved, google: !!gsb, urlhaus: uhOk, days, ageOk,
      longEstablished: OLD_DOMAINS.has(registrable(hostOf(dest))), missed: it.missed || !ageOk,
    });
  }
  await trace('finished the checks');
  return { bad, clean };
}
