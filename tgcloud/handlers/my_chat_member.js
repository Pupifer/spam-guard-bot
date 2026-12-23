// The bot itself was added to a group, or its rights there changed.
import { hello, rightsOf, sendChecklist, rightsChanged, startSweep } from '../lib/setup.js';
import { isInChat } from '../lib/util.js';

export default async function (update, ctx) {
  const chat = update.chat;
  if (chat.type !== 'group' && chat.type !== 'supergroup') return;
  if (!isInChat(update.new_chat_member)) return; // removed: nothing to clean up, nothing is stored

  const rights = rightsOf(update.new_chat_member);
  const by = update.from && !update.from.is_bot ? update.from : null;

  if (!isInChat(update.old_chat_member)) {
    // Just added: hello and the optional checklist.
    await hello(chat, rights);
    const dmOk = by ? await sendChecklist(chat, by.id, rights) : false;
    // The one-time scam sweep needs admin (Telegram only reliably lets admin bots look up
    // members), so it runs now if added as an admin, otherwise when first made one.
    if (rights.admin) await startSweep(chat, [dmOk ? by.id : by?.id]);
    return;
  }
  const before = rightsOf(update.old_chat_member);
  if (JSON.stringify(before) === JSON.stringify(rights)) return;
  const shownTo = await rightsChanged(chat, rights, by);
  // Telegram sends the old and new status, so "just became an admin" needs no record.
  if (!before.admin && rights.admin) await startSweep(chat, [shownTo, by?.id]);
}
