// New messages: DMs go to the commands, group messages to the group logic.
import { privateMessage } from '../lib/commands.js';
import { handleGroupMessage } from '../lib/group.js';
import { esc, reply } from '../lib/util.js';

export default async function (message, ctx) {
  const type = message.chat.type;
  if (type === 'private') {
    try { return await privateMessage(message); } catch (e) {
      // Never leave someone without an answer.
      console.error(e);
      return reply(message, '⚠️ Something went wrong on my side, so I couldn\'t check that. Treat it as unchecked, and try again in a bit.\n' +
        `<code>${esc(`${e.name}: ${e.description || e.message}`.slice(0, 200))}</code>`);
    }
  }
  if (type === 'group' || type === 'supergroup') return handleGroupMessage(message);
}
