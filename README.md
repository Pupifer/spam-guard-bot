# Pup & Furry De-Scamming Bot

**[@pupfurryscambot](https://t.me/pupfurryscambot)** is a small, free Telegram group bot that keeps spammers, scam links and reported email addresses out of a chat. [Add it to your group](https://t.me/pupfurryscambot?startgroup=true) · [About the bot](https://pupifer.com/scam-bot)

It runs on [Telegram Serverless](https://core.telegram.org/bots/serverless), so there's no server to look after. It keeps no member lists, no messages and no per-chat settings: it acts on what it sees as it happens. The few things it does keep are listed under [What's stored](#whats-stored).

Questions? Message [@pupifer_dog](https://t.me/pupifer_dog) on Telegram.

## Two ways to run it

**As a regular member (no admin rights needed).** The bot watches and warns. It tells the chat when someone on a spam list joins, and replies to messages with bad links or reported email addresses. Admins do the removing. This is the easy way into a group: nobody has to hand a bot admin powers.

**As an admin with "Ban users" and "Delete messages".** The bot removes listed accounts and bad links itself, and tells the chat when it does.

| Bot's status in the group | Listed person joins | Bad link posted |
|---|---|---|
| Admin with "Ban users" and "Delete messages" | Removed, and the chat is told | Deleted, and the chat is told |
| Admin missing one of those | "⚠️ Heads up: X is on a spam list. I can't remove them, so an admin should." | Replies "⚠️ Careful: this link is… An admin should delete this message." |
| Regular member | Same warning (seen through the "X joined" notice) | Same warning, **if privacy mode is off** (see Deploying) |

Link and join warnings also say which permission would let the bot handle it itself. Email addresses have their own rules, under [What it does](#what-it-does).

## What it does

- **Checks everyone who joins** against the spam lists ([Countersign](https://countersign.chat) and [CAS](https://cas.chat)).
  - Listed accounts are removed (or the chat is warned), with a link for appealing a mistake.
  - Listed people who ask to join through an approval link are declined. This needs admin rights.
  - Someone an admin adds by hand is still checked, but not removed. If they're listed, the bot tells the chat and DMs that admin, with a button to remove them.
- **Checks links** against [Google Safe Browsing](https://developers.google.com/safe-browsing) and [URLhaus](https://urlhaus.abuse.ch), and flags websites with domains registered in the last 30 days. Transferring or renewing a domain, or changing its details, doesn't reset that date.
  - Short links (bit.ly, tinyurl and others) are followed first, to see where they really go.
  - The chat is told what was flagged and who posted it. The domain is written so it can't be clicked, e.g. `evil[.]example`.
  - Edited messages and links hidden behind text are checked too. Bad links from admins get a warning reply but are never deleted.
  - Links found to be bad are remembered for up to a week, shared across every chat, so a repost is handled without new lookups. Clean links aren't remembered: they're checked fresh each time.
- **Checks links by DM.** Anyone can send or forward the bot a link and it replies with a verdict (looks safe, be careful, looks bad, or can't tell) and why. If a check couldn't run, it says so instead of calling the link safe. For file-sharing sites and direct downloads, it says it can't check the file itself. Up to 5 links per message and 10 messages a minute per person.
- **Checks email addresses**, posted in groups or sent by DM. The address is looked up on [StopForumSpam](https://www.stopforumspam.com), and its domain gets the same checks as a link.
  - It also warns when a domain seems to borrow a well-known name, e.g. `paypa1-support.com`.
  - A clean result says "nothing found", never "safe".
  - For Gmail, Outlook and other free providers, the domain says nothing, so it links to sites where people can look deeper themselves.
  - In groups it only speaks up when an address looks bad, with a warning reply. At 10 or more StopForumSpam reports, with StopForumSpam at least 75% confident it's spam, it deletes the message (if it has "Delete messages") and tells the chat why. Admins' messages are never deleted.
  - One report is "be careful" by DM and silence in groups; two or more is "looks bad". The numbers are in `config.js`.
- **`@admin`.** Typing `@admin` (or `/admin`) mentions every admin, so they all get a notification.
- **`/chatid`.** Replies with the group's ID. If the bot is an admin there, it adds a button an admin can tap to run a scam sweep.
- **`/chats` (in a DM).** Opens Telegram's own picker with the groups the bot is in. An admin picks one to run a scam sweep there. Telegram builds the list, so the bot doesn't store or see it. `/scamsweep` in a DM does the same.
- **Catch-up sweep (until Dec 31, 2026).** Sweeps before Dec 23, 2026 could stop early, so each group where the bot is an admin is swept once more when someone next posts. Results go to one of that group's admins. Set by `RESWEEP_UNTIL` in `config.js`.
- **One-time scam sweep** when it first becomes an admin in a group. It looks up everyone on the downloaded lists (Countersign) in the group to catch listed people who were already members. It needs admin because Telegram only reliably lets admin bots look up other members. The results go by DM to an admin, including when nobody is listed. Failed or cut-off batches are redone; if it can't finish, the DM says so.

## Setup flow

1. **Add the bot to the group.** It posts a hello saying what it does in that group:
   - It warns or removes, depending on its permissions.
   - If it's a regular member with privacy mode on, it can't see messages, so it says link checks are off. You can still type `/admin`.
   - If it isn't an admin, the hello has a **⚙️ Let me remove things** button.
2. **Scam sweep.** It runs once per group, when the bot first becomes an admin: right away if it's added as one, otherwise when it's promoted. Telegram reports the old and new status on every change, so nothing has to be remembered. Getting more rights later doesn't rerun it, and there's no command for it in the group. An admin can repeat it by DMing the bot `/chats` and picking the group, by sending `/chatid` in the group and tapping the button, or by DMing the bot `/start sweep_<chat id>`.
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

No member lists, no messages and no per-chat settings. This is everything it keeps:

| What | Where | How long |
|---|---|---|
| Owner's Telegram ID, Google Safe Browsing key, URLhaus key | `kv` | Until changed |
| A copy of each downloaded spam list (public data) | `cache` | Refreshed about every 3 hours; 1 day at most |
| The setup checklist DM's ID, with the group's ID and the admin it was sent to, so it can be edited in place | `cache` | 1 day, then deleted automatically |
| A scam sweep in progress: the group's ID and name, who to report to, and any listed members found so far | Task queue | Until the report is sent, usually a few minutes |
| A running sweep's step number, under a random ID (no chat) | `cache` | 1 hour |
| How many link or email messages someone has DMed in the last minute | `cache` | 1 minute |
| **Until Dec 31, 2026 only:** IDs of groups already picked up by the catch-up sweep, so each is swept once | `kv` | Until Dec 31, 2026 |
| When a domain was registered (public data, by domain name only: no chat, no poster) | `cache` | 7 days |
| A copy of URLhaus's list of malware links from the past 30 days, as fingerprints (public data) | `cache` | Refreshed about every 3 hours; 3 days at most |
| How the last URLhaus download went | `cache` | 3 days at most |
| A link or email check in progress: the links and addresses, who posted them, and which message to reply to (no other message text) | Task queue | About 12 seconds, or up to about a minute if a service stalls |
| That check's answers so far, and whether it finished, under a random ID | `cache` | Up to 5 minutes |
| The bot's own name and username | `cache` | 1 day |
| Links found to be bad, by a hash of the URL only (no chat, no poster) | `cache` | Up to 7 days; a "new domain" result only until the domain turns 30 days old |

Cache entries can disappear at any time, and the bot still works when they do. A missing checklist ID just means a fresh checklist is sent.

## What it sends outside Telegram

The bot runs on Telegram's servers, but its checks ask outside services:

- **CAS:** the user ID of someone being checked.
- **Google Safe Browsing:** the link being checked.
- **URLhaus:** the link being checked, unless it's on the bot's local copy of URLhaus's list.
- **RDAP:** the link's domain. For .com and .net it goes to the registry (Verisign); for others, to rdap.org, which passes it to the right registry.
- **StopForumSpam:** an MD5 hash of an email address being checked, not the address itself. Google, URLhaus and RDAP get only its domain.
- **Link shorteners:** the short link, to see where it goes.

Countersign's list is downloaded in full, so nobody's ID is sent there. No message text, names or chat details are sent to any of them.

## Limits

- **CAS can't be swept.** It can only be asked about one person at a time, so the sweep covers Countersign; CAS is checked when people join.
- **`@admin` has no cooldown.** A cooldown would mean storing something per chat. So someone can trigger `@admin` repeatedly.
- **Removed people aren't banned for good.** They're kicked, so they can rejoin; if they're still listed, they're removed again.
- **Outages let things through (fail-open).** If a list, Google, URLhaus or the domain-age lookup can't be reached, the person or link is let through instead of being removed by mistake.
- **Outside services can stall.** The platform has no timeouts, so one that never answers ends the whole run. Stalls have only been seen after a run's first outside request, so while a check runs, each of its requests is also queued in a run of its own, as a backup. Each check is also retried up to 3 times, 12 seconds apart, reusing the answers it already has. If something still can't be checked, DMs say what; groups stay quiet unless something bad was found.
- **Domain dates aren't always available.** Some country domains don't publish a registration date. Those links skip the age check, but Google and URLhaus still check them.

## Deploying

Telegram Serverless doesn't read from GitHub by itself. The code is uploaded by Telegram's `tgcloud` command-line tool. This repo includes a GitHub Actions workflow that runs that tool for you, so once it's set up, **every push to `main` is tested and then deployed automatically**. You can also deploy from your own computer instead (option B).

### 1. Set up the bot (in Telegram, with @BotFather)

1. Send `/newbot` to @BotFather and follow the prompts to create the bot.
2. Open the bot in @BotFather and turn on **Serverless**.
3. Under **Serverless → CLI Access**, copy the **access token**. It looks like `app123…:…`. It isn't the bot's regular token; it's the one the deploy tool uses. Keep it private.
4. **Privacy mode off** (`/setprivacy` → pick the bot → Disable). This lets the bot check links and see `@admin` as a regular member. With privacy mode on, it only sees ordinary messages in groups where it's an admin. Telegram may only apply this to groups the bot joins afterwards. The tradeoff: every message in every group runs the bot, and members can see that it has access to messages.
5. **Default admin rights for groups:** in the bot's settings, set them to **Ban users** and **Delete messages** only, with everything else off. Telegram then pre-ticks those two when someone adds the bot as an admin.
6. **Command list** (`/setcommands` → pick the bot), then send:
   ```
   admin - Call the group's admins
   chatid - Show this chat's ID
   chats - Pick a group to sweep (in a DM with me)
   ```

### 2. Choose the owner (in this repo)

Only the owner can set the link-check keys. Telegram doesn't let a bot see who created it, so:

- **Recommended:** put your Telegram user ID in `OWNER_ID` in [`tgcloud/lib/config.js`](tgcloud/lib/config.js) and commit it. @userinfobot will tell you your ID. It isn't secret.
- **Or** leave it empty and DM the bot `/claim` right after the first deploy. The first person to send it becomes the owner.

### 3A. Deploy from GitHub (recommended)

1. In this repo on GitHub: **Settings → Secrets and variables → Actions → New repository secret**.
   - Name: `TGCLOUD_TOKEN`
   - Secret: the CLI access token from step 1.3
2. Start the first deploy: **Actions → Test and deploy → Run workflow**. After that, every push to `main` deploys by itself.
3. Each run shows in the **Actions** tab. If a test fails, nothing is deployed. If the secret is missing, the run says so and skips deploying.
4. The repo is the source of truth: each deploy replaces whatever is on Telegram with what's in `main`. If you ever deploy from your computer (3B), push the same change to GitHub too, or the next automatic deploy will undo it.

### 3B. Or deploy from your computer

You need [Node.js](https://nodejs.org) 18 or newer and [git](https://git-scm.com). Type these in a terminal (Terminal on a Mac, PowerShell on Windows), not in Telegram:

```sh
git clone https://github.com/Pupifer/spam-guard-bot.git
cd spam-guard-bot
npm install
npx tgcloud login      # paste the CLI access token when asked
npx tgcloud push       # uploads the bot
```

To deploy changes later, run `git pull` and then `npm run deploy` in that folder. Telegram doesn't keep logs of past runs, so use `/test` and `/update` (below) to see what's working.

### 4. Add the link-check keys (in Telegram, DM the bot)

```
/claim                       # only if you didn't set OWNER_ID
/setkey gsb <Google Safe Browsing API key>
/setkey urlhaus <URLhaus Auth-Key>
/status                      # check both keys are set
```

The bot deletes each `/setkey` message after saving the key. The keys are stored in the bot's own storage on Telegram, not in this repo. `/check <user id>` checks someone against the spam lists. `/update` downloads the offline lists (Countersign and URLhaus) again now; URLhaus allows one download every 5 minutes, so it waits if needed. `/test <domain>` runs each link check and shows which ones answer. Only the owner can use these.

### 5. Add it to a group

Add the bot to a group, either as a regular member (it warns) or as an admin (it removes). It posts a hello and walks the admin who added it through the rest.

## Changing things

Everything adjustable is in [`tgcloud/lib/config.js`](tgcloud/lib/config.js):

- `OWNER_ID`: your Telegram user ID, so you don't need `/claim`.
- `LEARN_MORE_URL`: the "Learn more" link in the hello (currently pupifer.com/scam-bot).
- `LISTS`: the spam lists. Add a downloaded list (`kind: 'list'`) or a per-person lookup (`kind: 'lookup'`) here.
- `SHORTENERS`: the short-link domains that get followed.
- `NEW_DOMAIN_DAYS`: how recently a domain must have been registered to be flagged (default 30).
- `OLD_DOMAINS`: big sites that skip the domain-age lookup.
- `FILE_HOSTS` and `SHARED_HOSTS`: places anyone can upload to, where one bad file doesn't make the whole site bad. `FILE_HOSTS` also get the "can't check the file" note in DMs.
- `EMAIL_BAD_REPORTS`, `EMAIL_DELETE_REPORTS`, `EMAIL_DELETE_CONFIDENCE`: when an email address gets a warning (2 reports) or its message is deleted (10 reports and 75% confidence).
- `FREE_EMAIL`, `BRANDS`, `DEEPER_EMAIL_CHECKS`: free email providers, names scammers borrow, and the sites suggested for a deeper look.
- `RESWEEP_UNTIL`: end date of the catch-up sweep.

## Tests

```sh
npm test
```

This runs 219 scenarios against a stand-in for the platform (`test/mock-sdk`), with no Telegram and no network. They cover both ways of running it, setup, when the sweep does and doesn't run, joins (including people added by admins), short links, the bad-link cache, warnings when the bot lacks permissions, the sweep's buttons, `@admin`, and the fail-open behavior.

## Layout

```
tgcloud/
  handlers/   message, edited_message, chat_member (joins), chat_join_request,
              my_chat_member (bot added / rights changed), callback_query (buttons)
  lib/        config, lists (spam lists), links (link checks), dmlinks (checks by DM), emails, md5, patience (retries when a service stalls), hauslist (local URLhaus list), diag (/test), update (/update), group (joins, @admin, links),
              setup (hello + checklist), sweep (one-time scam sweep), commands (DM), util
  tasks/      sweep (one batch of the scam sweep), probe (one request of a check), recheck (retries for a check that didn't finish), hauslist and spamlists (refresh the local lists), update (one list for /update)
  schema.js   empty on purpose: no database
test/         stand-in sdk and scenarios
docs/         Telegram Serverless SDK reference
.github/      the test-and-deploy workflow
```

## Disclaimer

This bot does its best to catch as much as it can, but it won't catch everything, and it can get things wrong. It relies on public lists and outside services that can be incomplete, out of date or unavailable, so don't treat it as the final word on whether a person, link or email address is safe. "Looks safe", or no warning at all, isn't a guarantee.

You're responsible for what you click, open, download, reply to, share or pay for. If something feels off, don't click it. Ask an admin or check another way first. The bot is free and provided as is, with no guarantees.
