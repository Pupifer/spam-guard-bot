# Spam Guard bot

A small Telegram group bot that keeps spammers and scam links out of a chat. It runs on [Telegram Serverless](https://core.telegram.org/bots/serverless), so there's no server to look after. It doesn't store anything about the chats it's in or their members: it only acts on what it sees as it happens.

## What it does

- **Checks everyone who joins** against the spam lists ([Countersign](https://countersign.chat) and [CAS](https://cas.chat)).
  - Listed accounts are removed, and the bot says so in the chat, with a link for appealing a mistake.
  - Listed people who ask to join through an approval link are declined.
  - Someone an admin adds by hand is trusted and not checked.
- **Removes bad links.** A link is removed if it's flagged by [Google Safe Browsing](https://developers.google.com/safe-browsing) or [URLhaus](https://urlhaus.abuse.ch), or if the site was created in the last 30 days.
  - Short links (bit.ly, tinyurl and others) are followed first, to see where they really go.
  - The chat is told what was removed and from whom. The domain is written so it can't be clicked, e.g. `evil[.]example`.
  - Edited messages and links hidden behind text are checked too. Admins' links aren't checked.
- **`@admin`.** Typing `@admin` mentions every admin, so they all get a notification.
- **Sets itself up.** When added to a group, the bot:
  1. posts a hello explaining what it does;
  2. DMs the admin who added it a checklist of the permissions it still needs;
  3. ticks each item off as it's granted;
  4. once everything is set, runs a one-time scam sweep and sends the results to that admin.

## Setup flow

1. **Add the bot to the group.** It posts a hello. If permissions are missing, the hello has a **🔧 Finish setup** button.
2. **Checklist.** The admin who added it gets a DM:
   ```
   🔧 Setting up My Chat
   ✅ Make me an admin
   ⬜️ Turn on "Ban users"
   ✅ Turn on "Delete messages"
   ```
   It updates by itself as rights are granted. There's also a **🔄 Check again** button.
3. **If the DM can't be delivered.** Bots can only message people who have started a chat with them. If the admin hasn't, they tap **Finish setup** in the group; it opens a DM with the bot, and the checklist arrives there.
4. **Scam sweep.** When every box is ticked, the bot looks up every ID on the downloaded lists (Countersign) in that group. This catches listed people who were already members.
   - The report goes to the admin by DM, with a **🚫 Remove** button for each match.
   - Nobody is removed unless the admin taps a button. When they do, the chat is told.
   - The sweep runs once per group. There's no command for it.

## What's stored

Nothing about chats, members or messages. A few small things live in the platform's key-value stores because there's nowhere else for them:

| What | Where | How long |
|---|---|---|
| Owner's Telegram ID, Google Safe Browsing key, URLhaus key | `kv` | Until changed |
| A copy of each downloaded spam list (public data) | `cache` | 4 hours |
| The checklist DM's message ID, so it can be edited in place | `cache` | 1 day |
| "Already swept this group", so the sweep doesn't run twice | `cache` | 30 days |
| `@admin` cooldown (once per minute per chat) | `cache` | 1 minute |

Cache entries can disappear at any time, and the bot still works when they do.

## Limits

- **CAS can't be swept.** It can only be asked about one person at a time, so the sweep covers Countersign; CAS is checked when people join.
- **Removed people aren't banned for good.** They're kicked, so they can rejoin; if they're still listed, they're removed again.
- **Outages let things through (fail-open).** If a list, Google, URLhaus or the domain-age lookup can't be reached, the person or link is let through instead of being removed by mistake.
- **Domain dates aren't always available.** Some country domains don't publish a registration date. Those links skip the age check, but Google and URLhaus still check them.

## Deploying

You need Node.js 18+ and a bot from [@BotFather](https://t.me/BotFather) with **Serverless** turned on.

```sh
npm install
npx tgcloud init       # links the folder; doesn't overwrite these files
npx tgcloud login      # paste the bot token
npx tgcloud push       # deploy
```

Then DM the bot:

```
/claim                       # become the owner
/setkey gsb <Google Safe Browsing API key>
/setkey urlhaus <URLhaus Auth-Key>
```

The bot deletes each `/setkey` message after saving the key. `/status` shows whether the keys are set, and `/check <user id>` checks someone against the lists.

To redeploy after a change: `npm run deploy`. To see logs: `npm run logs`.

## Changing things

Everything adjustable is in [`tgcloud/lib/config.js`](tgcloud/lib/config.js):

- `LEARN_MORE_URL`: the "Learn more" link in the hello. It's a placeholder for now.
- `LISTS`: the spam lists. Add a downloaded list (`kind: 'list'`) or a per-person lookup (`kind: 'lookup'`) here.
- `SHORTENERS`: the short-link domains that get followed.
- `NEW_DOMAIN_DAYS`: how new a website must be to be flagged (default 30).
- `OLD_DOMAINS`: big sites that skip the domain-age lookup.

## Tests

```sh
npm test
```

This runs 53 scenarios against a stand-in for the platform (`test/mock-sdk`), with no Telegram and no network. They cover setup, joins, short links, the sweep and its buttons, `@admin`, and the fail-open behavior.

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
