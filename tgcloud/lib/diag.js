// /test <domain> (owner only): run each outside check on its own, then the full link check and
// a real reply. It sends one message at the start and one at the end: updating a message at
// every step hits Telegram's limit on edits, which looks just like a check that's stuck. The
// current step is kept in the cache, so if the run is cut off, the retry can say where.
import { cache, kv } from 'sdk';
import { esc, defang, reply } from './util.js';
import { withRetry, slimMessage } from './patience.js';
import { safeBrowsing, urlhaus, domainAgeDays, hostOf, registrable, inspectLinks } from './links.js';
import { checkDm } from './dmlinks.js';
import { listInfo } from './hauslist.js';

const headOf = (host) => `🔧 Tested the checks with <code>${esc(defang(host))}</code>`;

export async function testChecks(message, input) {
  const host = hostOf(input || '');
  if (!registrable(host)) { await reply(message, 'Usage: /test example.com'); return; }
  await reply(message, "🔧 Testing. The results will come in one message, within about 20 seconds.");
  await withRetry('test', { message: slimMessage(message), host, key: `test:${message.chat.id}:${message.message_id}` }, runTest);
}

async function runTest({ message, host, key }, claim) {
  const lines = [];
  const at = (step) => cache.set(key, { step, lines }, { ttl: 300 });
  const url = `http://${host}/`;
  const [gsbKey, uhKey] = await kv.getMany(['key:gsb', 'key:urlhaus']);

  for (const [name, ready, run] of [
    ['Google Safe Browsing', gsbKey, (note) => safeBrowsing([url], gsbKey, note)],
    ['URLhaus, link', uhKey, (note) => urlhaus('url', 'url', url, uhKey, note)],
    ['URLhaus, site', uhKey, (note) => urlhaus('host', 'host', host, uhKey, note)],
    ['Domain age (RDAP)', true, (note) => domainAgeDays(registrable(host), note)],
  ]) {
    if (!ready) { lines.push(`⬜️ ${name}: no key set`); continue; }
    await at(name);
    const t0 = Date.now();
    let why = '';
    const note = (m) => { why = m; };
    const r = await run(note);
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    lines.push(r != null ? `✅ ${name}: answered (${secs}s)` : `❌ ${name}: ${esc(why || 'no answer')} (${secs}s)`);
  }

  const list = await listInfo();
  lines.push(list
    ? `✅ Local URLhaus list: ${list.count} links, ${Math.round((Date.now() - list.at) / 60000)} min old`
    : '⬜️ Local URLhaus list: not downloaded yet');

  for (const [name, run] of [
    ['Full link check', () => inspectLinks([url], (step) => at(`Full link check, ${step}`))],
    ['Reply to a DM', () => checkDm(message, [url], [])],
  ]) {
    await at(name);
    const t0 = Date.now();
    try { await run(); lines.push(`✅ ${name}: worked (${((Date.now() - t0) / 1000).toFixed(1)}s)`); }
    catch (e) { lines.push(`❌ ${name}: ${esc(`${e.name}: ${e.description || e.message}`.slice(0, 300))}`); }
  }
  if (await claim()) await reply(message, [headOf(host), '', ...lines].join('\n'));
}

// The run was cut off: say how far it got.
export async function reportCutOff({ message, host, key }, claim) {
  const { step = 'the start', lines = [] } = (await cache.get(key)) || {};
  if (await claim()) await reply(message, [headOf(host), '', ...lines, `🛑 Cut off at: ${esc(step)}`].join('\n'));
}
