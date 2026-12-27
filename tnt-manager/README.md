# Discord AI Server Bot

You can ask for a change in two ways:

1. **From the chat with Buffy.** Buffy writes a job file. The bot reads it and runs
   it in Discord. It works in every server where the bot is a member.
2. **In a Discord channel.** Mention the bot or use the prefix `!ai`. An AI turns
   the message into a plan. Press **Confirm** to apply it.

Risky actions (delete channel, delete role, kick, ban, delete messages) wait for a
**Confirm** click in Discord. Safe actions run at once for chat jobs.

## Actions

- **Messages:** send a message or an embed (title, text, color, fields, image URL or
  local image in `assets/`).
- **Channels:** create, edit, delete, change permissions.
- **Roles:** create, edit, delete, give to a member, remove from a member.
- **Members:** kick, ban.
- **Messages cleanup:** delete messages in a channel (with optional member or text
  filter).
- **Tickets:** ticket system with a panel, private ticket channels, Close button.
- **Giveaways:** panel with an Enter button, automatic winner pick, early end, reroll.

## 1. Create the Discord bot

1. Open https://discord.com/developers/applications and click **New Application**.
2. Open the **Bot** tab, click **Reset Token** and copy the token.
3. On the same page, turn on **Message Content Intent** and click **Save Changes**.
   The bot cannot read your messages without this.
4. Run `npm install`.
5. Run `npm start`. The console prints an invite link with the right permissions.
6. Open the link and add the bot to your server.

`DISCORD_TOKEN` comes from Freebuff secrets (Settings → Project settings → Secrets).
Do not put it in a file.

The needed permissions are: View Channels, Send Messages, Embed Links, Attach Files,
Read Message History, Manage Channels, Manage Roles, Manage Messages, Kick Members
and Ban Members. Keep the bot's role above the roles it must manage in
**Server Settings → Roles**.

## 2. Chat jobs (ask Buffy here)

Buffy writes `jobs/inbox/<id>.json`:

```json
{
  "id": "j_example",
  "prompt": "post an embed in #news",
  "summary": "Post the news embed in #news in all servers.",
  "guild": null,
  "notifyChannel": null,
  "actions": [
    {
      "type": "send_message",
      "channel": "#news",
      "embed": { "title": "News", "description": "Hello!", "color": "#5866f2" }
    }
  ]
}
```

- `guild`: a server name or ID. Empty or missing = every server where the bot is.
- `notifyChannel`: channel for the Confirm message. Empty = the bot picks a channel.
- The bot moves the result to `jobs/done/<id>.json`. It shows each step with ✅ or ⚠️.
- Put local images in `assets/`. Use `"imageFile": "assets/banner.png"` in the embed.
- A job stays in the inbox until the bot runs. Start the bot with `npm start`.

## 3. Prompts typed in Discord

Mention the bot or use the prefix `!ai` in a channel:

```text
@Bot make a ticket system for support and reports
@Bot start a giveaway for Discord Nitro in 1 hour with 2 winners
@Bot send an embed in #news with title News and text Hello
@Bot create a role called VIP, red color
```

The bot replies with a **Plan preview** and two buttons: **Confirm** and **Cancel**.
Only the person who sent the request can press the buttons. The plan expires after
10 minutes.

This path needs an AI key. The bot calls any OpenAI-compatible chat API. Put these
in `.env`: `AI_API_KEY`, `AI_BASE_URL` (default `https://api.openai.com/v1`),
`AI_MODEL` (default `gpt-4o-mini`). Without a key, the built-in parser understands
only simple ticket and giveaway requests.

## Web dashboard

The dashboard runs inside the bot. It needs no extra package.

1. Set `DASHBOARD_PASSWORD` to a long private password in the host environment.
2. Start the bot. The console shows `Web dashboard listening on port ...`.
3. Open the server address and port from the host panel in a browser.
4. Log in with the password, then pick a Discord server.

What you can do from the dashboard:

- **Overview:** member count, posted panels, tickets, giveaways, applications and trap history.
- **Panels:** change the title, text, color or channel of any built-in panel and press Apply.
- **Custom panels:** make a new panel (title, text, color, fields, link buttons, Verify/Apply button), pick a channel, and press Post. It goes to the channel at once. Edit or delete it later.
- **Tickets:** make a ticket system with types, view open tickets, close a ticket, delete a system.
- **AutoMod:** all filters, punishments, raid limits, word list, exempt channels and roles.
- **Features:** member welcome on/off and channel, member logs on/off and channel, trap channel on/off.
- **Announcements:** send now or schedule later, as a plain message or a TNT card.
- **Giveaways:** start, end now, and reroll.
- **Invite Tracker:** tracked joins with the inviter and invite code, an inviter leaderboard (total, last 7 days, last 30 days), active server invites, create an invite link, copy it, and revoke an invite.
- **Roles Configuration:** join roles (roles given when a new member joins) and role connections (when a member gets role A, the bot also gives role B; optional removal when role A is removed).
- **Verification:** verify panel settings — open/closed switch, role given on verify, panel channel, title, text, card color, Verify button label, emoji and color, extra link buttons, and the private message after verify (`{role}` and `{roleName}` tokens). Save can post or update the verify panel at once.
- New members need the Server Members Intent for join roles and role connections. The bot needs **Manage Roles** for both.
- **Recruitment:** applications, cooldowns (remove), warnings (clear), trap triggers.

