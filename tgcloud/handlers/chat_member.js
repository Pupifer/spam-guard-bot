// Someone's membership changed. Telegram only sends these to bots that are admins.
import { handleJoin } from '../lib/group.js';
import { isInChat } from '../lib/util.js';

export default async function (update, ctx) {
  const chat = update.chat;
  if (chat.type !== 'group' && chat.type !== 'supergroup') return;
  if (!isInChat(update.old_chat_member) && isInChat(update.new_chat_member)) {
    return handleJoin(chat, update.new_chat_member.user, update.from);
  }
}
