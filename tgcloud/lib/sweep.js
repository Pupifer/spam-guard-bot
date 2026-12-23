// One-time scam sweep. It asks Telegram about every ID on the downloaded lists in this chat,
// so it finds listed people already in the group. Report-only: the admin gets a Remove button
// for each match, and always gets a final DM, including when nobody is listed.
//
// The platform runs a task at most once and never retries it, so one failed or cut-off run
// would silently end the sweep. Two things prevent that:
//   - an error is caught and the same batch is queued again;
//   - each run first queues a delayed "rescue" copy of itself. If the run finished, the rescue
//     sees that and does nothing; if it was cut off, the rescue redoes it with a smaller batch.
// Progress travels in the task's input. The cache only holds a step number under a random ID.
import { api, cache, tasks } from 'sdk';
import { LISTS } from './config.js';
import { loadList } from './lists.js';
import { esc, displayName, send, isInChat, me } from './util.js';

const PER_RUN = 40;        // lookups per task run
const AT_ONCE = 8;         // lookups in flight together
const RUN_MS = 8000;       // stop starting new lookups after this long
const RESCUE_AFTER = 90;   // seconds
const MAX_TRIES = 4;       // failures in a row before giving up (and saying so)

export async function queueSweep(chat, reportTo, progressMsg) {
  await tasks.enqueue('sweep', {
    chatId: chat.id, title: chat.title || String(chat.id), reportTo, progressMsg,
    run: Math.random().toString(36).slice(2, 12), step: 0, tries: 0, size: PER_RUN,
    started: Math.floor(Date.now() / 1000), cursor: 0, checked: 0, failed: 0, errors: [], matches: [],
  });
}

const stepKey = (st) => `sweeprun:${st.run}`;

export async function sweepStep(st, taskName) {
  if (st.rescue) {
    const reached = await cache.get(stepKey(st));
    if (reached == null || reached > st.step) return; // that run finished fine
    st.rescue = false;
    st.tries++;
    st.size = Math.max(5, Math.floor(st.size / 2));
    console.warn('sweep run was cut off; redoing it with', st.size, 'lookups');
  }
  if (st.tries >= MAX_TRIES) return giveUp(st);

  await cache.set(stepKey(st), st.step, { ttl: 3600 });
  try { await tasks.enqueue(taskName, { ...st, rescue: true }, { delay: RESCUE_AFTER }); }
  catch (e) { console.warn('rescue not queued', e.description || e.message); }

  const before = JSON.parse(JSON.stringify(st));
  let delay;
  try {
    delay = await runBatch(st);
  } catch (e) {
    console.warn('sweep batch failed', e.description || e.message);
    Object.assign(st, before, { tries: before.tries + 1 });
    delay = Number(e.parameters?.retry_after) || 5;
  }
  st.step++;
  if (delay != null) await tasks.enqueue(taskName, st, { delay });
  await cache.set(stepKey(st), st.step, { ttl: 3600 });
}

async function giveUp(st) {
  await send(st.reportTo, `⚠️ The scam sweep of <b>${esc(st.title)}</b> stopped early after ${st.checked} of ${st.total ?? '?'} listed IDs, ` +
    `so it isn't a full check. ${st.matches.length ? 'Here\'s what it found so far:' : 'Nobody listed had turned up so far.'} ` +
    `To try again, send me <code>/start sweep_${st.chatId}</code>. New members are still checked as they join.`);
  if (st.matches.length) await report(st);
}

// Check one batch. Returns the delay before the next run, or null when the sweep is done.
async function runBatch(st) {
  const byId = new Map(); // id -> list name
  for (const src of LISTS.filter((l) => l.kind === 'list')) {
    const ids = await loadList(src);
    if (ids) for (const id of ids) if (!byId.has(id)) byId.set(id, src.name);
  }
  if (!byId.size) throw new Error("couldn't download the spam lists");

  const all = [...byId.keys()].sort((a, b) => a - b);
  st.total = all.length;
  const todo = all.filter((id) => id > st.cursor);
  const batch = todo.slice(0, st.size);
  const t0 = Date.now();

  for (let i = 0; i < batch.length; i += AT_ONCE) {
    if (i && Date.now() - t0 > RUN_MS) break;
    const group = batch.slice(i, i + AT_ONCE);
    const results = await Promise.all(group.map((id) => lookUp(st.chatId, id)));
    for (let k = 0; k < group.length; k++) {
      const id = group[k], r = results[k];
      if (r.retryAfter) return r.retryAfter; // carry on from this ID after the wait
      if (r.member) {
        const u = r.member.user || { id };
        st.matches.push({ id, name: displayName(u).slice(0, 40), username: u.username || '', status: r.member.status, list: byId.get(id) });
      } else if (r.error) {
        st.failed++;
        if (st.errors.length < 3 && !st.errors.includes(r.error)) st.errors.push(r.error);
      }
      st.cursor = id;
      st.checked++;
      st.tries = 0;
    }
  }

  if (all[all.length - 1] > st.cursor) {
    if (st.progressMsg && st.step % 5 === 4) await showProgress(st);
    return 1;
  }
  await report(st);
  return null;
}

