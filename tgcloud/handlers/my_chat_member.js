// The bot itself was added to a group, or its rights there changed.
import { hello, rightsOf, allSet, sendChecklist, rightsChanged, startSweep } from '../lib/setup.js';
import { isInChat } from '../lib/util.js';

export default async function (update, ctx) {
  const chat = update.chat;
  if (chat.type !== 'group' && chat.type !== 'supergroup') return;
  if (!isInChat(update.new_chat_member)) return; // removed: nothing to clean up, nothing is stored

  const rights = rightsOf(update.new_chat_member);
  const by = update.from && !update.from.is_bot ? update.from : null;

  if (!isInChat(update.old_chat_member)) {
    // Just added.
    await hello(chat, rights);
    if (by) await sendChecklist(chat, by.id, rights); // if they haven't started the bot, the hello's button covers it
    if (allSet(rights)) await startSweep(chat, [by?.id]);
    return;
  }
  const before = rightsOf(update.old_chat_member);
  if (JSON.stringify(before) === JSON.stringify(rights)) return;
  const shownTo = await rightsChanged(chat, rights, by);
  // The sweep runs once: on the change that grants the last missing right.
  if (!allSet(before) && allSet(rights)) await startSweep(chat, [shownTo, by?.id]);
}
