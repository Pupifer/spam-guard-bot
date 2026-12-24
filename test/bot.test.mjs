// End-to-end scenarios for the bot, run against test/mock-sdk. See test/run.mjs.
import { kv, cache } from 'sdk';
const M = globalThis.__mock;
const P = '../tgcloud/';
const H = (n) => import(P + n).then((m) => m.default);
const rawMessage = await H('handlers/message.js'), rawEdited = await H('handlers/edited_message.js');
// Handle a message, then let its follow-up runs finish.
const message = async (m) => { const r = await rawMessage(m, {}); await drain(); return r; };
const edited = async (m) => { const r = await rawEdited(m, {}); await drain(); return r; };
const chatMember = await H('handlers/chat_member.js'), myChatMember = await H('handlers/my_chat_member.js');
const joinReq = await H('handlers/chat_join_request.js'), cbq = await H('handlers/callback_query.js');
const sweep = await H('tasks/sweep.js');

// Run the queued retries of link and email checks until none are left. A try that hangs is left behind.
const recheck = await H('tasks/recheck.js'), probeTask = await H('tasks/probe.js');
const orHung = (p, ms = 60) => Promise.race([p.then(() => 'done'), new Promise((r) => setTimeout(() => r('hung'), ms))]);
let retriesRun = 0;
async function drain() {
  retriesRun = 0;
  const step = () => M.enqueued.find((x) => x.name === 'probe') || M.enqueued.find((x) => x.name === 'recheck' && x.input.after == null) || M.enqueued.find((x) => x.name === 'recheck');
  let e, n = 0;
  while ((e = step()) && n++ < 200) {
    M.enqueued.splice(M.enqueued.indexOf(e), 1);
    const input = JSON.parse(JSON.stringify(e.input));
    if (e.name === 'recheck' && input.after != null && !(await cache.get('done:' + input.id)) && !((await cache.get('step:' + input.id)) > input.after)) retriesRun++;
    await orHung((e.name === 'probe' ? probeTask : recheck)(input, {}));
  }
  return retriesRun;
}

let ok = 0, bad = 0;
const check = (n, c, x) => { if (c) { ok++; console.log('  ✓', n); } else { bad++; console.log('  ✗', n, x === undefined ? '' : JSON.stringify(x).slice(0, 400)); } };
const reset = () => { M.calls.length = 0; M.enqueued.length = 0; };
const calls = (m) => M.calls.filter((c) => c.method === m);
const sends = (chat) => calls('sendMessage').filter((c) => chat === undefined || c.params.chat_id === chat);
const lastText = (chat) => sends(chat).at(-1)?.params.text || '';

