// The runtime has no timers, so a request that never answers can't be given up on: the platform
// ends the whole run and the reply is lost. Two things deal with that.
import { cache, tasks } from 'sdk';

const HUNG_MS = 6000;      // an unanswered request older than this counts as hung
const SKIP_FOR = 60;       // seconds to skip a service after it hangs: long enough for the retry
                           // to get past it, short enough not to lose checks that would work
const RETRY_AFTER = 12;    // seconds until an unfinished check is done again

// 1. Mark a service before asking it, and clear the mark when it answers. If an old mark is
//    still there, the last request never came back, so skip that service for a minute.
export async function guarded(service, ask, note) {
  const key = `slow:${service}`;
  let since = null;
  try {
    since = await cache.get(key);
    if (since && Date.now() - since > HUNG_MS) { note?.("didn't answer last time, so it's skipped for up to a minute"); return null; }
    if (!since) await cache.set(key, Date.now(), { ttl: SKIP_FOR });
  } catch {}
  const answer = await ask();
  try { await cache.delete(key); } catch {}
  return answer;
}

// 2. Queue a second try before starting. If the first one finishes, the second does nothing. If
//    it was cut off, the second runs and skips whatever hung. claim() is true for only one of
//    them, so nobody gets two replies.
const claimer = (id) => async () => {
  try { return await cache.add(`done:${id}`, 1, { ttl: 300 }); } catch { return true; }
};

export async function withRetry(kind, job, run) {
  const id = Math.random().toString(36).slice(2, 12);
  try { await tasks.enqueue('recheck', { kind, id, job }, { delay: RETRY_AFTER }); }
  catch (e) { console.warn('retry not queued', e.description || e.message); }
  const claim = claimer(id);
  await run(job, claim);
  await claim(); // finished, even if there was nothing to say
}

export async function retry({ id, job }, run) {
  if (await cache.get(`done:${id}`)) return;
  console.warn('a check was cut off; trying again');
  await run(job, claimer(id));
}

// Only what a reply needs, for the queue: no message text.
export const slimMessage = (m) => ({
  message_id: m.message_id,
  chat: { id: m.chat.id, type: m.chat.type, title: m.chat.title },
  from: m.from && { id: m.from.id, is_bot: m.from.is_bot, first_name: m.from.first_name, last_name: m.from.last_name, username: m.from.username },
  sender_chat: m.sender_chat && { id: m.sender_chat.id, title: m.sender_chat.title },
});
