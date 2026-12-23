// End-to-end scenarios for the bot, run against test/mock-sdk. See test/run.mjs.
import { kv, cache } from 'sdk';
const M = globalThis.__mock;
const P = '../tgcloud/';
const H = (n) => import(P + n).then((m) => m.default);
const message = await H('handlers/message.js'), edited = await H('handlers/edited_message.js');
const chatMember = await H('handlers/chat_member.js'), myChatMember = await H('handlers/my_chat_member.js');
const joinReq = await H('handlers/chat_join_request.js'), cbq = await H('handlers/callback_query.js');
const sweep = await H('tasks/sweep.js');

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
M.fetchRoutes.push([/rdap\.org/, () => ({ body: { events: [{ eventAction: 'registration', eventDate: '2005-01-01T00:00:00Z' }] } })]);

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

console.log('Owner');
reset(); await message(msg(user(111), DM(111), '/claim'));
check('claim', (await kv.get('owner')) === 111);
reset(); await message(msg(user(111), DM(111), '/setkey gsb K1'));
await message(msg(user(111), DM(111), '/setkey urlhaus K2'));
check('keys saved, messages deleted', (await kv.get('key:gsb')) === 'K1' && (await kv.get('key:urlhaus')) === 'K2' && calls('deleteMessage').length === 2);

console.log('Added to a group as a plain member by admin 111 (DM open)');
reset(); await myChatMember(botUpdate(user(111), { status: 'left' }, { status: 'member' }));
const helloT = lastText(GROUP.id);
check('hello posted in group', helloT.includes("Hi, I'm <b>Spam Guard</b>") && helloT.includes('Learn more') && helloT.includes("don't store anything"));
check('hello has Finish setup deep link', JSON.stringify(sends(GROUP.id).at(-1).params.reply_markup).includes('t.me/SpamGuardBot?start=setup_-100123'));
const cl = sends(111).at(-1)?.params;
check('checklist DMed to adder, all unchecked', cl && (cl.text.match(/⬜️/g) || []).length === 3, cl?.text);
check('checklist has Check again', cl?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data === 'setup:-100123');

console.log('Promoted step by step');
reset(); botRights = { status: 'administrator', can_restrict_members: false, can_delete_messages: true };
await myChatMember(botUpdate(user(111), { status: 'member' }, botRights));
let e1 = calls('editMessageText').at(-1)?.params;
check('checklist edited in place: admin ✅, delete ✅, ban ⬜️', e1 && (e1.text.match(/✅/g) || []).length === 2 && e1.text.includes('⬜️ Turn on "Ban users"'), e1?.text);
check('no sweep yet', !M.enqueued.some((e) => e.name === 'sweep'));
reset(); const before = botRights; botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };
await myChatMember(botUpdate(user(111), before, botRights));
e1 = calls('editMessageText').at(-1)?.params;
check('all ✅ + "All set" + button removed', e1 && (e1.text.match(/✅/g) || []).length === 3 && e1.text.includes('All set') && e1.reply_markup.inline_keyboard.length === 0, e1?.text);
const sw = M.enqueued.find((e) => e.name === 'sweep');
check('sweep queued, reporting to 111', sw && sw.input.reportTo === 111);
check('sweep start DM sent', sends(111).some((c) => c.params.text.includes('Running a one-time scam sweep')));
reset(); await cbq({ id: 'c0', data: 'setup:-100123', from: user(111), message: { chat: DM(111), message_id: 55 } });
check('Check again after all set: no second sweep', !M.enqueued.some((e) => e.name === 'sweep'));
reset(); { const prev = botRights; botRights = { ...botRights, can_pin_messages: true };
  await myChatMember(botUpdate(user(111), prev, botRights)); }
check('unrelated rights change later: no second sweep', !M.enqueued.some((e) => e.name === 'sweep'));
reset(); await message(msg(user(111), DM(111), '/start setup_-100123'));
check('Finish setup link after all set: shows status, no sweep', !M.enqueued.some((e) => e.name === 'sweep') && sends(111).at(-1)?.params.text.includes('All set'));