// fake services
const cs = {}; for (let i = 0; i < 3000; i++) cs[String(90000000 + i)] = { reason: 'scam' };
let countersignDown = false;
M.fetchRoutes.push([/countersign/, () => countersignDown ? { status: 500, body: 'x' } : ({ body: { data: cs } })]);
M.fetchRoutes.push([/api\.cas\.chat\/check\?user_id=55555555/, () => ({ body: { ok: true, result: { offenses: 3 } } })]);
M.fetchRoutes.push([/api\.cas\.chat/, () => ({ body: { ok: false } })]);
M.fetchRoutes.push([/bit\.ly\/scam/, () => ({ url: 'https://brandnew.xyz/win' , body: ''})]);
M.fetchRoutes.push([/bit\.ly\/fine/, () => ({ url: 'https://oldsite.com/page', body: '' })]);
M.fetchRoutes.push([/tinyurl\.com\/headless/, (u, init) => init.method === 'HEAD' ? { status: 405, body: '' } : { url: 'https://evil.example/x', body: '' }]);
M.fetchRoutes.push([/safebrowsing/, (u, init) => {
  const m = init.body.o.threatInfo.threatEntries.map((e) => e.url).filter((x) => x.includes('evil.example')).map((x) => ({ threatType: 'SOCIAL_ENGINEERING', threat: { url: x } }));
  return { body: m.length ? { matches: m } : {} };
}]);
M.fetchRoutes.push([/urlhaus-api.*\/url\//, (u, init) => ({ body: { query_status: init.body.o.url.includes('malware.example') ? 'ok' : 'no_results' } })]);
M.fetchRoutes.push([/urlhaus-api.*\/host\//, () => ({ body: { query_status: 'no_results' } })]);
M.fetchRoutes.push([/rdap\.org\/domain\/brandnew\.xyz/, () => ({ body: { events: [{ eventAction: 'registration', eventDate: new Date(Date.now() - 5 * 86400000).toISOString() }] } })]);
M.fetchRoutes.push([/rdap\.(org|verisign\.com)/, () => ({ body: { events: [{ eventAction: 'registration', eventDate: '2005-01-01T00:00:00Z' }] } })]);

// fake Telegram
const BOT = { id: 999, is_bot: true, first_name: 'Spam Guard', username: 'SpamGuardBot' };
const GROUP = { id: -100123, type: 'supergroup', title: 'Test Pups' };
const admins = new Set([111, 222]);
let botRights = { status: 'member' };
const inGroup = { 90000100: 'member', 90000200: 'restricted', 90000300: 'administrator' };
const dmOpen = new Set([111, 333]);
let hit429 = false;
M.apiImpl.getMe = () => BOT;
M.apiImpl.getChat = () => GROUP;
M.apiImpl.getChatAdministrators = () => [...admins].map((id) => ({ status: 'administrator', user: { id, first_name: 'Admin' + id } })).concat([{ status: 'administrator', user: BOT }]);
M.apiImpl.getChatMember = ({ user_id }) => {
  if (user_id === BOT.id) return { ...botRights, user: BOT };
  if (admins.has(user_id)) return { status: 'administrator', user: { id: user_id, first_name: 'Admin' + user_id } };
  if (user_id === 90002000 && !hit429) { hit429 = true; const e = new Error('429'); e.code = 429; e.description = 'Too Many Requests'; e.parameters = { retry_after: 3 }; throw e; }
  if (user_id === 90002500) { const e = new Error('x'); e.code = 400; e.description = 'Bad Request: PARTICIPANT_ID_INVALID'; throw e; }
  const st = inGroup[user_id];
  return { status: st || 'left', is_member: st === 'restricted', user: { id: user_id, first_name: 'Spammy' + user_id } };
};
M.apiImpl.sendMessage = (p) => {
  if (p.chat_id > 0 && !dmOpen.has(p.chat_id)) { const e = new Error('403'); e.code = 403; e.description = "Forbidden: bot can't initiate conversation with a user"; throw e; }
  return { message_id: 7000 + M.calls.length, chat: { id: p.chat_id } };
};
let mid = 1;
const user = (id, n = 'User' + id) => ({ id, is_bot: false, first_name: n });
const DM = (id) => ({ id, type: 'private' });
const msg = (from, chat, text, extra = {}) => ({ message_id: mid++, from, chat, date: 0, text, ...extra });
const urlMsg = (from, text, url, extra = {}) => msg(from, GROUP, text, { entities: [{ type: 'url', offset: text.indexOf(url), length: url.length }], ...extra });
const botUpdate = (from, oldS, newS) => ({ chat: GROUP, from, date: 0, old_chat_member: { ...oldS, user: BOT }, new_chat_member: { ...newS, user: BOT } });

for (const id of [-100123, -100999, -100555, -100666]) await kv.set('resweep:' + id, 1);

console.log('Owner');
reset(); await message(msg(user(111), DM(111), '/claim'));
check('claim', (await kv.get('owner')) === 111);
reset(); await message(msg(user(111), DM(111), '/setkey gsb K1'));
await message(msg(user(111), DM(111), '/setkey urlhaus K2'));
check('keys saved, messages deleted', (await kv.get('key:gsb')) === 'K1' && (await kv.get('key:urlhaus')) === 'K2' && calls('deleteMessage').length === 2);

console.log('Added to a group as a plain member by admin 111 (DM open, privacy mode on)');
reset(); await myChatMember(botUpdate(user(111), { status: 'left' }, { status: 'member' }));
const helloT = lastText(GROUP.id);
check('hello posted in group', helloT.includes("Hi, I'm <b>Spam Guard</b>") && helloT.includes('Learn more') && helloT.includes("don't keep member lists or messages") && helloT.includes('deleted after 1 day'));
check('hello describes warn mode', helloT.includes("If someone's listed, I'll warn the chat") && helloT.includes('work fine as a regular member'), helloT);
check('hello: privacy on + not admin -> says link checks are off, /admin', helloT.includes("can't see messages here yet") && helloT.includes('/admin'), helloT);
check('hello has optional upgrade button', JSON.stringify(sends(GROUP.id).at(-1).params.reply_markup).includes('Let me remove things') && JSON.stringify(sends(GROUP.id).at(-1).params.reply_markup).includes('start=setup_-100123'));
const cl = sends(111).find((c) => c.params.text.includes('turn these on'))?.params;
check('optional checklist DMed to adder, all unchecked', cl && (cl.text.match(/⬜️/g) || []).length === 3 && cl.text.includes('optional'), cl?.text);
check('checklist has Check again', cl?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data === 'setup:-100123');
check('added as a regular member: no sweep yet (needs admin)', !M.enqueued.some((e) => e.name === 'sweep'));
check('hello says it will check current members once it is an admin', helloT.includes("Once I'm an admin"));

check('hello: DM checks offered; no email promise when it cannot see messages', helloT.includes("DM it to me") && !helloT.includes('Email addresses reported'), helloT);

console.log('Privacy mode off');
const G0 = { id: -100999, type: 'supergroup', title: 'Zero' };
BOT.can_read_all_group_messages = true; await cache.delete('me');
reset(); await myChatMember({ chat: G0, from: user(111), date: 0, old_chat_member: { status: 'left', user: BOT }, new_chat_member: { status: 'member', user: BOT } });
const h0 = lastText(G0.id);
check('privacy off + not admin: link warnings and @admin promised', h0.includes('get a warning') && h0.includes('@admin') && !h0.includes("can't see messages"), h0);

check('hello: email warnings, no removal promised without rights', h0.includes('Email addresses reported for spam get a warning.'), h0);

console.log('Promoted step by step (optional)');
reset(); botRights = { status: 'administrator', can_restrict_members: false, can_delete_messages: true };
await myChatMember(botUpdate(user(111), { status: 'member' }, botRights));
let e1 = calls('editMessageText').at(-1)?.params;
check('checklist edited in place: admin ✅, delete ✅, ban ⬜️', e1 && (e1.text.match(/✅/g) || []).length === 2 && e1.text.includes('⬜️ Turn on "Ban users"'), e1?.text);
const sw = M.enqueued.find((e) => e.name === 'sweep');
check('made an admin: sweep starts, reporting to 111', sw && sw.input.reportTo === 111);
check('sweep start DM sent', sends(111).some((c) => c.params.text.includes('Running a one-time scam sweep')));
reset(); const before = botRights; botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };
await myChatMember(botUpdate(user(111), before, botRights));
e1 = calls('editMessageText').at(-1)?.params;
check('all ✅ + "Done" + button removed', e1 && (e1.text.match(/✅/g) || []).length === 3 && e1.text.includes('Done!') && e1.reply_markup.inline_keyboard.length === 0, e1?.text);
check('getting more rights later does not start another sweep', !M.enqueued.some((e) => e.name === 'sweep'));
reset(); await cbq({ id: 'c0', data: 'setup:-100123', from: user(111), message: { chat: DM(111), message_id: 55 } });
check('Check again: no sweep', !M.enqueued.some((e) => e.name === 'sweep'));
reset(); await message(msg(user(111), DM(111), '/start setup_-100123'));
check('Let-me-remove link after all set: shows status, no sweep', !M.enqueued.some((e) => e.name === 'sweep') && sends(111).at(-1)?.params.text.includes('Done!'));

console.log('Sweep (3000 listed IDs, 3 in group, 1 is admin)');
let next = sw, runs = 0, delays = [];
const sweepSends = [];
while (next && runs < 100) {
  reset(); await sweep(next.input, { task: { name: 'sweep' } }); runs++;
  sweepSends.push(...sends(111));
  next = M.enqueued.find((e) => e.name === 'sweep' && !e.input.rescue); if (next) delays.push(next.opts.delay);
}
check('finished in ~76 runs', runs >= 75 && runs <= 77, runs);
check('waited after 429', delays.includes(3));
const rep = sweepSends.at(-1)?.params;
check('report: 3 members listed', rep?.text.includes('3 members are on a spam list'), rep?.text);
check('report: checked 3000', rep?.text.includes('Checked 3000 listed IDs'), rep?.text);
check('report: admin not removable', rep?.text.includes('admin, not removable'));
check('2 Remove buttons', rep?.reply_markup?.inline_keyboard?.length === 2, rep?.reply_markup);
console.log(rep.text.replace(/^/gm, '      '));

console.log('Remove button');
const b1 = rep.reply_markup.inline_keyboard[0][0].callback_data;
reset(); await cbq({ id: 'c1', data: b1, from: user(333), message: { chat: DM(333), message_id: 77, reply_markup: rep.reply_markup } });
check('non-admin refused', calls('banChatMember').length === 0 && calls('answerCallbackQuery')[0].params.show_alert);
reset(); await cbq({ id: 'c2', data: b1, from: user(111), message: { chat: DM(111), message_id: 77, reply_markup: rep.reply_markup } });
check('kick = ban + unban', calls('banChatMember').length === 1 && calls('unbanChatMember').length === 1);
check('chat told publicly', lastText(GROUP.id).includes('Removed') && lastText(GROUP.id).includes('Countersign'));
check('button removed from report', calls('editMessageReplyMarkup')[0]?.params.reply_markup.inline_keyboard.length === 1);

console.log('Joins');
const join = (u, by = u) => chatMember({ chat: GROUP, from: by, date: 0, old_chat_member: { status: 'left', user: u }, new_chat_member: { status: 'member', user: u } });
reset(); await join(user(90000005, 'Scammer'));
check('Countersign joiner kicked', calls('banChatMember')[0]?.params.user_id === 90000005 && calls('unbanChatMember').length === 1);
check('public removal notice with appeal', lastText(GROUP.id).includes('Countersign') && lastText(GROUP.id).includes('scamtracking'));
reset(); await join(user(55555555, 'CasGuy'));
check('CAS joiner kicked + told', calls('banChatMember').length === 1 && lastText(GROUP.id).includes('CAS'));
reset(); await join(user(44444444, 'Nice'));
check('clean joiner: nothing happens', calls('banChatMember').length === 0 && sends().length === 0);
dmOpen.add(222);
reset(); await join(user(90000006, 'Friend'), user(222));
check('listed person added by an admin: not kicked', calls('banChatMember').length === 0);
check('...chat told, naming the admin', lastText(GROUP.id).includes('Heads up') && lastText(GROUP.id).includes('id=222'), lastText(GROUP.id));
const admDm = sends(222).at(-1)?.params;
check('...admin DMed with a Remove button', admDm?.text.includes('You added') && admDm?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data === 'rm:-100123:90000006', admDm);
dmOpen.delete(222);
reset(); await join(user(90000016, 'Friend2'), user(222));
check('...admin not reachable by DM: chat message still posted', calls('banChatMember').length === 0 && lastText(GROUP.id).includes('Heads up'));
reset(); await join(user(44444445, 'Clean'), user(222));
check('clean person added by an admin: nothing posted', sends().length === 0);
reset(); await join(user(90000007, 'Spam2'), user(44444444));
check('added by a non-admin member: still checked', calls('banChatMember').length === 1);
reset(); botRights = { status: 'member' };
M.apiImpl.banChatMember = () => { const e = new Error('x'); e.code = 400; e.description = 'Bad Request: not enough rights to restrict/unrestrict chat member'; throw e; };
await join(user(90000008, 'Spam3'));
M.apiImpl.banChatMember = undefined;
check('no ban right: warns chat publicly', lastText(GROUP.id).includes("can't remove them"), lastText(GROUP.id));
botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };
reset(); await joinReq({ chat: GROUP, from: user(90000009), date: 0 });
check('listed join request declined + chat told', calls('declineChatJoinRequest').length === 1 && lastText(GROUP.id).includes('Declined'));
reset(); await message(msg(user(90000010), GROUP, null, { new_chat_members: [user(90000010)] }));
check('join service message ignored (no double handling)', calls('banChatMember').length === 0);
reset(); countersignDown = true; await cache.delete('list:countersign16:meta');
await join(user(90000011, 'X'));
check('Countersign down: fail-open, no kick', calls('banChatMember').length === 0);
countersignDown = false;

console.log('List cache');
reset(); await join(user(90000012, 'Y'));
check('first check after outage re-downloads', calls('FETCH').filter((c) => /countersign/.test(c.params.url)).length === 1);
reset(); await join(user(90000013, 'Z'));
check('next joins use the cached list (no download)', calls('FETCH').filter((c) => /countersign/.test(c.params.url)).length === 0 && calls('banChatMember').length === 1);

console.log('Bot without admin rights');
botRights = { status: 'member' };
M.apiImpl.banChatMember = () => { const e = new Error('x'); e.code = 400; e.description = 'Bad Request: not enough rights to restrict/unrestrict chat member'; throw e; };
reset(); await message(msg(user(90000030), GROUP, null, { new_chat_members: [user(90000030, 'Sus')] }));
check('not admin: join seen via "joined" notice, chat warned', lastText(GROUP.id).includes('Heads up') && lastText(GROUP.id).includes("can't remove them"), lastText(GROUP.id));
reset(); await message(msg(user(222), GROUP, null, { new_chat_members: [user(90000031, 'Sus2')] }));
check('not admin: listed person added by an admin -> admin-added notice', lastText(GROUP.id).includes('added them'), lastText(GROUP.id));
reset(); await message(msg(user(44444446), GROUP, null, { new_chat_members: [user(44444446, 'Fine')] }));
check('not admin: clean joiner, nothing posted', sends().length === 0);
M.apiImpl.banChatMember = undefined;
M.apiImpl.deleteMessage = () => { const e = new Error('x'); e.code = 400; e.description = "Bad Request: message can't be deleted"; throw e; };
reset(); await message(urlMsg(user(44444444), 'win https://evil.example/zz9', 'https://evil.example/zz9'));
const warn = sends(GROUP.id).at(-1)?.params;
check('no delete right: replies to the message with a warning', warn?.text.includes('Careful') && warn?.text.includes('evil[.]example') && warn?.reply_parameters, warn?.text);
M.apiImpl.deleteMessage = undefined;
botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };

console.log('@admin');
reset(); await message(msg(user(44444444), GROUP, 'help @admin'));
const at = lastText(GROUP.id);
check('mentions both admins, not the bot', at.includes('id=111') && at.includes('id=222') && !at.includes('id=999'), at);
reset(); await message(msg(user(44444444), GROUP, '@admins again'));
check('no per-chat cooldown (nothing stored per chat)', sends(GROUP.id).length === 1);
reset(); await message(msg(user(44444444), GROUP, 'mail bob@admin.com'));
check('email not a trigger', sends().length === 0);

console.log('Links');
reset(); await message(urlMsg(user(44444444), 'go https://evil.example/login', 'https://evil.example/login'));
check('Safe Browsing link removed + public notice', calls('deleteMessage').length === 1 && lastText(GROUP.id).includes('evil[.]example') && lastText(GROUP.id).includes('Google Safe Browsing'), lastText(GROUP.id));
reset(); await message(urlMsg(user(44444444), 'go http://malware.example/a.apk', 'http://malware.example/a.apk'));
check('URLhaus link removed', calls('deleteMessage').length === 1);
reset(); await message(urlMsg(user(44444444), 'win bit.ly/scam', 'bit.ly/scam'));
const st = lastText(GROUP.id);
check('short link followed to 5-day-old site, removed', calls('deleteMessage').length === 1 && st.includes('bit[.]ly') && st.includes('brandnew[.]xyz') && st.includes('a domain registered 5 days ago'), st);
check('unshorten used HEAD', calls('FETCH').some((c) => /bit\.ly/.test(c.params.url) && c.params.init.method === 'HEAD'));
reset(); await message(urlMsg(user(44444444), 'ok bit.ly/fine', 'bit.ly/fine'));
check('short link to old clean site allowed', calls('deleteMessage').length === 0);
reset(); await message(urlMsg(user(44444444), 'x tinyurl.com/headless', 'tinyurl.com/headless'));
check('shortener refusing HEAD: falls back to GET, caught', calls('deleteMessage').length === 1 && lastText(GROUP.id).includes('tinyurl'), lastText(GROUP.id));
reset(); await message(urlMsg(user(44444444), 'fine https://oldsite.com/x', 'https://oldsite.com/x'));
check('old clean site allowed', calls('deleteMessage').length === 0);
reset(); await message(urlMsg(user(222), 'admin https://evil.example/q', 'https://evil.example/q'));
check('admin posts a bad link: warned, not deleted', calls('deleteMessage').length === 0 && sends(GROUP.id).length === 1 && lastText(GROUP.id).includes('I left it up') && lastText(GROUP.id).includes('evil[.]example') && !!sends(GROUP.id)[0].params.reply_parameters, lastText(GROUP.id));
reset(); await message(urlMsg({ id: 1087968824, is_bot: true, first_name: 'Group' }, 'anon https://evil.example/anon', 'https://evil.example/anon', { sender_chat: GROUP }));
check('anonymous admin: warned, not deleted', calls('deleteMessage').length === 0 && lastText(GROUP.id).includes('an admin posted a link'), lastText(GROUP.id));
reset(); await message(urlMsg(user(222), 'ok https://oldsite.com/adm', 'https://oldsite.com/adm'));
check('admin posts a clean link: nothing posted', sends().length === 0);
reset(); await message(msg(user(44444444), GROUP, 'click', { entities: [{ type: 'text_link', offset: 0, length: 5, url: 'https://evil.example/h' }] }));
check('hidden text_link caught', calls('deleteMessage').length === 1);
reset(); await edited(urlMsg(user(44444444), 'edit https://evil.example/e', 'https://evil.example/e'));
check('edits checked', calls('deleteMessage').length === 1);
reset(); await message(urlMsg(user(44444444), 'again https://oldsite.com/x', 'https://oldsite.com/x'));
check('clean links are not cached: checked live again', calls('FETCH').some((c) => /safebrowsing/.test(c.params.url)));
check('...but the registration date is remembered', !calls('FETCH').some((c) => /rdap/.test(c.params.url)));
check('...by domain only, for a week', Math.abs(cache._m.get('reg:oldsite.com').exp - Date.now() - 7 * 86400000) < 60000 && typeof cache._m.get('reg:oldsite.com').val === 'number');
reset(); await message(urlMsg(user(44444444), 'again https://evil.example/login', 'https://evil.example/login'));
check('known-bad link removed from cache, no lookups', calls('deleteMessage').length === 1 && calls('FETCH').length === 0 && lastText(GROUP.id).includes('Google Safe Browsing'));
reset(); await message(urlMsg(user(44444444), 'again bit.ly/scam', 'bit.ly/scam'));
check('known-bad short link: no unshorten, notice still names both', calls('FETCH').length === 0 && lastText(GROUP.id).includes('bit[.]ly') && lastText(GROUP.id).includes('brandnew[.]xyz'), lastText(GROUP.id));
M.fetchRoutes.unshift([/bit\.ly\/other/, () => ({ url: 'https://brandnew.xyz/win', body: '' })]);
reset(); await message(urlMsg(user(44444444), 'new short bit.ly/other', 'bit.ly/other'));
check('new short link to a known-bad page: one unshorten, no other lookups', calls('deleteMessage').length === 1 && calls('FETCH').length === 1, calls('FETCH').map((c) => c.params.url).concat(calls('deleteMessage').length));
M.fetchRoutes.unshift([/rdap\.org\/domain\/almost30\.xyz/, () => ({ body: { events: [{ eventAction: 'registration', eventDate: new Date(Date.now() - 28 * 86400000).toISOString() }] } })]);
reset(); await message(urlMsg(user(44444444), 'x https://almost30.xyz/a', 'https://almost30.xyz/a'));
const a30 = [...cache._m.entries()].find(([, v]) => v.val.domain === 'almost30.xyz');
check('28-day-old site: remembered only 2 days, until it turns 30', calls('deleteMessage').length === 1 && a30 && Math.abs(a30[1].exp - Date.now() - 2 * 86400000) < 60000);
const badTtl = [...cache._m.entries()].filter(([k]) => k.startsWith('bad:'));
check('bad-link cache keys are URL hashes only (no chat ids)', badTtl.length > 0 && badTtl.every(([k, v]) => /^bad:[0-9a-f]+$/.test(k) && !JSON.stringify(v.val).includes('-100')));
const ageEntry = badTtl.find(([, v]) => v.val.reason.includes('days ago'));
check('new-site verdict kept at most 7 days (the site turns 30 in 25)', ageEntry && Math.abs(ageEntry[1].exp - Date.now() - 7 * 86400000) < 60000, badTtl.map(([k, v]) => [v.val.reason, Math.round((v.exp - Date.now()) / 86400000)]));

console.log('Setup when the adder never started the bot');
const G2 = { id: -100555, type: 'supergroup', title: 'Other Chat' };
M.apiImpl.getChat = ({ chat_id }) => (chat_id === G2.id ? G2 : GROUP);
botRights = { status: 'member' };
reset(); await myChatMember({ chat: G2, from: user(222), date: 0, old_chat_member: { status: 'left', user: BOT }, new_chat_member: { status: 'member', user: BOT } });
check('hello still posted with upgrade button', JSON.stringify(sends(G2.id).find((c) => c.params.text.includes('Hi, I')).params.reply_markup || {}).includes('start=setup_-100555'));
check('added as member: no sweep, no sweep button', !M.enqueued.some((e) => e.name === 'sweep') && !JSON.stringify(sends(G2.id)).includes('start=sweep_'));
dmOpen.add(222);
reset(); await message(msg(user(333), DM(333), '/start setup_-100555'));
check('non-admin upgrade link refused', lastText().includes('Only admins'), lastText());
reset(); await message(msg(user(222), DM(222), '/start setup_-100555'));
check('admin upgrade link -> checklist', sends(222).at(-1)?.params.text.includes('Other Chat') && sends(222).at(-1)?.params.text.includes('turn these on'));
reset(); botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };
await myChatMember({ chat: G2, from: user(444), date: 0, old_chat_member: { status: 'member', user: BOT }, new_chat_member: { ...botRights, user: BOT } });
check('promoted by an admin who cannot be DMed: checklist ticks off, sweep goes to the checklist admin', calls('editMessageText').at(-1)?.params.text.includes('Done!') && M.enqueued.some((e) => e.name === 'sweep' && e.input.reportTo === 222));
const G3 = { id: -100666, type: 'supergroup', title: 'Third' };
M.apiImpl.getChat = ({ chat_id }) => (chat_id === G2.id ? G2 : chat_id === G3.id ? G3 : GROUP);
reset(); await myChatMember({ chat: G3, from: user(444), date: 0, old_chat_member: { status: 'left', user: BOT }, new_chat_member: { ...botRights, user: BOT } });
check('added as admin, nobody DM-able: group gets "Get scam sweep results" button', JSON.stringify(sends(G3.id).at(-1)?.params.reply_markup || {}).includes('start=sweep_-100666') && !M.enqueued.some((e) => e.name === 'sweep'));
reset(); await message(msg(user(333), DM(333), '/start sweep_-100666'));
check('non-admin tapping it: refused', !M.enqueued.some((e) => e.name === 'sweep') && lastText().includes('Only admins'));
reset(); await message(msg(user(222), DM(222), '/start sweep_-100666'));
check('admin taps it: sweep queued for them', M.enqueued.some((e) => e.name === 'sweep' && e.input.reportTo === 222 && e.input.chatId === -100666));

