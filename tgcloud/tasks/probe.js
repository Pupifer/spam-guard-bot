// One question of a link or email check, in a run of its own (see lib/patience.js). If this
// fails or stalls, the check's retry picks it up.
import { probe } from '../lib/patience.js';
import { askOutside } from '../lib/asks.js';
import { answerDm } from '../lib/dmlinks.js';
import { checkContent } from '../lib/group.js';

const RUN = { dm: answerDm, group: checkContent };

export default async function (input, ctx) {
  await probe(input, askOutside, RUN[input.kind]);
}
