// Everything you might want to change lives here. Edit, then `npx tgcloud push`.

// Your Telegram user ID (a number). When set, you're the owner and /claim is turned off.
// Leave null to claim the bot by DMing it /claim instead. To find your ID, DM @userinfobot.
export const OWNER_ID = null;

// Shown in the hello message.
export const LEARN_MORE_URL = 'https://pupifer.com/scam-bot';

// Spam lists.
//   kind 'list'   — downloaded in full. Checked on every join and used by the one-time scam sweep.
//                   format 'countersign': JSON whose .data keys are user IDs
//                   format 'lines':       one user ID per line (CSV is fine, first column)
//                   format 'json_array':  [ids] or { ids: [...] }
//   kind 'lookup' — asked about one person at a time ({id} is replaced). Checked on every join.
//                   format 'ok':          listed when the JSON has "ok": true
//                   format 'field:<path>': listed when that JSON field is truthy
// `appeal` is shown when someone is removed, so a person listed by mistake knows where to go.
export const LISTS = [
  {
    name: 'Countersign',
    kind: 'list',
    url: 'https://countersign.chat/api/scammer_ids_v2.json',
    format: 'countersign',
    minIds: 1000, // a download smaller than this is treated as broken and ignored
    appeal: 'https://t.me/scamtracking',
  },
  {
    name: 'CAS',
    kind: 'lookup',
    url: 'https://api.cas.chat/check?user_id={id}',
    format: 'ok',
    appeal: 'https://cas.chat',
  },
];

// Link shorteners whose real destination is looked up before a link is judged.
export const SHORTENERS = new Set([
  'bit.ly', 'bitly.com', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'v.gd', 'buff.ly',
  'cutt.ly', 'rebrand.ly', 'rb.gy', 'shorturl.at', 'tiny.cc', 'tiny.one', 't.ly', 's.id', 'bl.ink',
  'short.io', 'shorte.st', 'adf.ly', 'lnkd.in', 'trib.al', 'dlvr.it', 'qrco.de', 'surl.li',
  'clck.ru', 'u.to', 'x.gd', 'y2u.be', 'shorturl.asia', 'urlz.fr', 'gg.gg', 'linktw.in', 'dg4.me',
]);

// Temporary catch-up: until this moment, every group where the bot is an admin gets one repeat
// scam sweep the next time someone posts there, because sweeps before Dec 23, 2026 could stop
// without finishing. Does nothing after this date; set to null to turn it off sooner.
export const RESWEEP_UNTIL = '2026-12-31T08:00:00Z';

// Flag links on domains registered fewer than this many days ago (0 turns it off).
export const NEW_DOMAIN_DAYS = 30;

// Long-established sites: the domain-age lookup is skipped for these (they're still checked
// against Google Safe Browsing and URLhaus).
export const OLD_DOMAINS = new Set([
  't.me', 'telegram.me', 'telegram.org', 'telegra.ph', 'youtube.com', 'youtu.be', 'google.com',
  'instagram.com', 'facebook.com', 'fb.com', 'x.com', 'twitter.com', 'tiktok.com', 'discord.gg',
  'discord.com', 'spotify.com', 'soundcloud.com', 'apple.com', 'wikipedia.org', 'reddit.com',
  'github.com', 'amazon.com', 'bsky.app', 'twitch.tv', 'linktr.ee', 'eventbrite.com',
  'ticketmaster.com', 'axs.com', 'frontgatetickets.com', 'dice.fm', 'ra.co', 'etsy.com',
  'shopify.com', 'paypal.com',
]);

// The bot needs these admin rights. Labels match Telegram's admin settings screen.
export const NEEDED_RIGHTS = [
  { key: 'admin', label: 'Make me an admin' },
  { key: 'can_restrict_members', label: 'Turn on "Ban users"' },
  { key: 'can_delete_messages', label: 'Turn on "Delete messages"' },
];
