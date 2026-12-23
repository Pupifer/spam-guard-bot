// Setup. The bot works as a regular member: it warns the chat about listed accounts and bad
// links. Admin rights are an optional upgrade that lets it remove them itself.
// When added, it says hello and DMs the admin who added it an optional checklist of the rights
// that let it act, which ticks itself off as they're granted. The one-time scam sweep runs
// when it first becomes an admin (on add, or on the promotion), which needs no record.
//
// Nothing about the chat is stored. The checklist DM's message id is kept in the cache for a
// day so it can be edited in place; if the cache forgets it, a fresh checklist is sent.
import { api, cache, tasks } from 'sdk';
import { NEEDED_RIGHTS, LEARN_MORE_URL, LISTS, NEW_DOMAIN_DAYS } from './config.js';
import { esc, send, me } from './util.js';

export function rightsOf(member) {
  const creator = member.status === 'creator';
  const admin = creator || member.status === 'administrator';
  return {
    admin,
    can_restrict_members: creator || (admin && !!member.can_restrict_members),
    can_delete_messages: creator || (admin && !!member.can_delete_messages),
  };
}

export const allSet = (r) => NEEDED_RIGHTS.every((n) => r[n.key]);

async function setupLink(chatId) {
  const bot = await me();
  return `https://t.me/${bot.username}?start=setup_${chatId}`;
}

export async function hello(chat, rights) {
  const bot = await me();
  const acts = allSet(rights);
  const sees = rights.admin || bot.readsAll; // a non-admin bot only sees messages with privacy mode off
  const listNames = LISTS.map((l) => l.name).join(' and ');
  const newSites = NEW_DOMAIN_DAYS ? `, or to websites created in the last ${NEW_DOMAIN_DAYS} days` : '';
  const lines = [
    `👋 Hi, I'm <b>${esc(bot.first_name)}</b>! I help keep this chat free of spammers and scams:`,
    `• Everyone who joins is checked against the ${esc(listNames)} spam lists. ` +
      (acts ? "Listed accounts are removed, and I'll say so here." : "If someone's listed, I'll warn the chat."),
    sees
      ? `• Links to known scam or malware sites${newSites} ${acts ? 'are removed' : 'get a warning'}. Short links are followed to where they really go.`
      : "• I can't see messages here yet, so link checks are off. Make me an admin to turn them on.",
    sees ? '• Type <b>@admin</b> to call the admins.' : '• Type /admin to call the admins.',
    ...(rights.admin ? [] : ["• Once I'm an admin, I'll also check whether anyone already here is on a spam list."]),
    '',
    `I don't store anything about this chat or its members. <a href="${esc(LEARN_MORE_URL)}">Learn more</a>`,
  ];
  const extra = {};
  if (!acts) {
    lines.push('', '💡 Admins: I work fine as a regular member and will warn the chat. ' +
      'Make me an admin with "Ban users" and "Delete messages" and I\'ll remove spammers and bad links myself.');
    extra.reply_markup = { inline_keyboard: [[{ text: '⚙️ Let me remove things', url: await setupLink(chat.id) }]] };
  }
  try { await send(chat.id, lines.join('\n'), extra); } catch (e) { console.warn('hello failed', e.description || e.message); }
}

function checklistText(title, rights) {
  const lines = [`⚙️ <b>${esc(title)}</b>`, ''];
  if (allSet(rights)) {
    for (const n of NEEDED_RIGHTS) lines.push(`✅ ${n.label}`);
    lines.push('', "🎉 Done! I'll now remove listed accounts and bad links myself, and tell the chat when I do.");
    return lines.join('\n');
  }
  lines.push("I'm already warning the chat about listed accounts and bad links. If you'd like me to remove them myself, turn these on:", '');
  for (const n of NEEDED_RIGHTS) lines.push(`${rights[n.key] ? '✅' : '⬜️'} ${n.label}`);
  lines.push('',
    'How: open the group → tap its name → <b>Administrators</b> (or Edit → Administrators) → ' +
    (rights.admin ? 'tap me and turn on the missing switches.' : '<b>Add Admin</b> → pick me → turn on "Ban users" and "Delete messages".'),
    '', "This is optional. The list updates by itself as you go.");
  return lines.join('\n');
}

const checklistKeyboard = (chatId, rights) =>
  allSet(rights) ? { inline_keyboard: [] } : { inline_keyboard: [[{ text: '🔄 Check again', callback_data: `setup:${chatId}` }]] };

// DM the checklist to an admin. Returns false if the bot can't DM them (they haven't started it).
export async function sendChecklist(chat, adminId, rights) {
  try {
    const sent = await send(adminId, checklistText(chat.title, rights), { reply_markup: checklistKeyboard(chat.id, rights) });
    await cache.set(`setupmsg:${chat.id}`, { userId: adminId, messageId: sent.message_id }, { ttl: 86400 });
    return true;
  } catch (e) {
    return false;
  }
}

// Edit an existing checklist message (from a button tap, or the cached one).
export async function editChecklist(chat, rights, target) {
  try {
    await api.editMessageText({
      chat_id: target.userId, message_id: target.messageId, parse_mode: 'HTML',
      text: checklistText(chat.title, rights), reply_markup: checklistKeyboard(chat.id, rights),
      link_preview_options: { is_disabled: true },
    });
  } catch (e) {
    const d = String(e.description || e.message || '');
    if (!/not modified/i.test(d)) return false;
  }
  return true;
}

// The bot's rights changed in a chat it was already in. Returns the id of the admin whose
// DM shows the checklist (or null).
export async function rightsChanged(chat, rights, byUser) {
  const target = await cache.get(`setupmsg:${chat.id}`);
  if (target && (await editChecklist(chat, rights, target))) return target.userId;
  if (byUser && !byUser.is_bot && (await sendChecklist(chat, byUser.id, rights))) return byUser.id;
  return null;
}

// Run the one-time scam sweep (when the bot first becomes an admin), reporting to the first of `adminIds` the bot can DM.
// If it can't DM any of them, post a button in the group that an admin can tap to get it.
export async function startSweep(chat, adminIds) {
  for (const id of [...new Set(adminIds.filter(Boolean))]) {
    try {
      await send(id, `🔎 Running a one-time scam sweep of <b>${esc(chat.title)}</b>: checking whether anyone ` +
        `already in the chat is on a spam list. The results will come here in a few minutes.`);
    } catch { continue; }
    await tasks.enqueue('sweep', {
      chatId: chat.id, title: chat.title || String(chat.id), reportTo: id,
      started: Math.floor(Date.now() / 1000), cursor: 0, checked: 0, failed: 0, errors: [], matches: [],
    });
    return true;
  }
  const bot = await me();
  try {
    await send(chat.id, "🔎 I'm ready to check whether anyone already here is on a spam list. " +
      "An admin can tap below to get the results in a DM.", {
      reply_markup: { inline_keyboard: [[{ text: '🔎 Get scam sweep results', url: `https://t.me/${bot.username}?start=sweep_${chat.id}` }]] },
    });
  } catch {}
  return false;
}
