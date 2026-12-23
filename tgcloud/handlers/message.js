// New messages: DMs go to the commands, group messages to the group logic.
import { privateMessage } from '../lib/commands.js';
import { handleGroupMessage } from '../lib/group.js';

export default async function (message, ctx) {
  const type = message.chat.type;
  if (type === 'private') return privateMessage(message);
  if (type === 'group' || type === 'supergroup') return handleGroupMessage(message);
}
