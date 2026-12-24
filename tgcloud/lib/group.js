// What happens in groups: join checks, @admin, and link checks. All live; nothing stored.
import { api } from 'sdk';
import { esc, mention, defang, reply, send, isAdminOf, botIsAdmin, me } from './util.js';
import { checkUser, kick, announceRemoval, announceCantRemove } from './lists.js';
import { extractUrls, checkLinks } from './links.js';
import { withRetry, slimMessage, isLast } from './patience.js';
import { extractEmails, emailVerdict } from './emails.js';
import { catchUpSweep } from './resweep.js';

// Someone joined. `by` is whoever added them (themselves, for a normal join).
export async function handleJoin(chat, user, by) {
  if (!user || user.is_bot) return;
  const src = await checkUser(user.id);
  if (!src) return;

  // Added by an admin: don't remove them, but tell the chat and the admin.
  if (by && by.id !== user.id && (await isAdminOf(chat.id, by.id))) {
    await send(chat.id,
      `⚠️ Heads up: ${mention(user)} is on the <b>${esc(src.name)}</b> spam list. ` +
      `${mention(by)} added them, so I've left them in. Admins can remove them if that wasn't intended.`);
    try {
      await send(by.id,
        `⚠️ You added ${mention(user)} to <b>${esc(chat.title)}</b>, and they're on the <b>${esc(src.name)}</b> spam list. ` +
        `Because an admin added them, I didn't remove them. If that's a mistake, tap below.`,
        { reply_markup: { inline_keyboard: [[{ text: `🚫 Remove ${String(user.first_name || 'them').slice(0, 28)}`, callback_data: `rm:${chat.id}:${user.id}` }]] } });
    } catch {} // they haven't started the bot; the chat message covers it
    return;
  }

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

// /chatid: the group's ID, with a shortcut to the scam sweep when it can run there.
// The button opens a DM, where only this group's admins can start it.
async function chatId(message) {
  const id = message.chat.id;
  const extra = {};
  if (await botIsAdmin(id)) {
    extra.reply_markup = { inline_keyboard: [[{ text: '🔎 Run a scam sweep (admins)', url: `https://t.me/${(await me()).username}?start=sweep_${id}` }]] };
  }
  await reply(message, `This chat's ID is <code>${id}</code>`, extra);
}

// Returns 'acted' when it said or removed something, 'missed' when a check couldn't be done.
async function linkCheck(message, urls, claim, ctx) {
  if (!urls.length) return '';
  const { bad, missed } = await checkLinks(urls, ctx);
  if (!bad.length) return missed ? 'missed' : '';
  if (!(await claim())) return 'acted';
  const who = message.from ? mention(message.from) : esc(message.sender_chat?.title || 'someone');

  // Admins (including anonymous ones, who post as the group) get a warning, never a removal.
  const anonymous = message.sender_chat?.id === message.chat.id;
  if (anonymous || (message.from && (await isAdminOf(message.chat.id, message.from.id)))) {
    await reply(message, `⚠️ Careful: ${anonymous ? 'an admin' : who} posted a link to <code>${esc(defang(bad[0].domain))}</code>, which is ${esc(bad[0].reason)}. ` +
      `I left it up because an admin posted it. If that wasn't on purpose, please delete it and check that the account hasn't been hacked.`);
    return 'acted';
  }
  try {
    await api.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id });
  } catch (e) {
    console.warn('delete failed', e.description || e.message);
    await reply(message, `⚠️ Careful: ${who} posted a link to <code>${esc(defang(bad[0].domain))}</code>, which is ${esc(bad[0].reason)}. ` +
      `Don't open it. An admin should delete this message.\n<i>Give me "Delete messages" and I'll remove links like this myself.</i>`);
    return 'acted';
  }
  const b = bad[0];
  const where = b.via
    ? `a <code>${esc(defang(b.via))}</code> short link to <code>${esc(defang(b.domain))}</code>`
    : `<code>${esc(defang(b.domain))}</code>`;
  await send(message.chat.id, `🧹 Removed a link from ${who}: ${where} is ${esc(b.reason)}.`, { disable_notification: true });
  return 'acted';
}

// Email addresses in a group: a warning when one looks bad, and silence otherwise. Only a
// heavily reported address (EMAIL_DELETE_REPORTS) gets the message removed, and never an admin's.
async function emailCheck(message, emails, claim, ctx) {
  const found = [];
  let missed = false;
  for (const address of emails) {
    const v = await emailVerdict(address, ctx);
    if (v.missed) missed = true;
    if (v.warn) found.push(v);
  }
  const hit = found.find((v) => v.remove) || found[0];
  if (!hit) return missed ? 'missed' : '';
  if (!(await claim())) return 'acted';

  const byAdmin = message.sender_chat?.id === message.chat.id || (message.from && (await isAdminOf(message.chat.id, message.from.id)));
  let left = 'I left the message up.';
  if (hit.remove && byAdmin) left = 'I left the message up because an admin posted it.';
  else if (hit.remove) {
    try {
      await api.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id });
      const who = message.from ? mention(message.from) : esc(message.sender_chat?.title || 'someone');
      await send(message.chat.id, `🧹 Removed a message from ${who}: ${hit.warn.replace(/^it's/, 'the email address in it has')}.`, { disable_notification: true });
      return 'acted';
    } catch (e) {
      console.warn('delete failed', e.description || e.message);
      left = 'An admin should delete this message.';
    }
  }
  await reply(message, `⚠️ Careful with the email address in this message: ${hit.warn}. ` +
    `${left} Check before you reply to it, pay or share anything.`);
  return 'acted';
}

// The links and email addresses in one group message.
// Returns false to try again when nothing bad was found but something couldn't be checked.
export async function checkContent({ message, urls, emails }, claim, ctx) {
  const links = await linkCheck(message, urls, claim, ctx);
  if (links === 'acted') return true;
  const mails = await emailCheck(message, emails, claim, ctx);
  return mails === 'acted' || isLast(ctx) || (links !== 'missed' && mails !== 'missed');
}

export async function handleGroupMessage(message, { edited = false } = {}) {
  if (message.left_chat_member) return;
  if (message.new_chat_members) {
    // Admin bots get joins as chat_member updates; only a bot that isn't an admin needs
    // these "X joined" notices. Asking Telegram each time keeps this stateless.
    if (!(await botIsAdmin(message.chat.id))) {
      for (const u of message.new_chat_members) await handleJoin(message.chat, u, message.from);
    }
    return;
  }
  const text = message.text || message.caption || '';
  if (!edited) {
    await catchUpSweep(message.chat);
    const m = /^\/chatid(?:@(\w+))?(?:\s|$)/i.exec(text);
    if (m && (!m[1] || m[1].toLowerCase() === (await me()).username.toLowerCase())) return chatId(message);
    if (/^\/admins?(@\w+)?(\s|$)/i.test(text) || ADMIN_TAG.test(text)) await callAdmins(message);
  }
  if (message.is_automatic_forward) return; // linked channel post
  const urls = extractUrls(message), emails = extractEmails(message).slice(0, 3);
  if (urls.length || emails.length) await withRetry('group', { message: slimMessage(message), urls, emails }, checkContent);
}
