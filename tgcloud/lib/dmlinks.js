// Link and email checks by DM: anyone can send or forward the bot a link or address and get a verdict with reasons.
// Nothing about the message is kept, apart from a one-minute counter that stops flooding.
import { cache } from 'sdk';
import { NEW_DOMAIN_DAYS, DEEPER_EMAIL_CHECKS, FILE_HOSTS } from './config.js';
import { esc, defang, reply } from './util.js';
import { withRetry, slimMessage, isLast } from './patience.js';
import { emailVerdict } from './emails.js';
import { extractUrls, inspectLinks, hostOf, registrable } from './links.js';

const MAX_LINKS = 5;       // checked per message
const MAX_EMAILS = 3;
const PER_MINUTE = 10;     // messages per person

// Links in the text or caption, hidden behind words, or on buttons of a forwarded message.
export function dmUrls(message) {
  const buttons = (message.reply_markup?.inline_keyboard || []).flat().map((b) => b.url).filter(Boolean);
  return [...new Set([...extractUrls(message, 100), ...buttons])].filter((u) => /^https?:\/\//i.test(u));
}

function age(days) {
  if (days < 60) return `${days} days`;
  if (days < 730) return `${Math.floor(days / 30)} months`;
  return `${Math.floor(days / 365)} years`;
}

// Things about the address itself that are common in scams, though not proof of one.
function oddities(url) {
  const host = hostOf(url) || '';
  const out = [];
  if (/^[a-z]+:\/\/[^/?#]*@/i.test(url)) out.push('the address has an "@" in it, a trick to hide which site it really opens');
  if (/^[\d.]+$/.test(host) || host.startsWith('[')) out.push('it uses a bare number instead of a website name');
  if (/(^|\.)xn--/.test(host) || /[^\x00-\x7f]/.test(host)) out.push('the name uses special characters that can imitate another site');
  return out;
}

function badLine(b) {
  const where = b.via
    ? `<code>${esc(defang(b.via))}</code> short link to <code>${esc(defang(b.domain))}</code>`
    : `<code>${esc(defang(b.domain))}</code>`;
  return `🚫 <b>Looks bad:</b> ${where}\nWhy: it's ${esc(b.reason)}. I wouldn't open it.`;
}

// Does this link lead to a file? Either a file-sharing site, or an address ending like a file
// that can run or hide something.
const RISKY_FILE = /\.(exe|msi|scr|bat|cmd|com|ps1|vbs|js|jar|apk|dmg|pkg|iso|img|lnk|zip|rar|7z|docm|xlsm)$/i;
function fileNote(url) {
  const host = hostOf(url) || '';
  if (FILE_HOSTS.has(host.replace(/^www\./, '')) || FILE_HOSTS.has(registrable(host))) return 'It leads to a file-sharing site';
  const path = /^[a-z]+:\/\/[^/?#]+([^?#]*)/i.exec(url)?.[1] || '';
  return RISKY_FILE.test(path) ? 'It leads straight to a file' : null;
}

function cleanLine(c) {
  const file = fileNote(c.dest);
  const note = file ? `\n📁 ${file}, and I can't check what's inside. Only download it if you know who sent it and were expecting it, and scan it before you open it.` : '';
  return verdictLine(c, !!file) + note;
}

function verdictLine(c, isFile) {
  const from = hostOf(c.url), host = (hostOf(c.dest) || c.dest).slice(0, 100);
  const name = (from && from !== host ? `<code>${esc(defang(from))}</code>, which goes to ` : '') + `<code>${esc(defang(host))}</code>`;
  const passed = [c.google && 'Google Safe Browsing', c.urlhaus && 'URLhaus'].filter(Boolean);
  const why = [];
  if (passed.length) why.push(`not flagged by ${passed.join(' or ')}`);
  if (c.longEstablished) why.push('a well-known site');
  else if (c.days != null) why.push(`the domain is ${age(c.days)} old`);
  else if (NEW_DOMAIN_DAYS > 0 && c.ageOk) why.push("its registry doesn't publish how old the domain is");
  const because = why.join('; ');

  const odd = [...new Set([...oddities(c.url), ...oddities(c.dest)])];
  if (odd.length) return `⚠️ <b>Be careful:</b> ${name}\nWhy: ${esc(odd.join('; '))}. Otherwise: ${esc(because)}.`;
  if (c.unresolved) return `❔ <b>Can't tell:</b> ${name}\nWhy: it's a short link and I couldn't see where it goes.`;
  if (passed.length < 2 || !c.ageOk) {
    const missed = [!c.google && 'Google Safe Browsing', !c.urlhaus && 'URLhaus'].filter(Boolean).map((s) => `check it with ${s}`);
    if (!c.ageOk) missed.push(`look up how old the domain is`);
    return `❔ <b>Can't tell for sure:</b> ${name}\nWhy: I couldn't ${missed.join(' or ')} just now. What I did find: ${esc(because)}.`;
  }
  const tg = ['t.me', 'telegram.me', 'telegram.dog'].includes(registrable(host))
    ? " It opens in Telegram, and I can't judge the chat or person behind it." : '';
  return `${isFile ? '❔ <b>Link looks OK, file not checked:</b>' : '✅ <b>Looks safe:</b>'} ${name}\nWhy: ${esc(because)}.${tg}`;
}

export async function checkDm(message, urls, emails) {
  if ((await cache.incr(`dmlinks:${message.from.id}`, 1, { ttl: 60 })) > PER_MINUTE) {
    await reply(message, "That's a lot at once. Give me a minute, then send it again.");
    return;
  }
  await withRetry('dm', { message: slimMessage(message), urls: urls.slice(0, 100), emails: emails.slice(0, 100) }, answerDm);
}

// Do the checks and reply, or return false to try again if something couldn't be checked.
// `claim` is false if another try has already answered.
export async function answerDm({ message, urls, emails }, claim, ctx) {
  if (ctx?.attempt === 1 && (await cache.add(`note:${ctx.id}`, 1, { ttl: 300 }))) await reply(message, "⏳ One of the checks is slow to answer. I'm trying again and will reply within a minute.");
  const { bad, clean } = await inspectLinks(urls.slice(0, MAX_LINKS), undefined, ctx);
  const mails = [];
  for (const a of emails.slice(0, MAX_EMAILS)) mails.push(await emailVerdict(a, ctx));
  if (!isLast(ctx) && (clean.some((c) => c.missed) || mails.some((m) => m.missed))) return false;
  const parts = [...bad.map(badLine), ...clean.map(cleanLine), ...mails.map((m) => m.text)];
  if (urls.length > MAX_LINKS) parts.push(`I checked the first ${MAX_LINKS} of ${urls.length} links. Send the others separately.`);
  if (emails.length > MAX_EMAILS) parts.push(`I checked the first ${MAX_EMAILS} of ${emails.length} email addresses. Send the others separately.`);
  const extra = {};
  if (mails.some((m) => m.deeper)) {
    parts.push("🔎 <b>Want to dig deeper?</b> Paste the address into one of the sites below, or search the web for it in quotes. " +
      "I only sent StopForumSpam a scrambled version, but those sites will see the real address.");
    extra.reply_markup = { inline_keyboard: [DEEPER_EMAIL_CHECKS.map((d) => ({ text: d.name, url: d.url }))] };
  }
  if (mails.length) parts.push("<i>Few scam addresses are on any list, and a sender's address can be faked. Check through the company's own website before you pay or share anything.</i>");
  if (clean.length) parts.push('<i>No check catches everything, and brand-new scams may not be listed yet. Be wary of any page asking for a password, login code or payment.</i>');
  if (await claim()) await reply(message, parts.join('\n\n'), extra);
}
