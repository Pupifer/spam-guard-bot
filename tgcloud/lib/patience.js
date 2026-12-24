// Outside requests can stall on this platform, and there are no timers, so a stalled request
// can't be given up on: the platform ends the whole run and the reply is lost. In practice the
// first request of a run gets through and later ones are what stall. So:
//   - each run asks one outside service, saves the answer, and hands over to a fresh run;
//   - every run has a retry queued behind it, which does nothing if the check has moved on;
//   - after the last retry comes a wrap-up that asks nobody, so it can't stall. It answers from
//     what's in and says what couldn't be checked.
import { cache, tasks } from 'sdk';

const RETRIES = 3;
const WRAP_UP = RETRIES + 1;
const RETRY_AFTER = 12;    // seconds without progress before a retry
const MAX_RUNS = 60;       // a backstop: no check needs anywhere near this many
const KEEP = 300;          // seconds a check's answers are kept for its own later runs

// Thrown to end this run and carry on in a fresh one. Let it through any catch.
export const NEXT_RUN = { name: 'NextRun', message: 'continue in a fresh run' };

export const isLast = (ctx) => !ctx || ctx.last;

// Ask an outside service on behalf of one check. `ask` returns null when it failed. `failed` is
// called when there's no answer.
export async function askOnce(ctx, what, ask, failed) {
  if (!ctx) { const v = await ask(); if (v == null) failed?.(); return v; }
  const got = `ans:${ctx.id}:${what}`;
  let known = null;
  try { known = await cache.get(got); } catch {}
  if (known && known.v != null) return known.v;
  // It already failed during this try: leave it for the retry, or the runs would go round forever.
  if (known && known.n >= ctx.attempt) { failed?.(); return null; }
  if (ctx.wrapUp) { failed?.(); return null; }
  if (ctx.asked && ctx.canHandOver) throw NEXT_RUN;
  ctx.asked = true;
  const v = await ask();
  try { await cache.set(got, { v: v ?? null, n: ctx.attempt }, { ttl: KEEP }); } catch {}
  if (v == null) failed?.();
  return v;
}

// claim() is true for only one run, so nobody gets two replies.
const claimer = (id) => async () => {
  try { return await cache.add(`done:${id}`, 1, { ttl: KEEP }); } catch { return true; }
};

async function queue(input, options) {
  try { await tasks.enqueue('recheck', input, options); return true; }
  catch (e) { console.warn('could not queue', e.description || e.message); return false; }
}

// n: which retry this is. s: which run of the check, counting up.
// `run(job, claim, ctx)` returns false when something couldn't be checked and is worth a retry.
async function go({ kind, id, n, s, job, covered }, run) {
  await cache.set(`step:${id}`, s, { ttl: KEEP });
  const retry = { kind, id, job, n: n + 1, after: s };
  if (!covered && n < WRAP_UP) covered = await queue(retry, { delay: RETRY_AFTER });
  const roomLeft = s < MAX_RUNS;
  const ctx = { id, attempt: n, last: !covered, wrapUp: n === WRAP_UP, canHandOver: covered && roomLeft, asked: false };
  const claim = claimer(id);
  let finished;
  try {
    finished = await run(job, claim, ctx);
  } catch (e) {
    if (e !== NEXT_RUN) {
      if (!covered) throw e;
      console.error(e); // the retry behind this run gets another go
      return;
    }
    // The next run and its retry are both queued before this one's retry is told to stand down.
    const nextUp = (await queue({ ...retry, after: s + 1 }, { delay: RETRY_AFTER }))
      && (await queue({ kind, id, job, n, s: s + 1, covered: true }));
    if (nextUp) await cache.set(`step:${id}`, s + 1, { ttl: KEEP });
    return;
  }
  if (finished !== false) await claim(); // finished, even if there was nothing to say
}

export const withRetry = (kind, job, run) => go({ kind, id: Math.random().toString(36).slice(2, 12), n: 0, s: 0, job }, run);

// A queued run: either the next step of a check, or a retry (which has `after`).
export async function resume(input, run) {
  if (await cache.get(`done:${input.id}`)) return;
  if (input.after == null) return go(input, run);
  const at = (await cache.get(`step:${input.id}`)) ?? input.after;
  if (at > input.after) return; // the check moved on
  console.warn(`a check stalled; ${input.n === WRAP_UP ? 'wrapping up' : `retry ${input.n} of ${RETRIES}`}`);
  await go({ ...input, after: undefined, s: input.after + 1 }, run);
}

// Only what a reply needs, for the queue: no message text.
export const slimMessage = (m) => ({
  message_id: m.message_id,
  chat: { id: m.chat.id, type: m.chat.type, title: m.chat.title },
  from: m.from && { id: m.from.id, is_bot: m.from.is_bot, first_name: m.from.first_name, last_name: m.from.last_name, username: m.from.username },
  sender_chat: m.sender_chat && { id: m.sender_chat.id, title: m.sender_chat.title },
});
