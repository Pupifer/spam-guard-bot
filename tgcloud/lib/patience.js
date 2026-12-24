// Outside requests can stall on this platform, and there are no timers, so a stalled request
// can't be given up on: the platform ends the whole run and the reply is lost. In practice the
// first request of a run gets through and later ones are what stall. So:
//   - each run asks only one outside service, and saves the answer;
//   - to keep it quick, a check first works out what it will ask, and the questions go out side
//     by side, each in a run of its own (tasks/probe.js). Whichever run finishes last carries on;
//   - anything still missing is asked one run at a time;
//   - every run has a retry queued behind it, which does nothing if the check has moved on;
//   - after the last retry comes a wrap-up that asks nobody, so it can't stall. It answers from
//     what's in and says what couldn't be checked.
import { cache, tasks } from 'sdk';

const RETRIES = 3;
const WRAP_UP = RETRIES + 1;
const RETRY_AFTER = 12;    // seconds without progress before a retry
const MAX_PROBES = 6;      // questions sent out at once, besides the first (10 queued tasks per run is the limit)
const MAX_RUNS = 60;       // a backstop: no check needs anywhere near this many
const KEEP = 300;          // seconds a check's answers are kept for its own later runs

// Thrown to end this run and carry on in a fresh one. Let it through any catch.
export const NEXT_RUN = { name: 'NextRun', message: 'continue in a fresh run' };

export const isLast = (ctx) => !ctx || ctx.last;

// Ask an outside service on behalf of one check. `ask` returns null when it failed. `failed` is
// called when there's no answer. `spec` describes the question as plain data (see asks.js), so
// it can be asked from another run.
export async function askOnce(ctx, what, ask, failed, spec) {
  if (!ctx) { const v = await ask(); if (v == null) failed?.(); return v; }
  if (ctx.plan) { if (spec) ctx.plan.push({ what, spec }); failed?.(); return null; } // only working out what to ask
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
  await keepAnswer(ctx.id, what, v, ctx.attempt);
  if (v == null) failed?.();
  return v;
}

async function keepAnswer(id, what, v, n) {
  try { await cache.set(`ans:${id}:${what}`, { v: v ?? null, n }, { ttl: KEEP }); } catch {}
}

// One fewer run to wait for. True for the last one in.
const lastIn = async (id) => { try { return (await cache.incr(`left:${id}`, -1)) === 0; } catch { return false; } };

// Send the questions out side by side. The first is left for this run to ask itself.
async function sendProbes({ kind, id, job }, run) {
  const plan = [];
  try { await run(job, async () => false, { id, attempt: 0, last: false, plan }); }
  catch (e) { console.warn('could not plan ahead', e.message); return false; }
  // Google is asked about where short links lead too, so that has to wait until they're followed.
  const short = plan.some((p) => p.spec.t === 'short');
  const probes = plan.filter((p) => !(short && p.spec.t === 'google')).slice(1, 1 + MAX_PROBES);
  if (!probes.length) return false;
  await cache.set(`left:${id}`, probes.length + 1, { ttl: KEEP });
  for (const p of probes) if (!(await queue({ kind, id, job, ...p }, {}, 'probe'))) await lastIn(id);
  return true;
}

// One probe: ask, save, and carry on with the check if everyone else is done.
export async function probe({ kind, id, job, what, spec }, ask, run) {
  if (await cache.get(`done:${id}`)) return;
  await keepAnswer(id, what, await ask(spec), 0);
  if ((await lastIn(id)) && !(await cache.get(`done:${id}`))) await go({ kind, id, job, n: 0, s: 1, asked: true }, run);
}

// claim() is true for only one run, so nobody gets two replies.
const claimer = (id) => async () => {
  try { return await cache.add(`done:${id}`, 1, { ttl: KEEP }); } catch { return true; }
};

async function queue(input, options, task = 'recheck') {
  try { await tasks.enqueue(task, input, options); return true; }
  catch (e) { console.warn('could not queue', e.description || e.message); return false; }
}

// n: which retry this is. s: which run of the check, counting up.
// `run(job, claim, ctx)` returns false when something couldn't be checked and is worth a retry.
async function go({ kind, id, n, s, job, covered, asked = false }, run) {
  await cache.set(`step:${id}`, s, { ttl: KEEP });
  const retry = { kind, id, job, n: n + 1, after: s };
  if (!covered && n < WRAP_UP) covered = await queue(retry, { delay: RETRY_AFTER });
  const roomLeft = s < MAX_RUNS;
  const together = n === 0 && s === 0 && covered && kind !== 'test' && (await sendProbes({ kind, id, job }, run));
  const ctx = { id, attempt: n, last: !covered, wrapUp: n === WRAP_UP, canHandOver: covered && roomLeft, asked };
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
    if (together) {
      // The probes are out. If they're all back already, carry on here; if not, the last one will.
      if (await lastIn(id)) await go({ kind, id, job, n, s: s + 1, asked: true }, run);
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