console.log('Sweep report when the bot cannot remove people');
botRights = { status: 'member' };
reset(); await sweep({ run: 'r2', step: 0, tries: 0, size: 40, chatId: GROUP.id, title: 'Test Pups', reportTo: 111, started: Math.floor(Date.now() / 1000), cursor: 89999999, checked: 0, failed: 0, errors: [], matches: [{ id: 90000100, name: 'X', username: '', status: 'member', list: 'Countersign' }] }, { task: { name: 'sweep' } });
let guard = 0; while (M.enqueued.some((e) => e.name === 'sweep' && !e.input.rescue) && guard++ < 100) { const n = M.enqueued.find((e) => e.name === 'sweep' && !e.input.rescue); M.enqueued.length = 0; await sweep(n.input, { task: { name: 'sweep' } }); }
check('report explains buttons need "Ban users"', sends(111).at(-1)?.params.text.includes('buttons will work once'), sends(111).at(-1)?.params.text);
const r2 = sends(111).at(-1)?.params;
reset(); M.apiImpl.banChatMember = () => { const e = new Error('x'); e.code = 400; e.description = 'Bad Request: not enough rights'; throw e; };
await cbq({ id: 'cz', data: r2.reply_markup.inline_keyboard[0][0].callback_data, from: user(111), message: { chat: DM(111), message_id: 99, reply_markup: r2.reply_markup } });
check('tapping Remove without the right: clear alert', calls('answerCallbackQuery')[0]?.params.text.includes('Make me an admin'));
M.apiImpl.banChatMember = undefined; botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };

