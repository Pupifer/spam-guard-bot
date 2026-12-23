// One batch of the one-time scam sweep. Each run queues the next until done.
import { sweepStep } from '../lib/sweep.js';

export default async function (input, ctx) {
  await sweepStep(input, ctx.task?.name || 'sweep');
}
