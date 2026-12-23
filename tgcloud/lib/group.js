// What happens in groups: join checks, @admin, and link checks. All live; nothing stored.
import { api, cache } from 'sdk';
import { esc, mention, defang, reply, send, isAdminOf } from './util.js';
import { checkUser, kick, announceRemoval, announceCantRemove } from './lists.js';
import { extractUrls, checkLinks } from './links.js';

// Someone joined. `by` is whoever added them (themselves, for a normal join).
export async function handleJoin(chat, user, by) {
  if (!user || user.is_bot) return;
  // An admin adding someone by hand is trusted.
  if (by && by.id !== user.id && (await isAdminOf(chat.id, by.id))) return;
  const src = await checkUser(user.id);
  if (!src) return;
  if (await kick(chat.id, user.id)) await announceRemoval(chat.id, user, src);
  else await announceCantRemove(chat.id, user, src);
}

// Someone asked to join through an approval link.
export async function handleJoinRequest(req) {
  const src = await checkUser(req.from.id);
  if (!src) return; // left for the admins to approve as usual
  try {
    await api.declineChatJoinRequest({ chat_id: req.chat.id, user_id: req.from.id });
  } catch (e) {
    console.warn('decline failed', e.description || e.message);
    return;
  }
  await send(req.chat.id,
    `🛡️ Declined a join request from ${mention(req.from)}: they're on the <b>${esc(src.name)}</b> spam list.` +
    (src.appeal ? `\nListed by mistake? Appeal at ${esc(src.appeal)}` : ''), { disable_notification: true });
}

const ADMIN_TAG = /(^|[^\w@])@admins?\b/i;

export async function callAdmins(message) {
  // One call per chat per minute, so it can't be used to spam the admins.
  if (!(await cache.add(`adm:${message.chat.id}`, 1, { ttl: 60 }))) return;
  let admins = [];
  try {
    admins = (await api.getChatAdministrators({ chat_id: message.chat.id }))
      .map((a) => a.user).filter((u) => !u.is_bot && u.id !== message.from?.id);
  } catch {}
  if (!admins.length) {
    await reply(message, "I couldn't find any admins to notify. Make sure I'm an admin here.");
    return;
  }
  await reply(message, `🔔 ${message.from ? mention(message.from) : 'Someone'} is asking for an admin: ${admins.map(mention).join(', ')}`);
}

async function linkCheck(message) {
  if (message.sender_chat && message.sender_chat.id === message.chat.id) return; // anonymous admin
  if (message.is_automatic_forward) return;                                       // linked channel post
  const urls = extractUrls(message);
  if (!urls.length) return;
  if (message.from && (await isAdminOf(message.chat.id, message.from.id))) return;

  const bad = await checkLinks(urls);
  if (!bad.length) return;
  const who = message.from ? mention(message.from) : esc(message.sender_chat?.title || 'someone');
  try {
    await api.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id });
  } catch (e) {
    console.warn('delete failed', e.description || e.message);
    await send(message.chat.id, `⚠️ ${who} posted a link to <code>${esc(defang(bad[0].domain))}</code>, which is ${esc(bad[0].reason)}. Don't open it! ` +
      'Admins: I need "Delete messages" to remove links like this.');
    return;
  }
  const b = bad[0];
  const where = b.via
    ? `a <code>${esc(defang(b.via))}</code> short link to <code>${esc(defang(b.domain))}</code>`
    : `<code>${esc(defang(b.domain))}</code>`;
  await send(message.chat.id, `🧹 Removed a link from ${who}: ${where} is ${esc(b.reason)}.`, { disable_notification: true });
}

export async function handleGroupMessage(message, { edited = false } = {}) {
  if (message.new_chat_members || message.left_chat_member) return; // joins come via chat_member
  const text = message.text || message.caption || '';
  if (!edited) {
    if (/^\/admins?(@\w+)?(\s|$)/i.test(text) || ADMIN_TAG.test(text)) await callAdmins(message);
  }
  await linkCheck(message);
}