A bot restart never posts a panel again. The bot saves each panel message id
and a content fingerprint in `data/state.json`. On start it only updates a panel
when its text or code changed, and it never posts a panel that already exists.
Missing panels are posted from the dashboard.

Dashboard settings: `DASHBOARD_PASSWORD`, `WEB_PORT` (empty on Wispbyte, the host
sets `PORT`), `WEB_ENABLED=false` to turn it off.

## Settings

All settings are in `.env` (see `.env.example`):

- `ADMIN_ROLE_IDS` - extra role IDs that may use the bot and confirm chat jobs, in
  addition to members with the **Manage Server** permission.
- `REQUIRE_MANAGE_SERVER=false` - let every member use the bot and confirm jobs.
- `ALLOWED_CHANNEL_IDS` - only listen in these channels.
- `GUILD_ID` - only work in this server (for Discord prompts; chat jobs still use
  all servers).
- `PREFIX` - message prefix, default `!ai`.
- `JOBS_DIR`, `JOB_POLL_MS` - job folder and check interval.

## Limits

- A plan has at most 20 actions.
- A ticket panel has 1 to 5 buttons.
- A giveaway lasts 1 minute to 7 days, with 1 to 20 winners.
- The bot can only do what its Discord permissions allow.
- A Confirm message in Discord works while the bot is running. After a restart, an
  old Confirm button says it is no longer active; send the request again.
- State (panels, tickets, giveaways, entries) is saved in `data/state.json`.
  Giveaway timers resume when the bot starts again.
- The bot process must stay running.

## Always-on host (Fly.io)

The bot can run on a small Fly.io machine, so it stays online when this chat machine
stops. The repo has `Dockerfile`, `.dockerignore` and `fly.toml` for this.

What it costs: one `shared-cpu-1x` 512 MB machine ($3.69/month) and one 1 GB volume
($0.15/month). A personal Fly.io account gets $5 of free usage each month, with a
card on file. That covers this size.

Set up once (needs a Fly.io account and a Fly API token saved as the Freebuff
project secret `FLY_API_TOKEN`):

```bash
export PATH="$HOME/.fly/bin:$PATH"
export FLY_API_TOKEN="$FLY_API_TOKEN"
fly apps create tnt-manager-bot
fly volumes create tnt_data --region fra --size 1 -a tnt-manager-bot
printf 'DISCORD_TOKEN=%s\n' "$TNTManager" | fly secrets import -a tnt-manager-bot
fly deploy -a tnt-manager-bot --ha=false
fly logs -a tnt-manager-bot
```

Notes:

- The token is sent to Fly from the Freebuff secret. It is not saved in a file.
- State is saved in `/data/state.json` on the volume. It survives restarts and deploys.
- Chat jobs still use the local `jobs/` folder in this chat machine. On the host,
  the bot serves Discord buttons, tickets, giveaways and cooldowns. It does not
  read chat job files from this machine.
- Run only one copy of the bot at a time. Stop the local bot before you start the
  host copy, or stop the host copy with `fly scale count 0 -a tnt-manager-bot`.

## Free host (Wispbyte)

Free 24/7 host with no card: 512 MB RAM, 1 GB disk. You must log in to the
panel at least once every 14 days. If you miss it, the server stops.

The file `tnt-manager.zip` holds the files to upload: `package.json`,
`package-lock.json`, `src/`, `assets/`, `data/`, `jobs/`, `README.md` and
`.env.example`. No secrets are in the zip, and `data/state.json` is not in it.
The bot keeps its state in `data/state.json` on the host. Do not delete that
file when you upload a newer zip.

Set up once:

1. Sign up at <https://wispbyte.com/client> and create a free **Node.js** server.
2. Open **Files**, upload `tnt-manager.zip`, select it, and choose **Unarchive**.
   Choose overwrite if old files already exist.
   `package.json` and `src/index.js` must sit in the server root (`/home/container`).
   If they are inside a subfolder, select all and move them up.
3. Open **Startup** and set **Startup Command** to `node src/index.js`.
4. In **Startup**, set the environment variable `DISCORD_TOKEN` to the bot token.
   Do not put the token in a file. Also set `MESSAGE_CONTENT_INTENT=true` after you
   turn on **Message Content Intent** in the Developer Portal. Leave `GUILD_ID`
   empty so the bot works in all TNT servers.
5. Add the environment variable `DASHBOARD_PASSWORD` with a long private password
   for the web dashboard. Leave `WEB_PORT` empty on Wispbyte.
6. Stop the local bot, then open **Console** and press **Start**.
7. Wait for `Logged in as ...` and `Web dashboard listening on port ...` in the
   console. The bot creates the `🪤・anti-raid` trap channel under the "get started"
   category if it does not exist, and posts its panel only when the channel is new.
8. Open the server address and port shown in the host panel (the server's
   allocation) in a browser. Log in with `DASHBOARD_PASSWORD`, then pick the
   TNT server.

Notes:

- Run only one copy of the bot at a time.
- One Discord bot per server (their rules).
- If the console says a module is missing, add `discord.js dotenv` to the
  **Additional Node Packages** field and start again.
- State is saved in `data/state.json` on their disk. Download it before you
  upload a newer zip, so tickets, cooldowns and the saved panel message ids are kept.
- If the dashboard does not open, check that the host shows a port/allocation for
  the server and that `DASHBOARD_PASSWORD` is set.
- Chat jobs still use the local `jobs/` folder in this chat machine.

## Run the checks

```bash
npm test
```
