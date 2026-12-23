// One-time scam sweep, run when setup finishes. It asks Telegram about every ID on the
// downloaded lists in this chat, so it finds listed people already in the group.
// Progress travels in the task's input; nothing is stored. Report-only: the admin gets a
// Remove button for each match.
import { api, tasks } from 'sdk';
import { LISTS } from './config.js';
import { downloadList } from './lists.js';
import { esc, displayName, send, isInChat, me } from './util.js';

const PER_RUN = 100;

export async function sweepStep(st, taskName) {
  const lists = LISTS.filter((l) => l.kind === 'list');
  const byId = new Map(); // id -> list name
  for (const src of lists) {
    const ids = await downloadList(src);
    if (ids) for (const id of ids) if (!byId.has(id)) byId.set(id, src.name);
  }
  if (!byId.size) {
    await send(st.reportTo, `⚠️ I couldn't download the spam lists, so the scam sweep of <b>${esc(st.title)}</b> didn't run. ` +
      'New members are still checked as they join.');
    return;
  }
  const all = [...byId.keys()].sort((a, b) => a - b);
  st.total = all.length;
  const batch = all.filter((id) => id > st.cursor).slice(0, PER_RUN);

  let retryAfter = 0;
  for (const id of batch) {
    try {
      const m = await api.getChatMember({ chat_id: st.chatId, user_id: id });
      if (isInChat(m)) {
        const u = m.user || { id };
        st.matches.push({ id, name: displayName(u).slice(0, 40), username: u.username || '', status: m.status, list: byId.get(id) });
      }
    } catch (e) {
      if (e.code === 429) { retryAfter = Number(e.parameters?.retry_after) || 5; break; }
      const d = String(e.description || e.message || '');
      // "not found" / invalid user means the account isn't in the chat (or no longer exists).
      if (!/not found|PARTICIPANT_ID_INVALID|USER_ID_INVALID|invalid user/i.test(d)) {
        st.failed++;
        if (st.errors.length < 3 && !st.errors.includes(d.slice(0, 120))) st.errors.push(d.slice(0, 120));
      }
    }
    st.cursor = id;
    st.checked++;
  }

  if (retryAfter || batch.length === PER_RUN) {
    await tasks.enqueue(taskName, st, { delay: retryAfter || 1 });
    return;
  }
  await report(st);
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
    }
  }
}
