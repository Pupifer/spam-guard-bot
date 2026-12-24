// The runtime has no timers, so a request that never answers can't be given up on: the platform
// ends the whole run and the reply is lost. So each link or email check queues its next try
// before it starts. If it finishes, that try does nothing. If it was cut off, or a service
// couldn't be reached, the next try picks up: answers already in are reused, and only what's
// missing is asked again. After the last retry comes a wrap-up that asks nobody, so it can't
// stall: it answers from what's in, and says what couldn't be checked.
import { cache, tasks } from 'sdk';

const RETRIES = 3;
const WRAP_UP = RETRIES + 1;
const RETRY_AFTER = 12;    // seconds between tries
const KEEP = 180;          // seconds a check's answers are kept for its own retries

export const isLast = (ctx) => !ctx || ctx.last;

// Ask an outside service on behalf of one check. `ask` returns null when it failed. `failed` is
// called when there's no answer.
export async function askOnce(ctx, what, ask, failed) {
  if (!ctx) { const v = await ask(); if (v == null) failed?.(); return v; }
  const got = `ans:${ctx.id}:${what}`;
  try {
    const known = await cache.get(got);
    if (known) return known.v;
  } catch {}
  if (ctx.wrapUp) { failed?.(); return null; }
  const v = await ask();
  if (v != null) { try { await cache.set(got, { v }, { ttl: KEEP }); } catch {} }
  if (v == null) failed?.();
  return v;
}

// claim() is true for only one try, so nobody gets two replies.
const claimer = (id) => async () => {
  try { return await cache.add(`done:${id}`, 1, { ttl: 300 }); } catch { return true; }
};

// `run(job, claim, ctx)` returns false when something couldn't be checked and is worth another try.
async function attempt(kind, id, n, job, run) {
  let queued = false;
  if (n < WRAP_UP) {
    try { await tasks.enqueue('recheck', { kind, id, n: n + 1, job }, { delay: RETRY_AFTER }); queued = true; }
    catch (e) { console.warn('retry not queued', e.description || e.message); }
  }
  const claim = claimer(id);
  const finished = await run(job, claim, { id, attempt: n, last: !queued, wrapUp: n === WRAP_UP });
  if (finished !== false) await claim(); // finished, even if there was nothing to say
}

export const withRetry = (kind, job, run) => attempt(kind, Math.random().toString(36).slice(2, 12), 0, job, run);

export async function retry({ kind, id, n, job }, run) {
  if (await cache.get(`done:${id}`)) return;
  console.warn(`a check didn't finish; ${n === WRAP_UP ? 'wrapping up' : `retry ${n} of ${RETRIES}`}`);
  await attempt(kind, id, n, job, run);
}

// Only what a reply needs, for the queue: no message text.
export const slimMessage = (m) => ({
  message_id: m.message_id,
  chat: { id: m.chat.id, type: m.chat.type, title: m.chat.title },
  from: m.from && { id: m.from.id, is_bot: m.from.is_bot, first_name: m.from.first_name, last_name: m.from.last_name, username: m.from.username },
  sender_chat: m.sender_chat && { id: m.sender_chat.id, title: m.sender_chat.title },
});
