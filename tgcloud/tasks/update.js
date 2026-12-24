// Downloads one offline list for /update (see lib/update.js).
import { updateOne } from '../lib/update.js';

export default async function (input, ctx) {
  await updateOne(input);
}
