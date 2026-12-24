// New messages: DMs go to the commands, group messages to the group logic.
import { privateMessage } from '../lib/commands.js';
import { handleGroupMessage } from '../lib/group.js';
import { sorry } from '../lib/util.js';

export default async function (message, ctx) {
  const type = message.chat.type;
  if (type === 'private') {
    try { return await privateMessage(message); } catch (e) {
      // Never leave someone without an answer.
      console.error(e);
      return sorry(message, e);
    }
  }
  if (type === 'group' || type === 'supergroup') return handleGroupMessage(message);
}