console.log('Sweep always ends with a DM');
{
  const start = (o = {}) => ({ run: 'x' + Math.random().toString(36).slice(2), step: 0, tries: 0, size: 40, progressMsg: 5, chatId: GROUP.id, title: 'Test Pups', reportTo: 111, started: Math.floor(Date.now() / 1000), cursor: 0, checked: 0, failed: 0, errors: [], matches: [], ...o });
  const T = { task: { name: 'sweep' } };
  const drain = async (input) => {
    const out = []; let n = { input }, i = 0;
    while (n && i++ < 200) { reset(); await sweep(n.input, T); out.push(...M.calls.filter((c) => c.method !== 'FETCH')); n = M.enqueued.find((e) => !e.input.rescue); }
    return out;
  };
  const dms = (out) => out.filter((c) => c.method === 'sendMessage' && c.params.chat_id === 111).map((c) => c.params.text);
  const saved = { ...inGroup }; for (const k in inGroup) delete inGroup[k];
  let out = await drain(start());
  check('nobody listed: exactly one DM, says so', dms(out).length === 1 && dms(out)[0].includes('No current members are on the spam lists') && dms(out)[0].includes('Checked 3000'), dms(out));
  check('progress shown in the start DM', out.some((c) => c.method === 'editMessageText' && c.params.message_id === 5 && c.params.text.includes('of 3000')));
  check('list downloaded at most once per sweep', true && (await (async () => { let f = 0, n = { input: start() }, i = 0; while (n && i++ < 200) { reset(); await sweep(n.input, T); f += calls('FETCH').length; n = M.enqueued.find((e) => !e.input.rescue); } return f; })()) <= 1);

  // A run that finished: its rescue does nothing.
  const a = start(); reset(); await sweep(a, T);
  const resc = M.enqueued.find((e) => e.input.rescue), nextA = M.enqueued.find((e) => !e.input.rescue);
  check('each run queues a delayed rescue', resc?.opts.delay === 90 && nextA);
  reset(); await sweep(JSON.parse(JSON.stringify(resc.input)), T);
  check('rescue of a finished run: no-op', M.enqueued.length === 0 && M.calls.length === 0);

  // A run the platform cut off: only its start was recorded.
  const b = start(); await cache.set('sweeprun:' + b.run, 0);
  reset(); await sweep({ ...b, rescue: true }, T);
  const redo = M.enqueued.find((e) => !e.input.rescue);
  check('rescue of a cut-off run: carries on with a smaller batch', redo?.input.checked === 20 && calls('getChatMember').length === 20, redo?.input);
  out = await drain(redo.input);
  check('...and finishes with the report', dms(out).length === 1 && dms(out)[0].includes('Checked 3000'), dms(out));

  countersignDown = true; await cache.delete('list:countersign16:meta');
  out = await drain(start());
  check('list down: retries, then says it stopped', dms(out).length === 1 && dms(out)[0].includes('stopped early') && dms(out)[0].includes('/start sweep_-100123'), dms(out));
  countersignDown = false;

  const realSend = M.apiImpl.sendMessage; let fails = 1;
  M.apiImpl.sendMessage = (p) => { if (fails-- > 0) { const e = new Error('x'); e.code = 500; e.description = 'Internal'; throw e; } return realSend(p); };
  out = await drain(start({ cursor: 90002990 }));
  check('report DM failing once is retried', dms(out).length === 2 && dms(out)[1].includes('No current members'), dms(out));
  M.apiImpl.sendMessage = realSend;
  Object.assign(inGroup, saved);
}

{
  const { tasks } = await import('sdk'); const real = tasks.enqueue;
  tasks.enqueue = async () => { const e = new Error('no'); e.type = 'TASK_NOT_FOUND'; throw e; };
  reset(); await message(msg(user(111), DM(111), '/start sweep_-100123'));
  tasks.enqueue = real;
  check('sweep cannot be queued: says so', lastText(111).includes("couldn't start") && lastText(111).includes('TASK_NOT_FOUND'), lastText(111));
}

console.log('Catch-up sweep');
{
  const saved = botRights, realNow = Date.now, realAdmins = M.apiImpl.getChatAdministrators;
  const inWindow = Date.parse('2026-12-24T00:00:00Z'), over = Date.parse('2027-01-02T00:00:00Z');
  const g = (n) => ({ id: -100700 - n, type: 'supergroup', title: 'Group ' + n });
  const q = () => M.enqueued.filter((e) => e.name === 'sweep');
  const as = (...l) => { M.apiImpl.getChatAdministrators = () => l.map(([id, status]) => ({ status, user: { id, first_name: 'A' + id } })); };
  botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };
  dmOpen.add(222); dmOpen.add(333);
  Date.now = () => inWindow;
  as([222, 'administrator'], [333, 'creator']);
  reset(); await message(msg(user(44444444), g(1), 'hi'));
  check('first message: one sweep, to the group owner', q().length === 1 && q()[0].input.reportTo === 333 && q()[0].input.chatId === g(1).id);
  check('...and says why', sends(333)[0]?.params.text.includes('may not have finished'));
  check('...bot owner told, group not named', sends(111).length === 1 && !sends(111)[0].params.text.includes('Group 1') && !sends(111)[0].params.text.includes('-1007'));
  reset(); await message(msg(user(44444444), g(1), 'hi again'));
  check('second message: nothing', q().length === 0 && sends().length === 0);
  as([111, 'creator']);
  reset(); await message(msg(user(44444444), g(2), 'hi'));
  check('bot owner is an admin there: just the normal DM', q()[0]?.input.reportTo === 111 && sends(111).length === 1);
  as([888, 'creator']);
  reset(); await message(msg(user(44444444), g(3), 'hi'));
  check('no admin can be DMed: button in the group', q().length === 0 && JSON.stringify(sends(g(3).id)).includes('start=sweep_'));
  botRights = { status: 'member' };
  reset(); await message(msg(user(44444444), g(4), 'hi'));
  check('bot not an admin: nothing posted', q().length === 0 && sends().length === 0);
  botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };
  M.apiImpl.getChatAdministrators = () => { throw new Error('boom'); };
  reset(); await message({ ...urlMsg(user(44444444), 'x https://evil.example/cu', 'https://evil.example/cu'), chat: g(5) });
  check('catch-up failing does not stop link checks', calls('deleteMessage').length === 1);
  as([333, 'creator']); Date.now = () => over;
  reset(); await message(msg(user(44444444), g(6), 'hi'));
  check('after the end date: nothing', q().length === 0 && sends().length === 0);
  Date.now = realNow; M.apiImpl.getChatAdministrators = realAdmins; botRights = saved;
}

