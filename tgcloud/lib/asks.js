// Every question a check can put to an outside service, as plain data: { t: which, ... }.
import { linkAsk } from './links.js';
import { stopForumSpam } from './emails.js';

export const askOutside = (q) => (q.t === 'sfs' ? stopForumSpam(q.address) : linkAsk(q));