console.log('Sweep (3000 listed IDs, 3 in group, 1 is admin)');
let next = sw, runs = 0, delays = [];
const sweepSends = [];
while (next && runs < 100) {
  reset(); await sweep(next.input, { task: { name: 'sweep' } }); runs++;
  sweepSends.push(...sends(111));
  next = M.enqueued.find((e) => e.name === 'sweep'); if (next) delays.push(next.opts.delay);
}
check('finished in ~31 runs', runs >= 30 && runs <= 32, runs);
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
reset(); countersignDown = true; await cache.delete('list:countersign:meta');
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
check('short link followed to 5-day-old site, removed', calls('deleteMessage').length === 1 && st.includes('bit[.]ly') && st.includes('brandnew[.]xyz') && st.includes('5 days ago'), st);
check('unshorten used HEAD', calls('FETCH').some((c) => /bit\.ly/.test(c.params.url) && c.params.init.method === 'HEAD'));
reset(); await message(urlMsg(user(44444444), 'ok bit.ly/fine', 'bit.ly/fine'));
check('short link to old clean site allowed', calls('deleteMessage').length === 0);
reset(); await message(urlMsg(user(44444444), 'x tinyurl.com/headless', 'tinyurl.com/headless'));
check('shortener refusing HEAD: falls back to GET, caught', calls('deleteMessage').length === 1 && lastText(GROUP.id).includes('tinyurl'), lastText(GROUP.id));
reset(); await message(urlMsg(user(44444444), 'fine https://oldsite.com/x', 'https://oldsite.com/x'));
check('old clean site allowed', calls('deleteMessage').length === 0);
reset(); await message(urlMsg(user(222), 'admin https://evil.example/q', 'https://evil.example/q'));
check('admins skipped', calls('deleteMessage').length === 0);
reset(); await message(msg(user(44444444), GROUP, 'click', { entities: [{ type: 'text_link', offset: 0, length: 5, url: 'https://evil.example/h' }] }));
check('hidden text_link caught', calls('deleteMessage').length === 1);
reset(); await edited(urlMsg(user(44444444), 'edit https://evil.example/e', 'https://evil.example/e'));
check('edits checked', calls('deleteMessage').length === 1);
reset(); await message(urlMsg(user(44444444), 'again https://oldsite.com/x', 'https://oldsite.com/x'));
check('clean links are not cached: checked live again', calls('FETCH').some((c) => /rdap/.test(c.params.url)));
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
check('hello still posted with Finish setup button', JSON.stringify(sends(G2.id).at(-1)?.params.reply_markup || {}).includes('start=setup_-100555'));
check('blocked DM attempt handled quietly', calls('editMessageText').length === 0);
dmOpen.add(222);
reset(); await message(msg(user(333), DM(333), '/start setup_-100555'));
check('non-admin deep link refused', lastText().includes('Only admins'), lastText());
reset(); await message(msg(user(222), DM(222), '/start setup_-100555'));
check('admin deep link -> checklist', sends(222).at(-1)?.params.text.includes('Setting up Other Chat'));
reset(); botRights = { status: 'administrator', can_restrict_members: true, can_delete_messages: true };
await cbq({ id: 'c9', data: 'setup:-100555', from: user(222), message: { chat: DM(222), message_id: 88 } });
check('Check again shows all set but does not start the sweep', calls('editMessageText').at(-1)?.params.text.includes('All set') && !M.enqueued.some((e) => e.name === 'sweep'));
reset(); await myChatMember({ chat: G2, from: user(444), date: 0, old_chat_member: { status: 'member', user: BOT }, new_chat_member: { ...botRights, user: BOT } });
check('promoted by an admin who cannot be DMed: sweep goes to the checklist admin', M.enqueued.some((e) => e.name === 'sweep' && e.input.reportTo === 222));
const G3 = { id: -100666, type: 'supergroup', title: 'Third' };
M.apiImpl.getChat = ({ chat_id }) => (chat_id === G2.id ? G2 : chat_id === G3.id ? G3 : GROUP);
reset(); await myChatMember({ chat: G3, from: user(444), date: 0, old_chat_member: { status: 'left', user: BOT }, new_chat_member: { ...botRights, user: BOT } });
check('added with all rights, nobody DM-able: group gets "Get scam sweep results" button', JSON.stringify(sends(G3.id).at(-1)?.params.reply_markup || {}).includes('start=sweep_-100666') && !M.enqueued.some((e) => e.name === 'sweep'));
reset(); await message(msg(user(222), DM(222), '/start sweep_-100666'));
check('admin taps it: sweep queued for them', M.enqueued.some((e) => e.name === 'sweep' && e.input.reportTo === 222 && e.input.chatId === -100666));
reset(); await message(msg(user(333), DM(333), '/start sweep_-100666'));
check('non-admin tapping it: refused', !M.enqueued.some((e) => e.name === 'sweep') && lastText().includes('Only admins'));

console.log('Public DM help');
reset(); await message(msg(user(333), DM(333), 'hello'));
check('stranger gets intro with add-to-group link', lastText().includes('startgroup=true'));

console.log(`\n${ok} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
