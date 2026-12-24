import { api, cache, kv } from 'sdk';
import { OWNER_ID } from './config.js';

export function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function displayName(u) {
  if (!u) return 'someone';
  const n = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
  return n || (u.username ? '@' + u.username : String(u.id));
}

// A clickable mention that works even when the person has no @username.
export function mention(u) {
  return `<a href="tg://user?id=${u.id}">${esc(displayName(u))}</a>`;
}

// evil.example -> evil[.]example, so a removed link isn't clickable in the notice.
export function defang(s) {
  return String(s || '').replace(/\./g, '[.]');
}

// "/cmd@BotName arg1 arg2" -> { cmd, args, rest }
export function parseCommand(text) {
  const m = /^\/([A-Za-z0-9_]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec((text || '').trim());
  if (!m) return null;
  const rest = (m[2] || '').trim();
  return { cmd: m[1].toLowerCase(), rest, args: rest ? rest.split(/\s+/) : [] };
}

// The owner is OWNER_ID from config.js if set, otherwise whoever sent /claim first.
export async function ownerId() {
  if (OWNER_ID) return Number(OWNER_ID);
  const o = await kv.get('owner');
  return o == null ? null : Number(o);
}

export async function isOwner(userId) {
  const o = await ownerId();
  return o != null && o === Number(userId);
}

// The bot's own id and username (they never change, so a day of caching is fine).
export async function me() {
  const hit = await cache.get('me');
  if (hit) return hit;
  const u = await api.getMe();
  const slim = { id: u.id, username: u.username, first_name: u.first_name, readsAll: !!u.can_read_all_group_messages };
  await cache.set('me', slim, { ttl: 86400 });
  return slim;
}

export function isInChat(m) {
  return ['member', 'administrator', 'creator'].includes(m.status) || (m.status === 'restricted' && m.is_member);
}

// Asked live every time: is this person an admin of that chat? Uses the admin list, which
// works even when the bot isn't an admin (looking up other members may not).
export async function isAdminOf(chatId, userId) {
  try {
    const admins = await api.getChatAdministrators({ chat_id: chatId });
    return admins.some((a) => a.user.id === Number(userId));
  } catch {
    try {
      const m = await api.getChatMember({ chat_id: chatId, user_id: userId });
      return m.status === 'administrator' || m.status === 'creator';
    } catch {
      return false;
    }
  }
}

// Is the bot itself an admin there? (A bot can always look itself up.)
export async function botIsAdmin(chatId) {
  try {
    const m = await api.getChatMember({ chat_id: chatId, user_id: (await me()).id });
    return m.status === 'administrator' || m.status === 'creator';
  } catch {
    return false;
  }
}

export async function send(chatId, text, extra = {}) {
  return api.sendMessage({
    chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra,
  });
}

export async function reply(message, text, extra = {}) {
  return send(message.chat.id, text, {
    reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true }, ...extra,
  });
}

export const sorry = (message, e) => reply(message,
  "⚠️ Something went wrong on my side, so I couldn't check that. Treat it as unchecked, and try again in a bit.\n" +
  `<code>${esc(`${e.name}: ${e.description || e.message}`.slice(0, 200))}</code>`);
