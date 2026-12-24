// Second try for a link or email check that was cut off (see lib/patience.js).
import { retry } from '../lib/patience.js';
import { answerDm } from '../lib/dmlinks.js';
import { checkContent } from '../lib/group.js';

export default async function (input, ctx) {
  await retry(input, input.kind === 'dm' ? answerDm : checkContent);
}
