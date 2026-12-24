// Keeps the local copy of URLhaus's list fresh (hourly schedule in tgcloud.jsonc).
import { refreshList } from '../lib/hauslist.js';

export default async function (input, ctx) {
  await refreshList();
}
