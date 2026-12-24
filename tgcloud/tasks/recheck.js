// The next step, or a retry, of a link or email check (see lib/patience.js).
import { resume } from '../lib/patience.js';
import { answerDm } from '../lib/dmlinks.js';
import { checkContent } from '../lib/group.js';
import { runTest } from '../lib/diag.js';
import { sorry } from '../lib/util.js';

const RUN = { dm: answerDm, group: checkContent, test: runTest };

export default async function (input, ctx) {
  try { await resume(input, RUN[input.kind]); } catch (e) {
    console.error(e);
    if (input.kind !== 'group') await sorry(input.job.message, e); // out of retries: don't leave them waiting
  }
}