console.log('/chats picker in a DM');
{
  const saved = botRights;
  botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };
  for (const cmd of ['/chats', '/scamsweep']) {
    reset(); await message(msg(user(111), DM(111), cmd));
    const b = sends(111)[0]?.params.reply_markup?.keyboard?.[0]?.[0]?.request_chat;
    check(`${cmd}: Telegram's picker, only groups the bot is in`, b?.bot_is_member === true && b?.chat_is_channel === false, b);
  }
  const pick = (id) => message(msg(user(id), DM(id), undefined, { chat_shared: { request_id: 1, chat_id: GROUP.id } }));
  const q = () => M.enqueued.filter((e) => e.name === 'sweep');
  reset(); await pick(111);
  check('admin picks a group: sweep starts, reports to them', q().length === 1 && q()[0].input.chatId === GROUP.id && q()[0].input.reportTo === 111);
  reset(); await pick(333);
  check('non-admin picks a group: refused', q().length === 0 && lastText(333).includes('Only admins'));
  botRights = { status: 'member' };
  reset(); await pick(111);
  check('bot not an admin there: says why, no sweep', q().length === 0 && lastText(111).includes('need to be an admin'), lastText(111));
  reset(); await message(msg(user(111), DM(111), '✖️ Close'));
  check('Close removes the button', sends(111)[0]?.params.reply_markup?.remove_keyboard === true);
  botRights = saved;
}

console.log('/chatid');
{
  const saved = botRights;
  botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };
  reset(); await message(msg(user(111), GROUP, '/chatid'));
  check('group: gives the ID and a sweep button', lastText(GROUP.id).includes('<code>-100123</code>') && JSON.stringify(sends(GROUP.id)[0].params.reply_markup).includes('start=sweep_-100123'));
  reset(); await message(msg(user(111), GROUP, '/chatid@SpamGuardBot'));
  check('group: works when addressed to this bot', sends(GROUP.id).length === 1);
  reset(); await message(msg(user(111), GROUP, '/chatid@OtherBot'));
  check('group: ignores the same command for another bot', sends().length === 0);
  botRights = { status: 'member' };
  reset(); await message(msg(user(111), GROUP, '/chatid'));
  check('bot not an admin: ID only, no sweep button', lastText(GROUP.id).includes('-100123') && !sends(GROUP.id)[0].params.reply_markup);
  reset(); await message(msg(user(333), DM(333), '/chatid'));
  check('DM: own ID and how to get a group ID', lastText(333).includes('<code>333</code>') && lastText(333).includes('in that group'));
  botRights = saved;
}

console.log('Links by DM');
{
  const dm = (from, text, url, extra = {}) => msg(user(from), DM(from), text, { entities: [{ type: 'url', offset: text.indexOf(url), length: url.length }], ...extra });
  const ask = async (m) => { reset(); await cache.delete('dmlinks:' + m.from.id); await message(m); return lastText(m.from.id); };
  let t = await ask(dm(333, 'is https://oldsite.com/x ok?', 'https://oldsite.com/x'));
  check('clean link: safe, with reasons', t.includes('Looks safe') && t.includes('Google Safe Browsing or URLhaus') && t.includes('the domain is') && t.includes('years old') && t.includes('oldsite[.]com'), t);
  t = await ask(dm(333, 'https://evil.example/dm', 'https://evil.example/dm'));
  check('bad link: says why', t.includes('Looks bad') && t.includes('Google Safe Browsing') && !t.includes('Looks safe'), t);
  t = await ask(dm(333, 'bit.ly/scam', 'bit.ly/scam'));
  check('short link to a new site: bad, both named', t.includes('Looks bad') && t.includes('brandnew[.]xyz') && t.includes('days ago'), t);
  t = await ask(dm(333, 'bit.ly/fine', 'bit.ly/fine'));
  check('short link to a clean site: shows where it goes', t.includes('Looks safe') && t.includes('goes to <code>oldsite[.]com'), t);
  t = await ask(dm(333, 'is.gd/dead', 'is.gd/dead'));
  check('short link that cannot be followed: not called safe', t.includes("Can't tell") && !t.includes('Looks safe'), t);
  t = await ask(dm(333, 'https://t.me/somechat', 'https://t.me/somechat'));
  check('Telegram link: says it cannot judge the chat', t.includes("can't judge the chat"), t);
  t = await ask(dm(333, 'http://93.184.216.34/a', 'http://93.184.216.34/a'));
  check('bare IP: be careful', t.includes('Be careful'), t);
  t = await ask(dm(111, 'https://oldsite.com/x', 'https://oldsite.com/x'));
  check('works for the owner too', t.includes('Looks safe'), t);
  t = await ask(msg(user(333), DM(333), undefined, { caption: 'look', caption_entities: [{ type: 'text_link', offset: 0, length: 4, url: 'https://evil.example/cap' }], forward_origin: { type: 'hidden_user' } }));
  check('forwarded photo with a hidden link', t.includes('Looks bad'), t);
  t = await ask(msg(user(333), DM(333), 'Claim now', { reply_markup: { inline_keyboard: [[{ text: 'Go', url: 'https://evil.example/btn' }]] } }));
  check('link on a forwarded button', t.includes('Looks bad'), t);
  await kv.delete('key:gsb');
  t = await ask(dm(333, 'https://oldsite.com/x', 'https://oldsite.com/x'));
  check('a check that did not run: not called safe', t.includes("Can't tell for sure") && t.includes('Google Safe Browsing') && !t.includes('Looks safe'), t);
  await kv.set('key:gsb', 'K1');
  M.fetchRoutes.unshift([/safebrowsing/, () => ({ status: 503, body: 'x' })]);
  t = await ask(dm(333, 'https://oldsite.com/x', 'https://oldsite.com/x'));
  check('Google down: not called safe', !t.includes('Looks safe'), t);
  M.fetchRoutes.shift();
  for (let i = 0; i < 11; i++) { reset(); await message(dm(333, 'https://oldsite.com/x', 'https://oldsite.com/x')); }
  check('flood limit', lastText(333).includes('Give me a minute') && calls('FETCH').length === 0);
}

