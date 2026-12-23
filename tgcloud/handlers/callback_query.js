// Button taps: "Check again" on the setup checklist, and "Remove" on the scam-sweep report.
import { api } from 'sdk';
import { me, isAdminOf, mention, send } from '../lib/util.js';
import { rightsOf, editChecklist } from '../lib/setup.js';
import { checkUser, kick } from '../lib/lists.js';
import { esc } from '../lib/util.js';

const answer = (cb, text, alert = false) =>
  api.answerCallbackQuery({ callback_query_id: cb.id, text, show_alert: alert }).catch(() => {});

export default async function (cb, ctx) {
  const data = String(cb.data || '');

  if (data.startsWith('setup:')) {
    const chatId = Number(data.slice(6));
    if (!(await isAdminOf(chatId, cb.from.id))) return answer(cb, "You're not an admin of that group.", true);
    try {
      const bot = await me();
      const [chat, mine] = await Promise.all([
        api.getChat({ chat_id: chatId }),
        api.getChatMember({ chat_id: chatId, user_id: bot.id }),
      ]);
      await editChecklist({ id: chatId, title: chat.title }, rightsOf(mine), { userId: cb.message.chat.id, messageId: cb.message.message_id });
      return answer(cb, 'Updated');
    } catch {
      return answer(cb, "I can't see that group. Am I still in it?", true);
    }
  }

  if (data.startsWith('rm:')) {
    const [, chatIdS, userIdS] = data.split(':');
    const chatId = Number(chatIdS), userId = Number(userIdS);
    if (!(await isAdminOf(chatId, cb.from.id))) return answer(cb, "You're not an admin of that group anymore.", true);
    let target;
    try { target = await api.getChatMember({ chat_id: chatId, user_id: userId }); } catch {}
    const user = target?.user || { id: userId, first_name: String(userId) };
    const gone = !target || ['left', 'kicked'].includes(target.status);
    if (!gone) {
      if (!(await kick(chatId, userId))) return answer(cb, 'I can\'t remove people there. Make me an admin with "Ban users" first, or remove them by hand.', true);
      const src = await checkUser(userId);
      await send(chatId, `🛡️ Removed ${mention(user)}` +
        (src ? `: they're on the <b>${esc(src.name)}</b> spam list.` : ' after a scam sweep.') +
        (src?.appeal ? `\nListed by mistake? Appeal at ${esc(src.appeal)}` : ''));
    }
    // Drop that person's button from the report.
    const rows = (cb.message.reply_markup?.inline_keyboard || []).filter((r) => r[0]?.callback_data !== data);
    try { await api.editMessageReplyMarkup({ chat_id: cb.message.chat.id, message_id: cb.message.message_id, reply_markup: { inline_keyboard: rows } }); } catch {}
    return answer(cb, gone ? 'They already left.' : 'Removed');
  }

  return answer(cb);
}