async function lookUp(chatId, id) {
  try {
    const m = await api.getChatMember({ chat_id: chatId, user_id: id });
    return isInChat(m) ? { member: m } : {};
  } catch (e) {
    if (e.code === 429) return { retryAfter: Number(e.parameters?.retry_after) || 5 };
    const d = String(e.description || e.message || '');
    // "not found" / invalid user means the account isn't in the chat (or no longer exists).
    return /not found|PARTICIPANT_ID_INVALID|USER_ID_INVALID|invalid user/i.test(d) ? {} : { error: d.slice(0, 120) || 'unknown error' };
  }
}

async function showProgress(st) {
  try {
    await api.editMessageText({
      chat_id: st.reportTo, message_id: st.progressMsg, parse_mode: 'HTML',
      text: `🔎 Scam sweep of <b>${esc(st.title)}</b>: ${st.checked} of ${st.total} listed IDs checked. I'll message you when it's done.`,
    });
  } catch {} // only a progress note
}

async function report(st) {
  const mins = Math.max(1, Math.round((Date.now() / 1000 - st.started) / 60));
  const removable = st.matches.filter((m) => m.status !== 'creator' && m.status !== 'administrator');
  const head = [`🛡️ <b>Scam sweep: ${esc(st.title)}</b>`, ''];
  head.push(st.matches.length
    ? `🚩 <b>${st.matches.length} member${st.matches.length === 1 ? ' is' : 's are'} on a spam list:</b>`
    : '✅ No current members are on the spam lists.');

  const blocks = st.matches.map((m) =>
    `<b>${esc(m.name)}</b>${m.username ? ' @' + esc(m.username) : ''}\nID <code>${m.id}</code> · ${esc(m.status)} · ${esc(m.list)}` +
    (m.status === 'administrator' || m.status === 'creator' ? ' · admin, not removable' : ''));

  const tail = [`Checked ${st.checked} listed IDs (${mins} min). Only full lists can be swept; ` +
    `${LISTS.filter((l) => l.kind === 'lookup').map((l) => l.name).join(', ') || 'lookup lists'} is checked as people join.`];
  if (st.failed) tail.push(`⚠️ ${st.failed} lookup${st.failed === 1 ? '' : 's'} failed (${st.errors.map(esc).join('; ')}).`);
  let canBan = false;
  try {
    const mine = await api.getChatMember({ chat_id: st.chatId, user_id: (await me()).id });
    canBan = mine.status === 'creator' || (mine.status === 'administrator' && !!mine.can_restrict_members);
  } catch {}
  if (removable.length) {
    tail.push(canBan
      ? 'Nobody has been removed. Tap a button to remove someone; the chat will be told.'
      : 'Nobody has been removed. The buttons will work once I\'m an admin there with "Ban users"; until then an admin can remove them by hand.');
  }
  if (removable.length > 20) tail.push(`Buttons are shown for the first 20; remove the other ${removable.length - 20} from the member list.`);

  const LIMIT = 3900;
  const msgs = [];
  let cur = head.join('\n');
  for (const part of [...blocks, tail.join('\n')]) {
    if ((cur + '\n\n' + part).length > LIMIT) { msgs.push(cur); cur = part.slice(0, LIMIT); }
    else cur += '\n\n' + part;
  }
  msgs.push(cur);

  const keyboard = removable.slice(0, 20).map((m) => [{
    text: `🚫 Remove ${m.name.slice(0, 28)}`,
    callback_data: `rm:${st.chatId}:${m.id}`,
  }]);
  for (let i = 0; i < msgs.length; i++) {
    const last = i === msgs.length - 1;
    try {
      await send(st.reportTo, msgs.length > 1 ? `${msgs[i]}\n\n<i>(${i + 1}/${msgs.length})</i>` : msgs[i],
        last && keyboard.length ? { reply_markup: { inline_keyboard: keyboard } } : {});
    } catch (e) {
      console.warn('report DM failed', e.description || e.message);
      if (!i) throw e; // nothing sent yet, so the whole report can safely be tried again
    }
  }
}
