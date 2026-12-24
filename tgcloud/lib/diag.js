// /test <domain> (owner only): run each outside check on its own and show how it went. The
// message is updated before every step, so if the platform cuts the run off, the step it
// stopped on stays on screen.
import { api, kv } from 'sdk';
import { guarded } from './patience.js';
import { esc, defang, reply } from './util.js';
import { safeBrowsing, urlhaus, domainAgeDays, hostOf, registrable, inspectLinks } from './links.js';
import { checkDm } from './dmlinks.js';

export async function testChecks(message, input) {
  const host = hostOf(input || '');
  const domain = registrable(host);
  if (!domain) { await reply(message, 'Usage: /test example.com'); return; }
  const url = `http://${host}/`;
  const [gsbKey, uhKey] = await kv.getMany(['key:gsb', 'key:urlhaus']);
  const steps = [
    ['Google Safe Browsing', gsbKey, 'google', (note) => safeBrowsing([url], gsbKey, note)],
    ['URLhaus, link', uhKey, 'urlhaus', (note) => urlhaus('url', 'url', url, uhKey, note)],
    ['URLhaus, site', uhKey, 'urlhaus', (note) => urlhaus('host', 'host', host, uhKey, note)],
    ['Domain age (RDAP)', true, 'rdap', (note) => domainAgeDays(domain, note)],
  ];
  const head = `🔧 Testing the checks with <code>${esc(defang(host))}</code>`;
  const lines = [];
  const sent = await reply(message, head);
  const show = (extra = '') => api.editMessageText({
    chat_id: message.chat.id, message_id: sent.message_id, parse_mode: 'HTML', text: [head, '', ...lines, extra].join('\n').trim(),
  }).catch(() => {});

  for (const [name, ready, service, run] of steps) {
    if (!ready) { lines.push(`⬜️ ${name}: no key set`); continue; }
    await show(`⏳ ${name}…`);
    const t0 = Date.now();
    let why = '';
    const note = (m) => { why = m; };
    const r = await guarded(service, () => run(note), note);
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    lines.push(r != null ? `✅ ${name}: answered (${secs}s)` : `❌ ${name}: ${esc(why || 'no answer')} (${secs}s)`);
  }

  // Then the real thing: all of them together, and the reply a person would get.
  for (const [name, run] of [
    ['Full link check', () => inspectLinks([url], (step) => show(`⏳ Full link check: ${step}…`))],
    ['Reply to a DM', () => checkDm(message, [url], [])],
  ]) {
    await show(`⏳ ${name}…`);
    try { await run(); lines.push(`✅ ${name}: worked`); }
    catch (e) { lines.push(`❌ ${name}: ${esc(`${e.name}: ${e.description || e.message}`.slice(0, 300))}`); }
  }
  await show('Done. If this ever stops on a ⏳ line, that check is hanging. Send it again after 10 seconds to skip it.');
}
