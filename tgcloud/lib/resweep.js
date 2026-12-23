// Temporary catch-up (see RESWEEP_UNTIL in config.js). Bots can't list their groups, so each
// group is picked up when a message arrives there. To do it only once, the group's ID is kept
// in kv until the end date, when it expires by itself. Safe to delete this file afterwards,
// along with its call in group.js.
import { api, kv } from 'sdk';
import { RESWEEP_UNTIL } from './config.js';
import { botIsAdmin, ownerId, send } from './util.js';
import { startSweep } from './setup.js';

export async function catchUpSweep(chat) {
  try {
    const left = RESWEEP_UNTIL ? Math.floor((Date.parse(RESWEEP_UNTIL) - Date.now()) / 1000) : 0;
    if (!(left > 0)) return;
    if (!(await kv.add(`resweep:${chat.id}`, 1, { ttl: Math.min(left, 2592000) }))) return;
    if (!(await botIsAdmin(chat.id))) return; // sweeps need admin; being promoted later starts one anyway

    // The results go to one of that group's own admins, its owner first.
    const admins = (await api.getChatAdministrators({ chat_id: chat.id })).filter((a) => !a.user.is_bot);
    admins.sort((a, b) => (b.status === 'creator') - (a.status === 'creator'));
    const ids = admins.map((a) => a.user.id);
    const started = await startSweep(chat, ids, "An earlier scam sweep here may not have finished, so I'm checking again.\n\n");

    // Tell the bot's owner it's happening, without naming a group they may not be part of.
    const owner = await ownerId();
    if (owner && !ids.includes(owner)) {
      await send(owner, started
        ? "🔁 Catch-up: re-sweeping a group you're not an admin of. Its admin gets the results."
        : "🔁 Catch-up: a group you're not an admin of is ready to re-sweep. I couldn't DM its admins, so I posted a button there for them.",
      { disable_notification: true });
    }
  } catch (e) {
    console.warn('catch-up sweep failed', e.description || e.message); // never get in the way of link checks
  }
}
