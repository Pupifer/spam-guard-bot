// Link checks. Clean links are checked live every time. Links found to be bad are remembered
// in a shared cache (by a hash of the URL only, never tied to a chat) so repeats are removed
// without new lookups.
import { fetch, kv, cache } from 'sdk';
import { guarded } from './patience.js';
import { SHORTENERS, OLD_DOMAINS, NEW_DOMAIN_DAYS } from './config.js';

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
export async function unshorten(url) {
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
async function rememberedAgeDays(domain, note) {
  const key = `reg:${domain}`;
  try {
    const known = await cache.get(key);
    if (known) return daysSince(known);
  } catch {}
  const t = await guarded('rdap', () => registeredAt(domain, note), note);
  if (t != null) { try { await cache.set(key, t, { ttl: REMEMBER_DATE }); } catch {} }
  return daysSince(t);
}

// Check the links in a group message. Returns [{ url, domain, via, reason }] for the bad ones.
// If a service can't be reached, the link gets through (fail-open).
export async function checkLinks(urls) {
  return (await inspectLinks(urls)).bad;
}

// The full result: `bad` as above, and `clean` for the rest, saying which checks really ran:
// [{ url, dest, unresolved, google, urlhaus, days, ageOk, longEstablished }]
// `trace`, used by /test, is told each step before it starts.
export async function inspectLinks(urls, trace = async () => {}) {
  if (!urls.length) return { bad: [], clean: [] };
  await trace('reading the keys');
  const [gsbKey, uhKey] = await kv.getMany(['key:gsb', 'key:urlhaus']);

  await trace('looking for known bad links');
  // Links already known to be bad are removed straight away.
  const bad = [];
  const clean = [];
  const fresh = [];
  for (const url of urls) {
    const known = await cache.get(badKey(url));
    if (known) bad.push({ url, ...known });
    else fresh.push(url);
  }

  // Each remaining link plus, for short links, where it really goes.
  const items = [];
  for (const url of fresh) {
    const host = hostOf(url);
    const item = { url, host, chain: [url], via: null, unresolved: false };
    if (host && SHORTENERS.has(registrable(host) || host)) {
      const dest = await guarded(`short:${host}`, () => unshorten(url));
      if (dest) { item.chain.push(dest); item.via = host; }
      else item.unresolved = true;
    }
    items.push(item);
  }

  // A short link may lead somewhere already known to be bad.
  const toCheck = [];
  for (const it of items) {
    const knownDest = it.chain.length > 1 ? await cache.get(badKey(it.chain[1])) : null;
    if (!knownDest) { toCheck.push(it); continue; }
    const v = { domain: knownDest.domain, via: it.via, reason: knownDest.reason };
    bad.push({ url: it.url, ...v });
    await rememberBad([it.url], v, BAD_TTL);
  }

  await trace('asking Google');
  const gsb = gsbKey && toCheck.length ? await guarded('google', () => safeBrowsing([...new Set(toCheck.flatMap((i) => i.chain))], gsbKey)) : null;

  for (const it of toCheck) {
    let reason = null;
    let uhOk = !!uhKey;
    let days = null;
    let ageOk = true; // false when the lookup failed, as opposed to no date being published
    let flaggedUrl = it.chain[it.chain.length - 1];
    for (const u of it.chain) {
      if (gsb?.has(u)) { reason = `flagged by Google Safe Browsing (${String(gsb.get(u)).toLowerCase().replace(/_/g, ' ')})`; flaggedUrl = u; break; }
    }
    if (!reason && uhKey) {
      for (const u of it.chain) {
        await trace('asking URLhaus about the link');
        const r = await guarded('urlhaus', () => urlhaus('url', 'url', u, uhKey));
        if (!r) uhOk = false;
        if (r && r.query_status === 'ok') { reason = 'a known malware link (URLhaus)'; flaggedUrl = u; break; }
        const h = hostOf(u);
        const d = registrable(h);
        if (h && !(d && OLD_DOMAINS.has(d)) && !SHORTENERS.has(d || h)) {
          await trace('asking URLhaus about the site');
          const hr = await guarded('urlhaus', () => urlhaus('host', 'host', h, uhKey));
          if (!hr) uhOk = false;
          if (hr && hr.query_status === 'ok' && (hr.urls || []).some((x) => x.url_status === 'online')) {
            reason = 'a site that is serving malware (URLhaus)'; flaggedUrl = u; break;
          }
        }
      }
    }
    if (!reason && NEW_DOMAIN_DAYS > 0) {
      for (const u of it.chain) {
        const d = registrable(hostOf(u));
        if (!d || OLD_DOMAINS.has(d) || SHORTENERS.has(d)) continue;
        await trace('looking up the domain age');
        days = await rememberedAgeDays(d, () => { ageOk = false; });
        if (days != null && days < NEW_DOMAIN_DAYS) {
          reason = `a domain registered ${days} day${days === 1 ? '' : 's'} ago`; flaggedUrl = u;
          it.ttl = (NEW_DOMAIN_DAYS - days) * 86400; // stop remembering it once the site is old enough
          break;
        }
      }
    }
    if (reason) {
      const domain = registrable(hostOf(flaggedUrl)) || hostOf(flaggedUrl);
      const v = { domain, via: flaggedUrl !== it.url ? it.via : null, reason };
      bad.push({ url: it.url, ...v });
      await rememberBad([it.url], v, it.ttl || BAD_TTL);
      if (flaggedUrl !== it.url) await rememberBad([flaggedUrl], { domain, via: null, reason }, it.ttl || BAD_TTL);
    } else {
      const dest = it.chain[it.chain.length - 1];
      clean.push({
        url: it.url, dest, unresolved: it.unresolved, google: !!gsb, urlhaus: uhOk, days, ageOk,
        longEstablished: OLD_DOMAINS.has(registrable(hostOf(dest))),
      });
    }
  }
  await trace('finished the checks');
  return { bad, clean };
}
