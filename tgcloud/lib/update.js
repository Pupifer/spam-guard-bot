// /update (owner only): download every offline list again now, and say how each one went.
// Each list gets its own run, because only a run's first outside request is reliable.
import { cache, tasks } from 'sdk';
import { LISTS } from './config.js';
import { esc, reply } from './util.js';
import { slimMessage } from './patience.js';
import { updateList } from './lists.js';
import { refreshList, lastDownload } from './hauslist.js';

const WAIT = 60;               // seconds before saying a download didn't finish
const HAUS_GAP_MS = 5 * 60000; // URLhaus asks for at least 5 minutes between downloads
const HAUS = 'URLhaus';

export async function updateAll(message) {
  const id = Math.random().toString(36).slice(2, 12);
  const names = LISTS.filter((l) => l.kind === 'list').map((l) => l.name);
  const last = await lastDownload();
  const wait = last ? Math.ceil((last.at + HAUS_GAP_MS - Date.now()) / 60000) : 0;
  if (wait <= 0) names.push(HAUS);
  const live = LISTS.filter((l) => l.kind === 'lookup').map((l) => l.name).join(', ');
  await reply(message, `🔄 Downloading ${names.map(esc).join(' and ')} again. I'll tell you how each one goes, within about a minute.` +
    (wait > 0 ? `\n${HAUS} was tried less than 5 minutes ago, and they ask bots not to download more often. Try again in ${wait} min.` : '') +
    (live ? `\n<i>${esc(live)} has no offline copy; it's always asked live.</i>` : ''));
  for (const list of names) {
    const job = { list, id, message: slimMessage(message) };
    await tasks.enqueue('update', { ...job, late: true }, { delay: WAIT });
    await tasks.enqueue('update', job);
  }
}

export async function updateOne({ list, id, message, late }) {
  const claim = () => cache.add(`upd:${id}:${list}`, 1, { ttl: 600 });
  if (late) {
    if (await claim()) await reply(message, `🛑 <b>${esc(list)}:</b> the download didn't finish. The old copy, if there is one, is still in use. Try /update again in a few minutes.`);
    return;
  }
  const src = LISTS.find((l) => l.name === list);
  const r = src ? await updateList(src) : await refreshList({ force: true });
  if (!(await claim())) return;
  await reply(message, r.ok
    ? `✅ <b>${esc(list)}:</b> ${r.count.toLocaleString('en-US')} ${src ? 'accounts' : 'links'}, up to date.`
    : `❌ <b>${esc(list)}:</b> ${esc(r.why)}. The old copy, if there is one, is still in use.`);
}
