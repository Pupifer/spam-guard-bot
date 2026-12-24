// Keeps the local copies of the downloaded spam lists fresh (hourly schedule in
// tgcloud.jsonc), so checking someone who joins doesn't have to wait for a download.
import { refreshOldLists } from '../lib/lists.js';

export default async function (input, ctx) {
  await refreshOldLists();
}
