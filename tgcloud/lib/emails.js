// Email address checks, by DM and in groups. The address is never sent anywhere: StopForumSpam gets a
// hash of it, and the link checks get only the part after the @. A clean result is never
// called safe, because these lists know few addresses and a sender's address can be faked.
import { fetch } from 'sdk';
import { FREE_EMAIL, BRANDS, EMAIL_BAD_REPORTS, EMAIL_DELETE_REPORTS, EMAIL_DELETE_CONFIDENCE } from './config.js';
import { esc, defang } from './util.js';
import { askOnce, NEXT_RUN } from './patience.js';
import { inspectLinks, registrable } from './links.js';
import { md5 } from './md5.js';

// Addresses in the text or caption, including mailto: links hidden behind words.
export function extractEmails(message) {
  const out = [];
  for (const [text, entities] of [[message.text, message.entities], [message.caption, message.caption_entities]]) {
    for (const e of (text && entities) || []) {
      if (e.type === 'email') out.push(text.substr(e.offset, e.length));
      else if (e.type === 'text_link' && /^mailto:/i.test(e.url || '')) out.push(e.url.slice(7).split('?')[0]);
    }
  }
  return [...new Set(out.map((a) => a.trim().toLowerCase()))].filter((a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a));
}

// { listed, times, confidence, last }, or null when the lookup didn't work or the answer wasn't understood.
export async function stopForumSpam(address) {
  try {
    const res = await fetch(`https://api.stopforumspam.org/api?emailhash=${md5(address)}&json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const hit = Object.values(body || {}).flat().find((v) => v && typeof v === 'object' && 'appears' in v);
    if (!hit) throw new Error('unexpected answer');
    return { listed: Number(hit.appears) > 0, times: Number(hit.frequency) || 1, confidence: Number(hit.confidence) || 0, last: /^\d{4}-\d\d-\d\d/.exec(String(hit.lastseen || ''))?.[0] };
  } catch (e) {
    console.warn('stopforumspam failed', e.message);
    return null;
  }
}

// "paypa1" -> "paypal": undo the usual character swaps.
const plain = (s) => s.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/0/g, 'o').replace(/[1|]/g, 'l').replace(/3/g, 'e').replace(/5/g, 's');

// The well-known name a domain seems to borrow, or null.
export function imitates(domain) {
  const d = registrable(domain);
  if (!d || FREE_EMAIL.has(d)) return null;
  const name = d.split('.')[0];
  if (BRANDS.includes(name)) return null; // amazon.de and the like
  const words = [name, ...name.split('-')];
  return BRANDS.find((b) => words.some((w) => w === b || plain(w) === b)) || null;
}

function age(days) {
  return days < 60 ? `${days} days` : days < 730 ? `${Math.floor(days / 30)} months` : `${Math.floor(days / 365)} years`;
}

// One verdict per address: `text` for a DM, whether to suggest a `deeper` check, and `warn`,
// the reason worth telling a whole group (null when there isn't a strong one). `remove` is true
// when it has enough reports, and enough confidence, for the message to be deleted.
export async function emailVerdict(address, ctx = null) {
  const domain = address.split('@').pop();
  const free = FREE_EMAIL.has(domain) || FREE_EMAIL.has(registrable(domain));
  let incomplete = false; // some check couldn't be done, so it's worth another try
  const sfs = await askOnce(ctx, `sfs:${md5(address)}`, () => stopForumSpam(address), () => { incomplete = true; }, { t: 'sfs', address });
  // Reports alone settle it, so don't wait on the slower domain checks: one that hangs or fails
  // would otherwise swallow the answer.
  let site = null;
  if (!free && !(sfs?.listed && sfs.times >= EMAIL_BAD_REPORTS)) {
    try { site = await inspectLinks([`http://${domain}/`], undefined, ctx); }
    catch (e) { if (e === NEXT_RUN) throw e; console.warn('domain check failed', e.message); incomplete = true; }
    if (site?.clean.some((c) => c.missed)) incomplete = true;
  }
  const shown = `<code>${esc(address.slice(0, 100))}</code>`;
  const dom = `<code>${esc(defang(domain.slice(0, 100)))}</code>`;
  const reported = sfs?.listed ? `reported ${sfs.times === 1 ? 'once' : `${sfs.times} times`} to StopForumSpam, a public spam database${sfs.last ? ` (last on ${sfs.last})` : ''}` : '';

  // Sent as a number or as text, e.g. 99.7 or "80.00".
  const sure = sfs?.listed && sfs.confidence ? `, which is ${Math.floor(sfs.confidence)}% confident it's spam` : '';

  const bad = [];
  if (sfs?.listed && sfs.times >= EMAIL_BAD_REPORTS) bad.push(`it's been ${reported}${sure}`);
  if (site?.bad.length) bad.push(`${dom} is ${esc(site.bad[0].reason)}`);
  if (bad.length) return { text: `🚫 <b>Looks bad:</b> ${shown}\nWhy: ${bad.join('; ')}. I wouldn't reply or send anything.`, deeper: false, warn: bad.join('; '), remove: !!sfs?.listed && sfs.times >= EMAIL_DELETE_REPORTS && sfs.confidence >= EMAIL_DELETE_CONFIDENCE };

  const careful = [];
  if (reported) careful.push(`it's been ${reported}`);
  const brand = imitates(domain);
  const borrowed = brand && `${dom} uses the name "${esc(brand)}", but I can't confirm it's really theirs`;
  if (borrowed) careful.push(borrowed);
  if (/(^|\.)xn--/.test(domain) || /[^\x00-\x7f]/.test(domain)) careful.push(`${dom} uses special characters that can imitate another name`);
  if (careful.length) return { text: `⚠️ <b>Be careful:</b> ${shown}\nWhy: ${careful.join('; ')}.`, deeper: free, warn: borrowed || null, missed: incomplete };

  const c = site?.clean[0];
  const ok = [], missed = [];
  (sfs ? ok : missed).push('StopForumSpam');
  if (!free) {
    (c?.google ? ok : missed).push('Google Safe Browsing');
    (c?.urlhaus ? ok : missed).push('URLhaus');
    if (!c?.ageOk) missed.push("the domain's age");
  }
  const why = [];
  if (ok.length) why.push(`Not listed by ${ok.join(', ')}.`);
  if (missed.length) why.push(`I couldn't check ${missed.join(', ')} just now.`);
  if (c?.days != null) why.push(`The domain is ${age(c.days)} old.`);
  if (free) why.push('Anyone can open an address at this free email provider, so its domain tells you nothing. Be suspicious if they claim to be a company.');
  return { text: `❔ <b>Nothing found:</b> ${shown}\n${why.join(' ')}`, deeper: free, warn: null, missed: incomplete };
}
