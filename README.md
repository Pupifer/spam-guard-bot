# Spam Guard bot

A small Telegram group bot that keeps spammers and scam links out of a chat. It runs on [Telegram Serverless](https://core.telegram.org/bots/serverless), so there's no server to look after. It keeps no chat data and no per-chat settings: it only acts on what it sees as it happens.

## Two ways to run it

**As a regular member (no admin rights needed).** The bot watches and warns. It tells the chat when someone on a spam list joins, and replies to messages with bad links so nobody opens them. Admins do the removing. This is the easy way into a group: nobody has to hand a bot admin powers.

**As an admin with "Ban users" and "Delete messages".** The bot removes listed accounts and bad links itself, and tells the chat when it does.

| Bot's status in the group | Listed person joins | Bad link posted |
|---|---|---|
| Admin with "Ban users" and "Delete messages" | Removed, and the chat is told | Deleted, and the chat is told |
| Admin missing one of those | "⚠️ Heads up: X is on a spam list. I can't remove them, so an admin should." | Replies "⚠️ Careful: this link is… An admin should delete this message." |
| Regular member | Same warning (seen through the "X joined" notice) | Same warning, **if privacy mode is off** (see Deploying) |

Each warning also says which permission would let the bot handle it itself.

## What it does

- **Checks everyone who joins** against the spam lists ([Countersign](https://countersign.chat) and [CAS](https://cas.chat)).
  - Listed accounts are removed (or the chat is warned), with a link for appealing a mistake.
  - Listed people who ask to join through an approval link are declined. This needs admin rights.
  - Someone an admin adds by hand is still checked, but not removed. If they're listed, the bot tells the chat and DMs that admin, with a button to remove them.
- **Checks links** against [Google Safe Browsing](https://developers.google.com/safe-browsing) and [URLhaus](https://urlhaus.abuse.ch), and flags sites created in the last 30 days.
  - Short links (bit.ly, tinyurl and others) are followed first, to see where they really go.
  - The chat is told what was flagged and who posted it. The domain is written so it can't be clicked, e.g. `evil[.]example`.
  - Edited messages and links hidden behind text are checked too. Admins' links aren't checked.
  - Links found to be bad are remembered for up to a week, shared across every chat, so a repost is handled without new lookups. Clean links aren't remembered: they're checked fresh each time.
- **`@admin`.** Typing `@admin` (or `/admin`) mentions every admin, so they all get a notification.
- **One-time scam sweep** when it first becomes an admin in a group. It looks up everyone on the downloaded lists (Countersign) in the group to catch listed people who were already members. It needs admin because Telegram only reliably lets admin bots look up other members. The results go by DM to an admin.

## Setup flow

1. **Add the bot to the group.** It posts a hello saying what it does in that group:
   - It warns or removes, depending on its permissions.
   - If it's a regular member with privacy mode on, it can't see messages, so it says link checks are off. You can still type `/admin`.
   - If it isn't an admin, the hello has a **⚙️ Let me remove things** button.
2. **Scam sweep.** It runs once per group, when the bot first becomes an admin: right away if it's added as one, otherwise when it's promoted. Telegram reports the old and new status on every change, so nothing has to be remembered. Getting more rights later doesn't rerun it, and there's no command for it.
   - The report has a **🚫 Remove** button for each match. Nobody is removed unless an admin taps one, and the chat is told when they do.
   - The buttons only work once the bot has "Ban users"; the report says so if it doesn't.
   - The report goes to the admin with the setup checklist, or else the admin who promoted the bot. If neither can get a DM (bots can only message people who have started a chat with them), the bot posts a **🔎 Get scam sweep results** button in the group. The admin who taps it gets the results.
3. **Optional checklist.** The same admin gets a DM listing the rights that let the bot act, not just warn:
   ```
   ⚙️ My Chat
   I'm already warning the chat… If you'd like me to remove them myself, turn these on:
   ✅ Make me an admin
   ⬜️ Turn on "Ban users"
   ✅ Turn on "Delete messages"
   ```
   - It ticks itself off as rights are granted. There's also a **🔄 Check again** button.
   - Admins who didn't get it can tap **Let me remove things** in the group.

## What's stored

No chat data and no per-chat settings: nothing about a group's members, messages or configuration. The only things kept are about the bot itself, its owner, public lists, or its own DMs:

| What | Where | How long |
|---|---|---|
| Owner's Telegram ID, Google Safe Browsing key, URLhaus key | `kv` | Until changed |
| A copy of each downloaded spam list (public data) | `cache` | 4 hours |
| The ID of the setup checklist DM, so it can be edited in place | `cache` | 1 day |
| The bot's own name and username | `cache` | 1 day |
| Links found to be bad, by a hash of the URL only (no chat, no poster) | `cache` | Up to 7 days; a "new website" result only until the site turns 30 days old |

Cache entries can disappear at any time, and the bot still works when they do. A missing checklist ID just means a fresh checklist is sent.

## Limits

- **CAS can't be swept.** It can only be asked about one person at a time, so the sweep covers Countersign; CAS is checked when people join.
- **`@admin` has no cooldown.** A cooldown would mean storing something per chat. So someone can trigger `@admin` repeatedly.
- **Removed people aren't banned for good.** They're kicked, so they can rejoin; if they're still listed, they're removed again.
- **Outages let things through (fail-open).** If a list, Google, URLhaus or the domain-age lookup can't be reached, the person or link is let through instead of being removed by mistake.
- **Domain dates aren't always available.** Some country domains don't publish a registration date. Those links skip the age check, but Google and URLhaus still check them.

## Deploying

You need Node.js 18 or newer.

### 1. Set up the bot in @BotFather

1. `/newbot` to create it, then turn on **Serverless** for it.
2. **Privacy mode off** (`/setprivacy` → Disable). This lets the bot check links and see `@admin` as a regular member. With privacy mode on, it only sees ordinary messages in groups where it's an admin. Telegram may only apply this to groups the bot joins afterwards, so remove and re-add it anywhere it's already a member. The tradeoff: every message in every group runs the bot, and members can see that it has access to messages.
3. **Default admin rights for groups:** in the bot's settings, set them to **Ban users** and **Delete messages** only, with everything else off. When someone adds the bot as an admin, Telegram pre-ticks exactly those two. They can still change them, and a non-admin add is unaffected.
4. **Command list** (`/setcommands`):
   ```
   admin - Call the group's admins
   ```
   This puts `/admin` in members' command menu.

### 2. Deploy

```sh
npm install
npx tgcloud init       # links the folder; doesn't overwrite these files
npx tgcloud login      # paste the bot token
npx tgcloud push       # deploy
```

### 3. Become the owner and add the keys

The owner is the only one who can set the link-check keys. Telegram doesn't let a bot see who created it in BotFather, so set the owner one of two ways:

- **In config (recommended):** put your Telegram user ID in `OWNER_ID` in `tgcloud/lib/config.js` before pushing. `/claim` is then turned off. Your ID isn't secret; @userinfobot will tell you what it is.
- **Or claim it:** DM the bot `/claim` right after the first push. The first person to send it becomes the owner, so don't wait.

Then DM the bot:

```
/setkey gsb <Google Safe Browsing API key>
/setkey urlhaus <URLhaus Auth-Key>
```

The bot deletes each `/setkey` message after saving the key. `/status` shows whether the keys are set, and `/check <user id>` checks someone against the lists.

To redeploy after a change: `npm run deploy`. To see logs: `npm run logs`.

## Changing things

Everything adjustable is in [`tgcloud/lib/config.js`](tgcloud/lib/config.js):

- `OWNER_ID`: your Telegram user ID, so you don't need `/claim`.
- `LEARN_MORE_URL`: the "Learn more" link in the hello. It's a placeholder for now.
- `LISTS`: the spam lists. Add a downloaded list (`kind: 'list'`) or a per-person lookup (`kind: 'lookup'`) here.
- `SHORTENERS`: the short-link domains that get followed.
- `NEW_DOMAIN_DAYS`: how new a website must be to be flagged (default 30).
- `OLD_DOMAINS`: big sites that skip the domain-age lookup.

## Tests

```sh
npm test
```

This runs 79 scenarios against a stand-in for the platform (`test/mock-sdk`), with no Telegram and no network. They cover both ways of running it, setup, when the sweep does and doesn't run, joins (including people added by admins), short links, the bad-link cache, warnings when the bot lacks permissions, the sweep's buttons, `@admin`, and the fail-open behavior.

## Layout

```
tgcloud/
  handlers/   message, edited_message, chat_member (joins), chat_join_request,
              my_chat_member (bot added / rights changed), callback_query (buttons)
  lib/        config, lists (spam lists), links (link checks), group (joins, @admin, links),
              setup (hello + checklist), sweep (one-time scam sweep), commands (DM), util
  tasks/      sweep (one batch of the scam sweep)
  schema.js   empty on purpose: no database
test/         stand-in sdk and scenarios
docs/         Telegram Serverless SDK reference
```
