// Someone asked to join through an approval link: decline them if they're listed.
import { handleJoinRequest } from '../lib/group.js';

export default async function (request, ctx) {
  return handleJoinRequest(request);
}
