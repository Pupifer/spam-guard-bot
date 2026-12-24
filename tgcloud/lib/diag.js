// /test <domain> (owner only): run each outside check on its own, then the full link check and
// a real reply. Like a real check, each request gets its own run, and stalls are retried and
// counted. One message at the start and one at the end, because updating a message at every
// step hits Telegram's limit on edits.
import { cache, kv } from 'sdk';
import { esc, defang, reply } from './util.js';
import { withRetry, slimMessage, askOnce, NEXT_RUN } from './patience.js';
import { safeBrowsing, urlhaus, domainAgeDays, hostOf, registrable, inspectLinks } from './links.js';
import { checkDm } from './dmlinks.js';
import { listInfo, lastDownload } from './hauslist.js';

export async function testChecks(message, input) {
  const host = hostOf(input || '');
  if (!registrable(host)) { await reply(message, 'Usage: /test example.com'); return; }
  await reply(message, '🔧 Testing. The results will come in one message, within about a minute.');
  await withRetry('test', { message: slimMessage(message), host }, runTest);
}

export async function runTest({ message, host }, claim, ctx) {
  const lines = [];
  const url = `http://${host}/`;
  const [gsbKey, uhKey] = await kv.getMany(['key:gsb', 'key:urlhaus']);

  for (const [name, ready, run] of [
    ['Google Safe Browsing', gsbKey, (note) => safeBrowsing([url], gsbKey, note)],
    ['URLhaus, link', uhKey, (note) => urlhaus('url', 'url', url, uhKey, note)],
    ['URLhaus, site', uhKey, (note) => urlhaus('host', 'host', host, uhKey, note)],
    ['Domain age (RDAP)', true, (note) => domainAgeDays(registrable(host), note)],
  ]) {
    if (!ready) { lines.push(`⬜️ ${name}: no key set`); continue; }
    const tries = `tries:${ctx.id}:${name.replace(/[^a-z]/gi, '')}`;
    const line = await askOnce(ctx, `test:${name.replace(/[^a-z]/gi, '')}`, async () => {
      const stalls = (await cache.incr(tries, 1, { ttl: 300 })) - 1;
      const t0 = Date.now();
      let why = '';
      const r = await run((m) => { why = m; });
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      return (r != null ? `✅ ${name}: answered (${secs}s)` : `❌ ${name}: ${esc(why || 'no answer')} (${secs}s)`) +
        (stalls ? `, after stalling ${stalls === 1 ? 'once' : `${stalls} times`}` : '');
    });
    lines.push(line || `🛑 ${name}: ${(await cache.get(tries)) ? 'stalled every time' : 'not reached'}`);
  }

  const list = await listInfo(), last = await lastDownload();
  const trouble = last && last.what !== 'ok' ? ` Last try, ${Math.round((Date.now() - last.at) / 60000)} min ago: ${esc(last.what)}` : '';
  lines.push(list
    ? `✅ Local URLhaus list: ${list.count} links, ${Math.round((Date.now() - list.at) / 60000)} min old.${trouble}`
    : `⬜️ Local URLhaus list: not downloaded yet.${trouble || ' No tries yet.'}`);

  try {
    const { clean } = await inspectLinks([url], undefined, ctx);
    lines.push(clean.some((c) => c.missed) ? '🛑 Full link check: something didn\'t answer' : '✅ Full link check: worked');
  } catch (e) {
    if (e === NEXT_RUN) throw e;
    lines.push(`❌ Full link check: ${esc(`${e.name}: ${e.description || e.message}`.slice(0, 300))}`);
  }
  if (!(await claim())) return true;
  await reply(message, [`🔧 Tested the checks with <code>${esc(defang(host))}</code>`, '', ...lines, '', 'Now a real DM check, answered separately:'].join('\n'));
  await checkDm(message, [url], []);
  return true;
}
