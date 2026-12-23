// Spammers often post something harmless, then edit a link in. Edits get the link check too.
import { handleGroupMessage } from '../lib/group.js';

export default async function (message, ctx) {
  const type = message.chat.type;
  if (type === 'group' || type === 'supergroup') return handleGroupMessage(message, { edited: true });
}