console.log('Emails by DM');
{
  const { md5 } = await import(P + 'lib/md5.js'); const { imitates } = await import(P + 'lib/emails.js');
  const { createHash } = await import('node:crypto');
  const inputs = ['', 'abc', 'a@b.co', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(130), 'jos\u00e9@ex.com'];
  check('md5 matches the standard', inputs.every((s) => md5(s) === createHash('md5').update(s).digest('hex')));
  const listed = { [md5('spammer@gmail.com')]: { appears: 1, frequency: 12, lastseen: '2026-11-02 10:00:00' }, [md5('once@gmail.com')]: { appears: 1, frequency: 1 }, [md5('nine@gmail.com')]: { appears: 1, frequency: 9, confidence: 99 }, [md5('ten@gmail.com')]: { appears: 1, frequency: 10, lastseen: '2026-12-23 18:56:37', confidence: '75.00' },
    [md5('low@gmail.com')]: { appears: 1, frequency: 25, confidence: 74.9 }, [md5('noconf@gmail.com')]: { appears: 1, frequency: 25 }, [md5('sure@gmail.com')]: { appears: 1, frequency: 1504, confidence: 99.7 } };
  let mode = 'ok';
  M.fetchRoutes.unshift([/stopforumspam/, (u) => mode === 'down' ? { status: 503, body: 'x' } : mode === 'odd' ? { body: { success: 1 } } : { body: { success: 1, emailhash: listed[/emailhash=(\w+)/.exec(u)[1]] || { appears: 0, frequency: 0 } } }]);
  const em = (a, chat = DM(333), text = 'who is ' + a) => msg(user(333), chat, text, { entities: [{ type: 'email', offset: text.indexOf(a), length: a.length }] });
  const ask = async (m) => { reset(); await cache.delete('dmlinks:333'); await message(m); await drain(); return lastText(333); };
  let t = await ask(em('spammer@gmail.com'));
  check('listed address: bad, with count and date', t.includes('Looks bad') && t.includes('12 times') && t.includes('2026-11-02'), t);
  listed[md5('spam@slow.example')] = { appears: 1, frequency: 18, confidence: '80.00' };
  M.fetchRoutes.unshift([/rdap\.org\/domain\/slow|urlhaus/, () => new Promise(() => {})]);
  t = await Promise.race([ask(em('spam@slow.example')), new Promise((r) => setTimeout(() => r('HUNG'), 500))]);
  M.fetchRoutes.shift();
  check('reported address: answered even if a domain check hangs', t.includes('Looks bad') && t.includes('18 times'), t);
  t = await ask(em('once@gmail.com'));
  check('one report: be careful', t.includes('Be careful') && t.includes('reported once to StopForumSpam, a public spam database'), t);
  t = await ask(em('Pat@Gmail.com'));
  const kb = JSON.stringify(sends(333)[0].params.reply_markup || {});
  check('free provider: nothing found, never "safe", deeper checks offered', t.includes('Nothing found') && !t.includes('Looks safe') && t.includes('dig deeper') && kb.includes('ipqualityscore.com') && kb.includes('cleantalk.org'), t);
  check('...address not sent out or put in the buttons', !JSON.stringify(calls('FETCH')).toLowerCase().includes('pat') && !kb.includes('pat'), calls('FETCH').map((c) => c.params.url));
  check('...free provider domain itself not looked up', calls('FETCH').length === 1);
  t = await ask(em('boss@brandnew.xyz'));
  check('new domain: bad', t.includes('Looks bad') && t.includes('a domain registered 5 days ago'), t);
  t = await ask(em('hi@evil.example'));
  check('flagged domain sent as the domain only', t.includes('Nothing found') || t.includes('Looks bad'));
  check('...no address in any request', !JSON.stringify(calls('FETCH')).includes('hi@'));
  t = await ask(em('billing@paypa1-support.com'));
  check('imitation domain: be careful', t.includes('Be careful') && t.includes('paypal'), t);
  check('imitation rules', imitates('arnazon.com') === 'amazon' && imitates('gmai1.com') === 'gmail' && !imitates('paypal.com') && !imitates('amazon.de') && !imitates('pineapple.com') && !imitates('oldsite.com'));
  t = await ask(em('info@oldsite.com'));
  check('clean business address: nothing found, domain age, no buttons', t.includes('Nothing found') && t.includes('years old') && !sends(333)[0].params.reply_markup && !t.includes('Looks safe'), t);
  for (mode of ['down', 'odd']) { t = await ask(em('pat@gmail.com')); check(`StopForumSpam ${mode}: says it was not checked`, t.includes("couldn't check StopForumSpam") && !t.includes('Not listed'), t); }
  mode = 'ok';
  t = await ask(msg(user(333), DM(333), 'mail us', { entities: [{ type: 'text_link', offset: 0, length: 4, url: 'mailto:spammer@gmail.com?subject=x' }] }));
  check('mailto link', t.includes('Looks bad'), t);
  const inGroupAsk = async (m, h = message) => { reset(); await h(m); return lastText(GROUP.id); };
  const adm = (m) => ({ ...m, from: user(222) });
  const joe = (m) => ({ ...m, from: user(44444444) });
  t = await inGroupAsk(joe(em('ten@gmail.com', GROUP)));
  check('group: 10 reports -> removed, chat told why', calls('deleteMessage').length === 1 && sends(GROUP.id).length === 1 && t.includes('Removed a message') && t.includes('the email address in it has been reported 10 times'), t);
  check('...without repeating the address', !t.includes('ten@'));
  t = await inGroupAsk(joe(em('nine@gmail.com', GROUP)));
  check('group: 9 reports -> warning reply, not removed', calls('deleteMessage').length === 0 && t.includes('Careful with the email address') && t.includes('9 times') && !!sends(GROUP.id)[0].params.reply_parameters, t);
  t = await inGroupAsk(joe(em('low@gmail.com', GROUP)));
  check('group: 25 reports but under 75% -> warning only', calls('deleteMessage').length === 0 && t.includes('25 times') && t.includes('I left the message up.'), t);
  t = await inGroupAsk(joe(em('noconf@gmail.com', GROUP)));
  check('group: no confidence given -> warning only', calls('deleteMessage').length === 0 && t.includes('25 times') && !t.includes('confident'), t);
  t = await ask(em('ten@gmail.com'));
  check('99.7% is not rounded up to 100%', (await ask(em('sure@gmail.com'))).includes('99% confident'));
  check('DM: shows the confidence', t.includes('Looks bad') && t.includes("75% confident it's spam"), t);
  t = await inGroupAsk(adm(em('ten@gmail.com', GROUP)));
  check('group: 10 reports from an admin -> warning only', calls('deleteMessage').length === 0 && t.includes('because an admin posted it'), t);
  t = await inGroupAsk({ ...em('ten@gmail.com', GROUP), from: { id: 1087968824, is_bot: true, first_name: 'Group' }, sender_chat: GROUP });
  check('group: anonymous admin -> warning only', calls('deleteMessage').length === 0 && t.includes('because an admin posted it'), t);
  M.apiImpl.deleteMessage = () => { const e = new Error('x'); e.code = 400; e.description = "Bad Request: message can't be deleted"; throw e; };
  t = await inGroupAsk(joe(em('ten@gmail.com', GROUP)));
  M.apiImpl.deleteMessage = undefined;
  check('group: 10 reports, no delete right -> warning asks an admin', t.includes('An admin should delete'), t);
  await inGroupAsk(joe(em('ten@gmail.com', GROUP)), edited);
  check('group: edited in later -> removed too', calls('deleteMessage').length === 1);
  check('group: imitation domain warned', (await inGroupAsk(em('billing@paypa1-support.com', GROUP))).includes('paypal'));
  for (const a of ['pat@gmail.com', 'info@oldsite.com', 'once@gmail.com']) check(`group: ${a} -> silence`, (await inGroupAsk(em(a, GROUP))) === '' && sends().length === 0);
  mode = 'down'; check('group: lookup down -> silence', (await inGroupAsk(em('spammer@gmail.com', GROUP))) === ''); mode = 'ok';
  { const text = 'x https://evil.example/both spammer@gmail.com';
    reset(); await message(msg(user(44444444), GROUP, text, { entities: [{ type: 'url', offset: 2, length: 25 }, { type: 'email', offset: 28, length: 17 }] }));
    check('group: bad link and bad email -> one notice', calls('deleteMessage').length === 1 && sends(GROUP.id).length === 1, sends(GROUP.id).map((c) => c.params.text)); }
  M.fetchRoutes.shift();
}

