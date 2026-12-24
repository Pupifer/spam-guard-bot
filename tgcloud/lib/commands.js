// Commands in a DM with the bot. The only things kept anywhere are the owner's Telegram ID
// and the two link-check API keys (in kv), because there's no other place for secrets.
import { api, kv } from 'sdk';
import { LISTS, LEARN_MORE_URL } from './config.js';
import { esc, parseCommand, isOwner, ownerId, reply, me } from './util.js';
import { OWNER_ID } from './config.js';
import { rightsOf, sendChecklist, startSweep } from './setup.js';
import { checkUser } from './lists.js';
import { dmUrls, checkDm } from './dmlinks.js';
import { updateAll } from './update.js';
import { testChecks } from './diag.js';
import { extractEmails } from './emails.js';

const OWNER_HELP =
  '<b>Owner commands</b>\n' +
  '/setkey gsb &lt;key&gt; — Google Safe Browsing API key\n' +
  '/setkey urlhaus &lt;key&gt; — URLhaus Auth-Key\n' +
  '/status — whether the keys are set\n' +
  '/update — download the offline lists again now\n' +
  '/test &lt;domain&gt; — see whether each link check is working\n' +
  '/check &lt;user id&gt; — check someone against the spam lists\n\n' +
  '/chats — pick a group I\'m in and run a scam sweep\n' +
  'Send or forward me any link or email address and I\'ll check it.';

async function publicHelp() {
  const bot = await me();
  return `Hi! Send or forward me a link or email address and I'll tell you what I can find out about it.\n\nI also keep group chats free of spammers and scam links. Add me to a group (t.me/${esc(bot.username)}?startgroup=true) ` +
    `and I'll walk an admin through setup. <a href="${esc(LEARN_MORE_URL)}">Learn more</a>`;
}

// "/start setup_-100123": an admin tapped "Finish setup" in a group.
// "/start sweep_-100123": an admin tapped "Get scam sweep results" in a group.
async function startSetup(message, chatIdStr, what = 'setup') {
  const chatId = Number(chatIdStr);
  const from = message.from;
  let chat, mine, theirs;
  try {
    const bot = await me();
    [chat, mine, theirs] = await Promise.all([
      api.getChat({ chat_id: chatId }),
      api.getChatMember({ chat_id: chatId, user_id: bot.id }),
      api.getChatMember({ chat_id: chatId, user_id: from.id }),
    ]);
  } catch {
    await reply(message, "I can't see that group. Am I still in it?");
    return;
  }
  if (theirs.status !== 'administrator' && theirs.status !== 'creator') {
    await reply(message, `Only admins of ${esc(chat.title)} can do that.`);
    return;
  }
  if (what === 'sweep' && !rightsOf(mine).admin) {
    await reply(message, `I need to be an admin of ${esc(chat.title)} to run a sweep there. Telegram doesn't let me look up members otherwise.`);
    return;
  }
  if (what === 'sweep') await startSweep({ id: chatId, title: chat.title }, [from.id]);
  else await sendChecklist({ id: chatId, title: chat.title }, from.id, rightsOf(mine));
}

// /chats (or /scamsweep) in a DM: Telegram's own chat picker, limited to groups the bot is in.
// Telegram builds the list on the person's device, so the bot never stores or sees it; it
// only learns the group they pick. The keyboard stays open so they can go through several.
const CLOSE = '✖️ Close';
async function chatPicker(message) {
  await reply(message, "Tap the button to see the groups I'm in, then pick one to sweep. " +
    "You need to be an admin there. The button stays, so you can do several.", {
    reply_markup: {
      resize_keyboard: true,
      keyboard: [
        [{ text: '🔎 Pick a group to sweep', request_chat: { request_id: 1, chat_is_channel: false, bot_is_member: true } }],
        [{ text: CLOSE }],
      ],
    },
  });
}

export async function privateMessage(message) {
  const from = message.from;
  const c = parseCommand(message.text || '');

  const deep = c?.cmd === 'start' && /^(setup|sweep)_(-?\d+)$/.exec(c.args[0] || '');
  if (deep) return startSetup(message, deep[2], deep[1]);

  if (message.chat_shared) return startSetup(message, message.chat_shared.chat_id, 'sweep');
  if (c?.cmd === 'chats' || c?.cmd === 'scamsweep') return chatPicker(message);
  if (message.text === CLOSE) {
    await reply(message, 'Closed. Send /chats to open it again.', { reply_markup: { remove_keyboard: true } });
    return;
  }

  // A link or email address, or a forwarded message with one: anyone can have it checked.
  const urls = dmUrls(message);
  const emails = extractEmails(message);
  if ((urls.length || emails.length) && (!c || message.forward_origin)) return checkDm(message, urls, emails);

  if (c?.cmd === 'chatid') {
    await reply(message, `Your own ID is <code>${from.id}</code>. To get a group's ID, send /chatid in that group.`);
    return;
  }

  const owner = await isOwner(from.id);
  if (c?.cmd === 'claim') {
    if (OWNER_ID) {
      await reply(message, owner ? 'You already own this bot (set in config.js).' : 'This bot already has an owner.');
      return;
    }
    if (await kv.add('owner', from.id)) {
      await reply(message, '👑 You own this bot now. Add the link-check keys next:\n\n' + OWNER_HELP);
    } else {
      await reply(message, owner ? 'You already own this bot.' : 'This bot already has an owner.');
    }
    return;
  }

  if (!c || !owner || c.cmd === 'start' || c.cmd === 'help') {
    const ownerSet = (await ownerId()) != null;
    await reply(message, owner ? OWNER_HELP
      : (await publicHelp()) + (ownerSet ? '' : '\n\nNo owner yet: send /claim to become the owner.'));
    return;
  }

  if (c.cmd === 'setkey') {
    const [which, key] = c.args;
    if (!['gsb', 'urlhaus'].includes(which) || !key) { await reply(message, 'Usage: /setkey gsb|urlhaus &lt;key&gt;'); return; }
    await kv.set(`key:${which}`, key);
    try { await api.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id }); } catch {}
    await api.sendMessage({ chat_id: message.chat.id, text: `🔑 Saved the ${which === 'gsb' ? 'Google Safe Browsing' : 'URLhaus'} key and deleted your message.` });
  } else if (c.cmd === 'status') {
    const [gsb, uh] = await kv.getMany(['key:gsb', 'key:urlhaus']);
    await reply(message,
      `Google Safe Browsing key: ${gsb ? '✅ set' : '⬜️ not set'}\nURLhaus key: ${uh ? '✅ set' : '⬜️ not set'}\n` +
      `Spam lists: ${LISTS.map((l) => esc(l.name)).join(', ')} (change them in lib/config.js)`);
  } else if (c.cmd === 'update') {
    await updateAll(message);
  } else if (c.cmd === 'test') {
    await testChecks(message, c.args[0]);
  } else if (c.cmd === 'check') {
    const id = /^\d{5,15}$/.test(c.args[0] || '') ? Number(c.args[0]) : null;
    if (!id) { await reply(message, 'Usage: /check &lt;user id&gt;'); return; }
    const src = await checkUser(id);
    await reply(message, src ? `🚩 <code>${id}</code> is on <b>${esc(src.name)}</b>.` : `✅ <code>${id}</code> isn't on any list.`);
  } else {
    await reply(message, OWNER_HELP);
  }
}