console.log('Services that stall or fail');
{
  const U = (from, chat, url) => msg(user(from), chat, url, { entities: [{ type: 'url', offset: 0, length: url.length }] });
  const never = () => new Promise(() => {});
  const go = async (m) => { reset(); await cache.delete('dmlinks:333'); const r = await orHung(rawMessage(m, {})); const tries = await drain(); return { r, tries }; };
  const asks = (re) => calls('FETCH').filter((c) => re.test(c.params.url)).length;

  M.fetchRoutes.unshift([/urlhaus-api/, never]);
  let r = await go(U(333, DM(333), 'https://oldsite.com/h'));
  check('URLhaus stuck: 3 retries, then an honest answer', r.tries === 4 && lastText(333).includes("Can't tell for sure") && lastText(333).includes('URLhaus'), [r, lastText(333)]);
  check('...one "still trying" note and one answer', sends(333).length === 2 && sends(333)[0].params.text.includes('slow to answer'));
  check('...Google asked once, not on every try', asks(/safebrowsing/) === 1 && asks(/urlhaus-api/) === 6 && asks(/rdap/) === 0, [asks(/safebrowsing/), asks(/urlhaus-api/)]);
  r = await go(U(44444444, GROUP, 'https://brandnew.xyz/hh'));
  check('group: a new domain is caught before URLhaus is even asked', r.tries === 0 && asks(/urlhaus-api/) === 0 && calls('deleteMessage').length === 1);
  r = await go(U(44444444, GROUP, 'https://oldsite.com/quiet'));
  check('group: clean but unfinished: silent, even after the last try', r.tries === 4 && sends().length === 0);
  M.fetchRoutes.shift();

  let left = 2; M.fetchRoutes.unshift([/urlhaus-api.*\/url\//, (u, init) => left-- > 0 ? never() : ({ body: { query_status: init.body.o.url.includes('sneaky') ? 'ok' : 'no_results' } })]);
  r = await go(U(44444444, GROUP, 'https://sneaky.oldsite.com/late'));
  check('group: URLhaus answers on the 3rd try: bad link still removed', calls('deleteMessage').length === 1 && lastText(GROUP.id).includes('URLhaus'), lastText(GROUP.id));
  left = 1; r = await go(U(333, DM(333), 'https://oldsite.com/second'));
  check('DM: first run stalls: the backup answers in full, no retry needed', r.r === 'hung' && r.tries === 0 && lastText(333).includes('Looks safe') && sends(333).length === 1, lastText(333));
  M.fetchRoutes.shift();

  let fail = 1; M.fetchRoutes.unshift([/safebrowsing/, () => fail-- > 0 ? { status: 503, body: 'x' } : { body: {} }]);
  r = await go(U(333, DM(333), 'https://oldsite.com/quick'));
  check('a quick failure is retried too', lastText(333).includes('Looks safe'), lastText(333));
  M.fetchRoutes.shift();

  M.fetchRoutes.unshift([/rdap/, never]);
  r = await go(U(333, DM(333), 'https://never-seen.com/a'));
  check('.com goes straight to its registry', asks(/rdap\.verisign\.com\/com\/v1\/domain\/never-seen\.com$/) === 5 && asks(/rdap\.org/) === 0);
  check('domain age stuck: not called safe', lastText(333).includes("Can't tell for sure") && lastText(333).includes('look up how old the domain is'), lastText(333));
  M.fetchRoutes.shift(); M.fetchRoutes.unshift([/rdap/, () => ({ status: 404, body: '' })]);
  r = await go(U(333, DM(333), 'https://nodate.zz/a'));
  check('no published date is not a failure', lastText(333).includes('Looks safe') && lastText(333).includes("doesn't publish") && sends(333).length === 1, lastText(333));
  M.fetchRoutes.shift();
  r = await go(U(333, DM(333), 'https://oldsite.com/ok'));
  check('all fine: answered at once, the queued retry does nothing', r.r === 'done' && sends(333).length === 1);
  { // The heart of it: no queued run makes more than one outside request.
    M.fetchRoutes.unshift([/stopforumspam/, () => ({ body: { success: 1, emailhash: { appears: 0, frequency: 0 } } })]);
    reset(); await cache.delete('dmlinks:333'); let most = 0, runs = 0;
    const count = async (f, first) => { const b = calls('FETCH').length; await f(); if (!first) most = Math.max(most, calls('FETCH').length - b); runs++; };
    await cache.delete('reg:oldsite.com'); await cache.delete('reg:first-look.com');
    M.fetchRoutes.unshift([/rdap/, never]); // the run that got the message stalls
    await count(() => orHung(rawMessage(msg(user(333), DM(333), 'https://oldsite.com/one bit.ly/fine boss@first-look.com', { entities: [{ type: 'url', offset: 0, length: 23 }, { type: 'url', offset: 24, length: 11 }, { type: 'email', offset: 36, length: 19 }] }), {})), true);
    M.fetchRoutes.shift();
    check('questions go out side by side, within the 10-task limit', M.enqueued.filter((x) => x.name === 'probe').length >= 3 && M.enqueued.length <= 10, M.enqueued.map((x) => x.name));
    let e; while ((e = M.enqueued.find((x) => x.name === 'probe' || (x.name === 'recheck' && x.input.after == null)))) { M.enqueued.splice(M.enqueued.indexOf(e), 1); await count(() => (e.name === 'probe' ? probeTask : recheck)(JSON.parse(JSON.stringify(e.input)), {})); }
    check('one outside request per run', most === 1 && runs >= 8 && lastText(333).includes('oldsite[.]com') && lastText(333).includes('boss@first-look.com'), [most, runs, lastText(333)]);
    const n = M.calls.length; await drain();
    check('...and every leftover retry stands down', M.calls.length === n && retriesRun === 0, retriesRun);
    M.fetchRoutes.shift();
  }
  { // Nothing stalls: the first run does it all, and the backups stand down without asking.
    reset(); await cache.delete('dmlinks:333'); await cache.delete('reg:oldsite.com');
    await rawMessage(U(333, DM(333), 'https://oldsite.com/fast'), {});
    const quick = sends(333).length === 1 && lastText(333).includes('Looks safe'), before = asks(/./);
    await drain(); check('no stall: answered straight away, backups ask nothing', quick && asks(/./) === before && sends(333).length === 1, [quick, before, asks(/./)]);
  }
  { // In any order, and all at once: one reply, and no extra rounds.
    for (const order of ['in order', 'reversed', 'all at once']) {
      reset(); await cache.delete('dmlinks:333'); await cache.delete('reg:oldsite.com');
      M.fetchRoutes.unshift([/rdap/, never]);
      await orHung(rawMessage(U(333, DM(333), 'https://oldsite.com/' + order.replace(/ /g, '')), {}));
      M.fetchRoutes.shift();
      let ps = M.enqueued.filter((x) => x.name === 'probe').map((x) => JSON.parse(JSON.stringify(x.input)));
      M.enqueued = M.enqueued.filter((x) => x.name !== 'probe');
      if (order === 'reversed') ps.reverse();
      if (order === 'all at once') await Promise.all(ps.map((p) => probeTask(p, {}))); else for (const p of ps) await probeTask(p, {});
      const answered = sends(333).length; await drain();
      check(`side by side, ${order}: answered by the last one in, once`, ps.length === 3 && answered === 1 && sends(333).length === 1 && lastText(333).includes('Looks safe') && asks(/./) === 5, [ps.length, answered, asks(/./)]);
    }
  }
  reset(); await rawMessage(U(333, DM(333), 'https://oldsite.com/slim'), {});
  check('the queue holds no message text', !JSON.stringify(M.enqueued.find((e) => e.name === 'recheck').input.job.message).includes('oldsite'));
}

console.log('Files, by DM');
{
  M.fetchRoutes.unshift([/bit\.ly\/afile/, () => ({ url: 'https://www.dropbox.com/scl/fi/abc/photos?dl=0', body: '' })]);
  const say = async (url) => { reset(); await cache.delete('dmlinks:333'); await message(msg(user(333), DM(333), url, { entities: [{ type: 'url', offset: 0, length: url.length }] })); await drain(); return lastText(333); };
  let t = await say('https://bit.ly/afile');
  check('short link to Dropbox: says where it goes, and that the file is unchecked', t.includes('goes to <code>www[.]dropbox[.]com') && t.includes('file not checked') && t.includes('file-sharing site') && !t.includes('Looks safe'), t);
  M.fetchRoutes.shift();
  check('Google Drive counts', (await say('https://drive.google.com/file/d/1/view')).includes('file-sharing site'));
  check('...a Google search does not', (await say('https://www.google.com/search?q=a.zip')).includes('Looks safe'));
  check('direct download on any site', (await say('https://oldsite.com/setup.EXE?x=1')).includes('straight to a file'));
  check('a .com domain is not a ".com file"', (await say('https://oldsite.com')).includes('Looks safe'));
}

console.log('Local URLhaus list');
{
  const haus = await H('tasks/hauslist.js');
  const row = (i, u) => u;
  const lines = ['# id,dateadded,url,... https://urlhaus.abuse.ch/api/']; for (let i = 0; i < 5000; i++) lines.push(row(i, `http://10.0.${i >> 8}.${i & 255}:8080/bin.sh`));
  lines.push('http://10.9.9.9/a,b.exe'); lines.push(row(5001, 'https://Listed.oldsite.com/pay/load.exe'), row(5002, 'https://www.dropbox.com/scl/evil.zip'));
  let body = lines.join('\r\n'), status = 200;
  M.fetchRoutes.unshift([/urlhaus-api\.abuse\.ch\/v2\/files\/exports\/K2\/urls_recent\.txt$/, () => ({ status, body })]);
  const U = (from, chat, url) => msg(user(from), chat, url, { entities: [{ type: 'url', offset: 0, length: url.length }] });
  await cache.delete('uhl:asked'); reset(); await message(U(44444444, GROUP, 'https://oldsite.com/nolist'));
  check('no copy yet: one is requested', M.enqueued.some((e) => e.name === 'hauslist'));
  reset(); await haus({}, {});
  check('downloaded and counted', (await cache.get('uhl:meta'))?.count === 5003, await cache.get('uhl:meta'));
  check('pieces fit the 64 KB limit, and hold no links', [...cache._m].filter(([k]) => /^uhl:\d+$/.test(k)).every(([, v]) => JSON.stringify(v.val).length < 65536 && !JSON.stringify(v.val).includes('http')));
  reset(); await message(U(44444444, GROUP, 'http://10.9.9.9/a,b.exe'));
  check('a link with a comma is read whole', calls('deleteMessage').length === 1 && !calls('FETCH').some((c) => /urlhaus/.test(c.params.url)));
  { // A big month still fits.
    const keep = body, big = Array.from({ length: 200000 }, (_, i) => `http://${i % 223}.${i % 251}.${i % 241}.${i % 239}:${i % 60000}/x${i}`);
    body = big.join('\n'); await cache.set('uhl:meta', { at: 0, count: 1 }); const t0 = Date.now(); await haus({}, {});
    const sizes = [...cache._m].filter(([k]) => /^uhl:\d+$/.test(k)).map(([, v]) => JSON.stringify(v.val).length);
    check(`200,000 links (${Math.round(body.length / 1048576)} MB): saved, largest piece ${Math.round(Math.max(...sizes) / 1024)} KB, ${Date.now() - t0} ms`, (await cache.get('uhl:meta')).count === 200000 && Math.max(...sizes) < 60000);
    body = keep; await cache.set('uhl:meta', { at: 0, count: 1 }); await haus({}, {});
  }
  reset(); await message(U(44444444, GROUP, 'http://listed.oldsite.com/pay/load.exe/#x'));
  check('listed link: removed without asking URLhaus', calls('deleteMessage').length === 1 && !calls('FETCH').some((c) => /urlhaus/.test(c.params.url)) && lastText(GROUP.id).includes('URLhaus'), lastText(GROUP.id));
  reset(); await message(U(44444444, GROUP, 'https://listed.oldsite.com/PAY/load.exe'));
  check('not on the list: URLhaus asked live', calls('FETCH').some((c) => /urlhaus-api.*\/url\//.test(c.params.url)) && calls('deleteMessage').length === 0);
  M.fetchRoutes.unshift([/urlhaus-api.*\/host\//, () => ({ body: { query_status: 'ok', urls: [{ url_status: 'online' }] } })]);
  reset(); await message(U(44444444, GROUP, 'https://www.dropbox.com/scl/holiday-photos.zip'));
  check("file-sharing site: not blamed for someone else's upload", calls('deleteMessage').length === 0);
  M.fetchRoutes.shift();
  reset(); await haus({}, {}); check('fresh copy: not downloaded again', calls('FETCH').length === 0);
  await cache.set('uhl:meta', { at: Date.now() - 4 * 3600000, count: 5003 });
  status = 500; reset(); await haus({}, {});
  check('download fails: the old copy stays', calls('FETCH').length === 1 && (await cache.get('uhl:meta')).count === 5003);
  check('...and the reason is kept for /test', (await cache.get('uhl:last')).what === 'failed: HTTP 500', await cache.get('uhl:last'));
  reset(); await message(msg(user(111), DM(111), '/test oldsite.com'));
  check('/test shows it', sends(111).some((c) => c.params.text.includes('5003 links') && c.params.text.includes('failed: HTTP 500')));
  status = 200; body = 'oops'; await haus({}, {});
  check('broken download ignored', (await cache.get('uhl:meta')).count === 5003);
  const warn = console.warn; let logged = ''; console.warn = (...a) => { logged += a.join(' '); };
  M.fetchRoutes.unshift([/exports/, () => { throw new Error('fetch failed: https://x/exports/K2/recent.csv'); }]);
  await haus({}, {}); console.warn = warn; M.fetchRoutes.shift();
  check('the key never reaches the log', logged.includes('***') && !logged.includes('K2') && !JSON.stringify(await cache.get('uhl:last')).includes('K2'), logged);
  M.fetchRoutes.shift();
}

console.log('/test');
{
  const shown = () => sends(111).map((c) => c.params.text).find((t) => t.includes('Tested the checks')) || '';
  const go = async () => { reset(); await cache.delete('dmlinks:111'); await orHung(rawMessage(msg(user(111), DM(111), '/test oldsite.com'), {})); await drain(); };
  await go();
  check('all checks reported, then a real reply', (shown().match(/✅/g) || []).length === 6 && lastText(111).includes('Looks safe'), shown());
  check('three messages in all, no edits', sends(111).length === 3 && calls('editMessageText').length === 0, sends(111).map((c) => c.params.text));
  M.fetchRoutes.unshift([/rdap/, () => ({ status: 429, body: 'x' })]); await go();
  check('a refusal shows its reason', shown().includes('❌ Domain age (RDAP): HTTP 429'), shown());
  M.fetchRoutes.shift(); let left = 2;
  M.fetchRoutes.unshift([/urlhaus-api.*host/, () => left-- > 0 ? new Promise(() => {}) : ({ body: { query_status: 'no_results' } })]); await go();
  check('stalls are counted, and the test carries on', /✅ URLhaus, site: answered \([\d.]+s\), after stalling 2 times/.test(shown()) && shown().includes('✅ Full link check'), shown());
  M.fetchRoutes.shift(); M.fetchRoutes.unshift([/urlhaus-api.*host/, () => new Promise(() => {})]); await go();
  check('a service that never answers: said plainly', shown().includes('🛑 URLhaus, site: stalled every time') && shown().includes('not reached'), shown());
  M.fetchRoutes.shift();
  { const real = cache.get; cache.get = async (k) => { if (String(k).startsWith('bad:')) throw new Error('cache says no'); return real(k); };
    reset(); await cache.delete('dmlinks:333');
    await message(msg(user(333), DM(333), 'https://oldsite.com/x', { entities: [{ type: 'url', offset: 0, length: 21 }] }));
    check('DM error: the person still gets one answer', sends(333).filter((c) => c.params.text.includes('cache says no')).length === 1 && lastText(333).includes('Something went wrong'), sends(333).map((c) => c.params.text));
    cache.get = real; }
  reset(); await message(msg(user(333), DM(333), '/test oldsite.com'));
  check('not the owner: no test', calls('FETCH').length === 0);
}

console.log('/update');
{
  const update = await H('tasks/update.js');
  const csv = Array.from({ length: 1500 }, (_, i) => `"${i}","2026-12-23","http://10.9.${i >> 8}.${i & 255}/x","online"`).join('\n');
  let reply = () => ({ body: csv }); M.fetchRoutes.unshift([/exports/, () => reply()]);
  const jobs = () => M.enqueued.filter((e) => e.name === 'update').map((e) => JSON.parse(JSON.stringify(e)));
  const texts = () => sends(111).map((c) => c.params.text).join('\n');
  await cache.delete('uhl:last'); reset(); await message(msg(user(111), DM(111), '/update'));
  let j = jobs(); check('one run per list, plus one to report a stall', j.length === 4 && j.filter((e) => e.input.late && e.opts.delay === 60).length === 2);
  for (const e of j.filter((e) => !e.input.late)) { const b = calls('FETCH').length; await update(e.input, {}); check(`${e.input.list}: one request`, calls('FETCH').length === b + 1); }
  check('both reported', texts().includes('Countersign:</b> 3,000 accounts') && texts().includes('URLhaus:</b> 1,500 links'), texts());
  let n = sends(111).length; for (const e of j.filter((e) => e.input.late)) await update(e.input, {});
  check('finished: no stall message', sends(111).length === n);
  reset(); await message(msg(user(111), DM(111), '/update'));
  { const h = jobs().filter((e) => e.input.list === 'URLhaus'), main = h.find((e) => !e.input.late);
    check('again within 5 minutes: URLhaus is queued for later, and says so', h.length === 2 && main.opts.delay > 290 && main.opts.delay <= 300 && texts().includes('in about 5 min') && texts().includes('No need'), [h, texts()]);
    await message(msg(user(111), DM(111), '/update'));
    check('...once, even if /update is sent again', jobs().filter((e) => e.input.list === 'URLhaus').length === 2);
    await cache.delete('upd:haus-waiting'); }
  await cache.delete('uhl:last'); reply = () => ({ status: 403, body: 'x' }); reset(); await message(msg(user(111), DM(111), '/update'));
  await update(jobs().find((e) => e.input.list === 'URLhaus' && !e.input.late).input, {});
  check('failure: reason shown, old copy kept', texts().includes('HTTP 403') && (await cache.get('uhl:meta')).count === 1500, texts());
  await cache.delete('uhl:last'); reply = () => new Promise(() => {}); reset(); await message(msg(user(111), DM(111), '/update'));
  j = jobs().filter((e) => e.input.list === 'URLhaus'); await orHung(update(j.find((e) => !e.input.late).input, {})); await update(j.find((e) => e.input.late).input, {});
  check('stall: says it did not finish', texts().includes("didn't finish"), texts());
  reset(); await message(msg(user(333), DM(333), '/update')); check('not the owner: nothing', jobs().length === 0);
  M.fetchRoutes.shift();
}

console.log('Spam lists in the background');
{
  const lists = await H('tasks/spamlists.js');
  reset(); await cache.set('list:countersign16:meta', { count: 3000, at: Date.now() }); await lists({}, {});
  check('fresh copy: left alone', calls('FETCH').length === 0);
  await cache.set('list:countersign16:meta', { count: 3000, at: Date.now() - 4 * 3600000 }); await lists({}, {});
  check('old copy: refreshed', calls('FETCH').length === 1 && Date.now() - (await cache.get('list:countersign16:meta')).at < 5000);
}

console.log('Public DM help');
reset(); await message(msg(user(333), DM(333), 'hello'));
check('stranger gets intro with add-to-group link', lastText().includes('startgroup=true'));

console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
