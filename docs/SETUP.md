# Setup

## Run locally

Requirements: Node 22, pnpm 10 (`corepack enable`), Docker (for Postgres).

```bash
pnpm install
docker compose up -d postgres
cp .env.example .env              # set ADMIN_TOKEN; AGENT_RUNNER=echo to try without a model
pnpm --filter @cc/server dev      # API on :8080 (reads ../../.env)
pnpm --filter @cc/web dev         # PWA on :5173, proxied to the API
```

Open http://localhost:5173. The first time, it shows **Set up Command Centre**: paste your
`ADMIN_TOKEN` and choose your email and password (see "Authentication" below).

With `AGENT_RUNNER=claude-code`, the server runs your local `claude` CLI. You need to be logged
in, or have `CLAUDE_CODE_OAUTH_TOKEN` set.

Checks: `pnpm typecheck`, and `TEST_DATABASE_URL=postgres://cc:cc@localhost:5432/cc_test pnpm test`.
Create the `cc_test` database first. Without `TEST_DATABASE_URL`, the server integration tests are skipped.
To look at the app with something in it but no model and no real accounts, run the demo: an
empty database, a pretend Odoo and a pretend agent that answers a few kinds of message the way a
real one does (tools, a card, a proposal). `pnpm --filter @cc/web build`, then
`DEMO_DATABASE_URL=postgres://cc:cc@localhost:5432/cc_demo pnpm --filter @cc/server exec tsx scripts/demo.ts`
and open the address it prints. `DEMO_REAL=sonnet` uses this machine's `claude` sign-in instead of the pretend agent.

The sign-in browser test (`apps/server/test/auth.browser.test.ts`, Playwright) also needs Chromium
at `PW_CHROMIUM` (default `/opt/pw-browsers/chromium`) and a built PWA; `pnpm test` builds the PWA
first, and the test is skipped when Chromium is missing.

## Deploy to Railway

1. **New project → Deploy from GitHub repo** → `desktopmachineshop/command-centre-`. Railway
   picks up `railway.json` and builds the `Dockerfile`.
2. **Add a Postgres service.** Reference its `DATABASE_URL` from the server's variables.
3. **Add a volume** to the server, mounted at `/data`. It holds agent workspaces, media and
   Claude Code's config.
4. **Set the variables** (see `.env.example`):
   - `ADMIN_TOKEN`: `openssl rand -hex 32`. You paste it once, at first-run setup; after that
     it is for automation and MCP (see "Authentication").
   - `CLAUDE_CODE_OAUTH_TOKEN`: run `claude setup-token` on your PC (logged in to your Claude
     subscription) and paste the token. This is what lets the server drive Claude Code headless
     on your subscription.
   - `ANTHROPIC_FALLBACK_API_KEY` (optional): used only when the subscription hits its usage limit.
   - `AGENT_ROUTE` (optional): `claude` (default), `codex` (your ChatGPT plan, through Codex),
     `gemini` (Google AI Studio), or a chain such as `claude-then-gemini` or
     `codex-then-claude-then-gemini`. Usually set on the Accounts page instead.
   - `GEMINI_API_KEY` (optional): a Google AI Studio key, for the Gemini agent. `GEMINI_MODEL`
     picks the model (default `gemini-pro-latest`).
   - `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`: `npx web-push generate-vapid-keys`.
   - `WEBHOOK_SECRET`: `openssl rand -hex 24`, if you'll use webhook ingress.
5. **Generate a domain** under Settings → Networking. That URL is your command centre.
6. Keep **one replica**. Live updates, run tokens and sign-in rate limits are held in memory in Phase 0.
7. **Open the URL and create your account** (first-run setup, below).

### Keeping the Railway bill down

Railway bills memory and CPU by the minute, and the server runs all the time (mail, reminders and
schedules need it), so what it holds while idle is most of the bill. Its idle footprint should be a
few hundred MB:

- **The self-hosted voices run in their own process** (`packages/voice/src/local/host.ts`), which
  exits ten minutes after the last sentence. A voice model loaded in the server's own process never
  gave its memory back (it climbed from 0.6 to 2 GB over four days), so don't load models there.
- **Lessons are written and recorded on demand.** The daily 05:40 lesson schedule is off (turn it
  back on from Businesses), and the server records a lesson only when you choose
  **Record now**. Otherwise the device you're on reads it.
- **The task queue sleeps between tasks.** pg-boss is woken by Postgres LISTEN/NOTIFY when a task
  is queued and otherwise polls every 30 seconds.
- **File cache is handed back every 10 minutes.** Linux keeps a program's file in memory after it
  exits, and Railway bills for it: a one-minute agent run used to leave about 380 MB (mostly the
  Claude Code binary) on the meter for up to three hours. `apps/server/src/file-cache.ts` lets go of
  the agent CLIs and voice models once nothing is using them.
- `MALLOC_ARENA_MAX=2` (in the `Dockerfile`) keeps freed memory from lingering as fragmentation.
- Set a memory limit on the service (Settings → Resource limits; 2 GB is plenty) as a safety cap.
- To see where it goes: the service's Metrics tab, and the `[voice] … MB` lines in the logs.

## Authentication

You sign in to the app with your **email and password** (plus an optional authenticator code).
The server keeps you signed in with a session cookie for 90 days, extended each time you use the
app, so on the phone and PCs you rarely need to sign in again.

### First-run setup on Railway

While the server has no users, opening the URL shows **Set up Command Centre**:

1. Paste the `ADMIN_TOKEN` from the server's Railway variables. This proves the server is yours,
   so a stranger who finds the URL first can't claim it. You only need it this once.
2. Enter your name, email and a password (at least 10 characters), then **Create account**.

You're signed in straight away. After that the setup screen is gone for good: setup is refused
once any user exists, even with the admin token.

You can also create the first user from your PC instead (next section).

### Sign in with DMSid (optional)

DMSid (`https://id.desktopmachineshop.com`) is the one login for the DMS products. Command Centre
can use it as well as the email and password, **for Dave only**:

- Only `dave@desktopmachineshop.com` may sign in this way (`DMSID_ALLOWED_EMAILS` in
  `apps/server/src/accounts/dmsid.ts`, deliberately code, not a variable). Any other DMSid is
  refused, even one with a matching Command Centre user.
- DMSid must vouch for the address (`email_verified: true`): a DMSid that merely typed Dave's
  address in, unconfirmed, is refused.
- It signs in the **existing** Command Centre user with that address; it never creates one.
- Two-factor still applies: with it on, the app asks for the authenticator code after DMSid.
- On DMSid's side the app is registered **private** (`allowedEmails`), so DMSid refuses anyone
  else before they get here, and its pages never show Command Centre to anyone else.

To turn it on:

1. Register the app at DMSid (its operator API, `OPS_TOKEN`):

   ```bash
   curl -X POST https://id.desktopmachineshop.com/ops/api/clients \
     -H "Authorization: Bearer $OPS_TOKEN" -H 'content-type: application/json' \
     -d '{"id":"command-centre","name":"Command Centre",
          "redirectUris":["https://command.desktopmachineshop.com/api/auth/dmsid/callback"],
          "allowedEmails":["dave@desktopmachineshop.com"]}'
   ```

   The redirect address is `<PUBLIC_BASE_URL>/api/auth/dmsid/callback`, exactly. The answer shows
   the client secret once.
2. Set `DMSID_CLIENT_SECRET` to it in the server's Railway variables (and `PUBLIC_BASE_URL`, if
   it isn't set already). `DMSID_ISSUER` and `DMSID_CLIENT_ID` default to DMSid and
   `command-centre`.

The sign-in screen then shows **Sign in with DMSid**. Without the secret it isn't offered and
`/api/auth/dmsid*` answers 404. The round trip uses PKCE, `state` (bound to the browser by a
short-lived cookie) and `nonce`; the ID token's signature, issuer, audience and expiry are checked
against DMSid's published keys.

### Users from the command line: create, reset a password

The `user:*` scripts run against the database directly. Each one asks for the password twice
without echoing it (or reads it from stdin when piped), so it never lands in your shell history.

```bash
pnpm --filter @cc/server user:create -- --email dave@desktopmachineshop.com --name Dave
pnpm --filter @cc/server user:reset-password -- --email dave@desktopmachineshop.com
pnpm --filter @cc/server user:reset-password -- --email dave@desktopmachineshop.com --disable-2fa   # lost your phone
pnpm --filter @cc/server user:list
```

They use `DATABASE_PUBLIC_URL` if set, then `DATABASE_URL` (or `CC_DATABASE_URL` to force one).
Against Railway, from a clone of the repo on your PC with the [Railway CLI](https://docs.railway.com/guides/cli)
linked to the project (`railway link`):

```bash
railway run --service Postgres -- pnpm --filter @cc/server user:reset-password -- --email dave@desktopmachineshop.com
```

`--service Postgres` gives the script the database's public URL, which is reachable from your PC
(the server's own `DATABASE_URL` is a private-network address). Alternatively, open a shell in
the server container with `railway ssh` and run `node dist/cli.js reset-password --email ...`.

A reset clears any lockout and signs you out on every device.

### Two-factor authentication (optional)

**Settings → Two-factor authentication → Set up two-factor** shows a QR code. Scan it with an
authenticator app (1Password, Google Authenticator, Authy, ...). On the phone itself, tap **Open
in your authenticator app** or type the key shown under the QR code. Enter the 6-digit code to
turn it on.

You then get **ten recovery codes**, shown once. Keep them somewhere safe (a password manager).
Each one works once in place of a code. If you lose the phone and the codes, reset with
`user:reset-password -- --disable-2fa` as above. Turning two-factor off needs your password.

### Devices and passwords

- **Settings → Signed-in devices** lists each session (browser, IP, last active). **Sign out**
  ends that device's session at once, including its live connection.
- **Settings → Change password** needs the current password and signs out every other device.
- **Settings → Sign out** ends this device's session only.
- After five wrong passwords or codes, an account is locked for 15 seconds, then 30, 60 and so
  on, doubling up to 15 minutes. An IP that keeps failing is slowed the same way. The error never
  says whether the email or the password was wrong. If you lock yourself out, wait, or reset the
  password from the CLI.

### What the admin token is still for

`ADMIN_TOKEN` is the key for machines, not for you day to day:

- **API automation**: `Authorization: Bearer <ADMIN_TOKEN>` works on every `/api` route, as in
  the `curl` examples below. Bearer requests don't need the CSRF header.
- **MCP**: `claude mcp add ... --header "Authorization: Bearer <ADMIN_TOKEN>"` for the brain, Odoo
  and actions endpoints. `/mcp/*` doesn't accept the session cookie.
- **First-run setup**, once.
- **"Use an admin token instead"** on the sign-in screen: the old token sign-in, kept for
  advanced use (for example pointing the app at a different server). That token is stored in the
  browser until you sign out.

The desktop app links by signing in and gets its own token (see "Desktop app & worker"). A worker
run by hand uses `WORKER_TOKEN` (or `ADMIN_TOKEN` if that isn't set), as before. Rotating
`ADMIN_TOKEN` (change the variable and redeploy) doesn't sign anyone out.

### How it works (security notes)

- Passwords are hashed with scrypt (N=2^15, r=8, p=1, a random salt per user). The parameters are
  stored with each hash, so they can be raised later: older hashes are upgraded at the next sign-in.
- The session cookie is `HttpOnly`, `SameSite=Lax`, lasts 90 days from last use and, over https,
  is `Secure` and named `__Host-cc_session`. Railway terminates TLS, so https is detected from
  `X-Forwarded-Proto`. Only a SHA-256 of the session token is stored in the database.
- Requests that change something with the cookie must send `X-CC-Request: 1` (the app always
  does) or come from the same origin. Bearer-token requests are exempt.
- Sign-in rate limits key on the client IP taken from `X-Forwarded-For`, counting
  `TRUSTED_PROXY_HOPS` (default 1, Railway's edge) from the right, so a spoofed header can't dodge
  them. Set it to `0` if nothing sits in front of the server.
- TOTP follows RFC 6238 (SHA-1, 6 digits, 30 s), accepts one step either side for clock drift,
  and refuses a code that was already used. The secret is stored in the database unencrypted.

### First check after deploying

In the app's Chat tab, send: `Search the brain for anything about shipping, then propose a
journal entry saying the command centre is live.`

The task should show brain tool calls in its transcript, and a `brain.journal` proposal should
appear under Approvals. If the run fails, its error is on the task page.

## Accounts page (sign-ins for every platform)

**Accounts** (sidebar → System → Accounts; on the phone **More → Accounts**) is where every
platform sign-in lives: Claude, the Anthropic API, Jev, OpenAI, ElevenLabs, Odoo, Sendcloud, email inboxes,
Google (Calendar and Drive), Instagram, Threads, X, Reddit (through an API app, or with your own
login and no app: see "Reddit without a developer app", or from a Chrome window on your PC: see
"Reddit from your own PC"), YouTube and Discord. Saving applies
straight away; only the changed integration restarts, and nothing redeploys.

- **Secrets are encrypted** in the database (AES-256-GCM). The key is generated into
  `DATA_DIR/credentials.key` on the Railway volume the first time, or set `CREDENTIALS_KEY`
  (64 hex characters, `openssl rand -hex 32`) to keep it in Railway instead. The page only
  ever shows `••••1234`; leave a secret field blank when editing to keep what's stored.
- **Values already in Railway** show as *From Railway*. Press **Move into app** (or just
  **Edit**), check it still works, then delete the variable from Railway.
- **Test** checks a sign-in against the real service and records the result on the card.
- **Connect** buttons sign in with the platform instead of pasting tokens. Each needs a one-time
  developer app (the **Developer apps** section on the page). Register these redirect addresses,
  using your `PUBLIC_BASE_URL` (e.g. `https://command.desktopmachineshop.com`):

  | Platform | Developer app | Redirect address |
  |---|---|---|
  | Google (Calendar + Contacts + Drive) | Google Cloud Console → Credentials → OAuth client, type **Web application** | `/oauth/google/callback` |
  | Gmail inbox | the same Google client (enable the **Gmail API**) | `/oauth/gmail/callback` |
  | YouTube | the same Google client (enable YouTube Data API v3) | `/oauth/youtube/callback` |
  | Instagram | Meta app → Instagram → API setup with Instagram login → Business login settings | `/oauth/instagram/callback` |
  | Threads | Meta app → Threads use case → Settings | `/oauth/threads/callback` |
  | X | developer.x.com → app → User authentication settings: OAuth 1.0a, Read and write | `/oauth/x/callback` |
  | Reddit | reddit.com/prefs/apps → create a **web app** | `/oauth/reddit/callback` |
  | Outlook / Hotmail | First you need a Microsoft directory: since mid-2024 a personal Hotmail/Outlook login can't register apps on its own (the portal says *"The ability to create applications outside of a directory has been deprecated"*). If you have a Microsoft 365 business login, sign in to the Azure portal with that. Otherwise sign up for a free Azure account at azure.microsoft.com/free with your Hotmail login (it asks for a card to verify you; app registrations are free and nothing is charged), which creates a directory. You don't need the Microsoft 365 Developer Program. Then Azure portal → Microsoft Entra ID → App registrations → New registration: *Accounts in any organizational directory and personal Microsoft accounts*, platform **Web**. Then Certificates & secrets → New client secret (copy the **Value**), and API permissions → Add → APIs my organization uses → **Office 365 Exchange Online** → Delegated → `IMAP.AccessAsUser.All` and `SMTP.Send`, and **Microsoft Graph** → Delegated → `Mail.Send` (sending) | `/oauth/microsoft/callback` |

  Google: set the consent screen to **In production**, or the sign-in expires after 7 days.
  The old desktop-type client from `google:auth` can't be used for Connect; create a Web
  application client (the old refresh token keeps working until you reconnect).
- **Instagram and Threads** tokens last 60 days. The server renews them every night once they
  have under 15 days left, and sends an alert if renewal fails or a week is left.
- **Claude:** press **Connect** on the Claude card (works from the phone). The server runs
  `claude setup-token`; open the sign-in link, sign in to claude.ai, and paste the code it shows
  back into the dialog. The token is saved encrypted and agents switch from `echo` to
  `claude-code`. Alternatively run `claude setup-token` on a computer and use **Paste a token**.
- **ChatGPT (Codex):** press **Connect** on the ChatGPT (Codex) card. The server runs
  `codex login --device-auth`; open the sign-in link, sign in to ChatGPT and enter the one-time
  code the dialog shows. The dialog closes once you've signed in, and the sign-in file is saved
  encrypted. Alternatively run `codex login` on a computer and use **Paste auth.json** with the
  contents of `~/.codex/auth.json` (a ChatGPT sign-in; an API-key one is refused). Codex keeps
  its sign-in in `/data/codex` and refreshes it there; refreshed tokens are saved back to the
  Accounts entry.
- **Google AI Studio (Gemini):** create a key at https://aistudio.google.com/apikey and paste it
  on the Google AI Studio (Gemini) card; **Test** checks it against the chosen model. Gemini runs
  through the Gemini API with the agents' MCP tools, but has no shell, so a coding task (one that
  needs Bash) moves on to the next agent in the route. Conversations are kept in
  `/data/gemini/sessions` so replies continue them.
- **Agent route:** up to three agents in order (**Run agents on**, **Then**, **Finally**). The next
  one takes over when the one before hits its usage limit, isn't connected or can't do the task,
  or fails before it has used any tool. A run that fails after it has used tools is not retried
  elsewhere, so nothing it started is done twice. The Anthropic fallback key is always last, and
  only at a limit or when none of the route could run.
- **Stays in Railway:** `DATABASE_URL`, `ADMIN_TOKEN`, `WORKER_TOKEN`, `WEBHOOK_SECRET`,
  `PUBLIC_BASE_URL`, the push (`VAPID_*`) keys and `CREDENTIALS_KEY`: the server
  needs them before it can read the database. The page lists them read-only.
- Every change is recorded (who, what, when) in the `integration_audit` table.
- Switching **file storage** between the volume and Drive takes effect after the next restart
  (Railway → server → Restart); a new Google sign-in for Drive applies at once.

Agents never see these credentials: the Claude process gets only its own token and basic system
variables, not the server's environment.

The env-var instructions in the sections below still work and are the fallback.

## Shipping (Sendcloud)

Connect Sendcloud and each business's daily digest gets a **Shipping (Sendcloud)** section, and
its push headline counts what was delivered, what is in transit and any problems
(e.g. `Desktop Machine Shop: 3 done, 2 delivered, 5 in transit, 1 shipping problem, $0.40`).

1. In Sendcloud: **Settings → Integrations → Sendcloud API → Connect**, name it (e.g. Command
   Centre) and copy the **public key** and **secret key**.
2. In the app: **Accounts → Sendcloud → Add account**, pick the business, paste both keys, then
   **Test**. (Or set `SENDCLOUD_PUBLIC_KEY`, `SENDCLOUD_SECRET_KEY` and optionally
   `SENDCLOUD_VERTICAL`, default `dms`, in Railway.) Add one account per Sendcloud login if the
   businesses ship from separate ones.

The digest reads Sendcloud live when it is written (parcels updated in the last 30 days), so
nothing is polled during the day. It lists:

- **Needs a look**: delayed, failed delivery attempts, exceptions, returns to sender, failed
  announcements, and parcels in transit with no tracking update for 5 days or more.
- **Not picked up by the carrier yet**: labels made over a day ago that the carrier hasn't scanned.
- **Waiting at a pickup point**, **Delivered today** and **In transit**, each with the order
  number, recipient, carrier and a tracking link.

If Sendcloud can't be reached the digest still goes out, with the error in its Shipping section.
The assistant also gets read-only `sendcloud` tools (`find_parcel` by order or tracking number,
`recent_parcels`) on DMS work, and on any work Dave started, so "where is my order?" replies use
the carrier's latest status. Nothing is ever created or changed in Sendcloud.

### Tracking notes on Odoo delivery orders

With Odoo connected too, Command Centre checks Sendcloud at 08:00, 12:00 and 17:00 (`DAY_TIMEZONE`)
and logs an **internal
note** on the parcel's delivery order (`stock.picking`) when something worth knowing happens:

- 🚚 on its way (the carrier has picked it up)
- 📍 waiting at a pickup point
- ✅ delivered, with when and how many days it took
- ⚠️ a delivery problem (a failed attempt, delay, exception, return to sender), and again if the
  problem changes
- ✖️ label cancelled
- ⏳ no tracking update for 5 days (once per stall)

Small steps in between, such as "Sorted" or "Being sorted", don't get a note. Notes are staff-only:
the customer is never emailed. The delivery order is found by tracking number first, then by
Sendcloud's order number as the picking's name or origin (e.g. `S00042`). A parcel with no match is
skipped and logged.

The first check only records where parcels are, so nothing old is posted. The same happens after more
than two days without a check (e.g. the server was down). Turn notes off for an account with **Log
tracking updates in Odoo** on its Sendcloud card. The daily digest is unaffected either way.

## Gym (openGym)

[openGym](https://github.com/DuarteSantos8/openGym) is an open-source gym tracker (web app, iPhone,
Android, watches) that Dave self-hosts. Connect it and the assistant can answer from his workouts,
PRs, weigh-ins and body measurements ("how did training go this week?", "what did I bench last
Tuesday?", "how's my waist doing?"). Nothing is ever logged or changed in openGym.

1. Run openGym somewhere with **https** (see "Hosting openGym on Railway" below). Sign in and log
   a workout or a weigh-in so there is a profile to read.
2. In openGym: **Settings → Pair the mobile app**. It shows an 8-character code that lasts 5 minutes.
3. In the app: **Accounts → openGym**, enter the address (e.g. `https://gym.example.com`) and paste
   the code, then **Save** within the 5 minutes. Command Centre swaps the code for a token at once,
   saves the token in place of the code, and the card shows "Paired with openGym as ..." or why it
   failed. openGym keeps unused codes in memory only, so a code made before openGym restarts is gone:
   make a new one. openGym renews the token while it is in use
   (it lasts `SESSION_DAYS`, 90 by default), and the renewed one is saved too.

**Sign out everywhere** in openGym revokes the token: pair again and paste the new code. With
`OPENGYM_URL` and `OPENGYM_TOKEN` in Railway instead, the token must be a token, not a code
(Railway variables can't be updated by the server), and it has to be replaced by hand before it
expires, so prefer the Accounts page.

The tools (`/mcp/opengym`, on Personal work and on any work Dave started): `training_summary`,
`list_workouts`, `get_workout`, `get_bodyweight` and `get_measurements`. Exercise names come from the profile's own
exercises, then openGym's public catalogue on GitHub (one small file per exercise, cached).

### Hosting openGym on Railway

**Not running.** The two services below were deleted on 9 December 2026 to save cost, and the
Accounts page has no openGym account, so `/mcp/opengym` is off. Their volume `opengym-data` (the
workouts and weigh-ins) was left in the `command-centre` project, detached, unless it has since
been deleted. To bring openGym back, recreate the services as below from Dave's fork
`desktopmachineshop/openGym`, branch `railway` (see `docs/plans/health-and-money.md` for why a
branch), mount that volume on `opengym-api` at `/data`, then pair it again (steps above). On a new
web domain, set `RP_ID` and `ORIGIN` to it; passkeys made on the old one no longer work (see below).

- **opengym-api**: root directory `/api` (builds `api/Dockerfile`), volume `opengym-data` at
  `/data`, no public domain. Variables: `PORT=3000`, `DATA_DIR=/data`, `TRUST_PROXY=1`,
  `RP_NAME=openGym`, `RP_ID` and `ORIGIN` set to the web domain, `FIRST_USER_ADMIN=1`,
  `PASSWORD_LOGIN=1`, `ALLOW_GUEST=0`. Health check `/api/health`.
- **opengym-web**: repo root, Dockerfile `web/Dockerfile`, public domain on port 8080.
  Variables: `NGINX_PORT=8080`, `PORT=3000` (the api's port, which openGym's nginx template
  reads), `BACKEND=opengym-api.railway.internal`, `RESOLVER=[fd12::10]` (Railway's private DNS).
  **No Railway health check**: Railway probes the port in `PORT`, which here is the api's port,
  so a health check on this service always fails.

Two Railway quirks the fork works around:

1. Railway refuses any Dockerfile with a `VOLUME` instruction, and `api/Dockerfile` has one in its
   optional coach stage. The fork's `railway` branch comments it out (one commit, not for upstream).
2. openGym's web image uses `PORT` for the api's port, while Railway treats `PORT` as the
   service's own port. Hence no health check on the web service, as above.

Passkeys are tied to the domain (`RP_ID`). If openGym moves to a custom domain later, change
`RP_ID` and `ORIGIN`; passkeys made on the old domain stop working, so set a password in
openGym first (Settings), which keeps working.

## Triage

Every event goes through a chain of triagers, cheapest first. The first answer at or above
`TRIAGE_MIN_CONFIDENCE` (default 0.7) wins. If none is that confident, the most confident one is
used, and with no answer at all the event goes to the agent in the `personal` vertical.

1. **Rules** (always on, free): chat, cron, and events whose ingress already set a vertical.
2. **Jev** (set `JEV_API_KEY`): TypeSafe's decision model. One `POST /v1/systemone` call asks
   for the vertical (a Choice), the intent (a Choice over `vertical/intent` pairs), urgency
   (a Score) and three yes/no Nouls (noise, FYI-only, simple). Those pick the route: `drop`,
   `file`, `cheap-agent` or `agent`. To go through a LiteLLM proxy, set
   `JEV_BASE_URL=http://<proxy>/typesafe` and use the LiteLLM key as `JEV_API_KEY`.
3. **Claude Haiku** (set `ANTHROPIC_TRIAGE_API_KEY`): the fallback when Jev is down or unsure.
   It costs about $0.10 per million input tokens and uses its own key, separate from the agent's
   `ANTHROPIC_FALLBACK_API_KEY`.

Model triagers fail soft. On an error or timeout they return nothing, the chain moves on, and
the server logs a `[triage]` warning.

**Measure accuracy before trusting `auto` policies.** The target is ≥90% intent accuracy:

```bash
JEV_API_KEY=... pnpm --filter @cc/triage eval fixtures/dms-sample.jsonl --triager jev
# --triager chain|rules|jev|haiku   --json   --fail-under 0.9
```

It prints vertical, intent and route accuracy, the mistakes (expected → got), latency, and
estimated cost. Each event is a real, billed call. A fixture is one JSON line:
`{"event": {"source": "email", "kind": "message", "title": "...", "payload": {"from": "...", "text": "..."}}, "expected": {"vertical": "dms", "intent": "order-status", "route": "cheap-agent"}}`.
`fixtures/dms-sample.jsonl` holds synthetic examples. For a real measure, export a few hundred
past shop emails into the same format.

## Phone (PWA)

Open **https://command.desktopmachineshop.com** on your phone and sign in with your email and
password (and the code from your authenticator app, if two-factor is on). You stay signed in for
90 days from the last time you used it. No token is stored on the phone; the session is an
HttpOnly cookie.

### Install on Android

1. In Chrome, tap **Install** on the "Install Command Centre" card at the top of the Inbox, or
   **More → Install app**, or **Settings → App → Install app**. If none of these show, use
   Chrome's **⋮ → Install app** (or **Add to Home screen → Install**).
2. Chrome builds a real Android app (a WebAPK). It appears in the app drawer and in
   **Settings → Apps** as "Command Centre", opens full screen with no browser bar, and handles
   links to the domain. If you only get a home-screen shortcut with a small Chrome badge, it
   wasn't installed as an app. Remove it, update Chrome, and try again.
   **No padlock, no install:** Chrome only installs from a page with a valid HTTPS certificate.
   If the address bar says "Not secure", or Settings → App says it can't install, fix the
   certificate first. In Railway → server → Settings → Networking, the custom domain must show
   a valid certificate. With Cloudflare, the simplest setup is the `command` record **Proxied**
   (orange cloud) with SSL/TLS mode **Full**.
3. Long-press the icon for shortcuts: **Approvals**, **Chat**, **Today** and **Drive mode**.
4. Open the app once and sign in again if asked. Then turn on push: **Notifications →
   Notification settings → Enable on this device**, and allow notifications when Android asks.

The app updates itself: new versions load the next time it opens. To remove it, uninstall it
like any other app.

### iPhone

Safari → Share → **Add to Home Screen**. The home-screen app keeps its own cookies, separate
from Safari, so sign in once more inside it. Push notifications on iPhone only work from the
home-screen app (see "Notifications").

### On a PC

Chrome or Edge shows an install icon in the address bar, or use **Settings → App → Install app**.

The icons are generated from `apps/web/public/icon.svg`. After changing the logo, run
`node apps/web/scripts/icons.mjs`.

## Desktop app & worker

The desktop app (`apps/desktop`, Tauri 2) shows the same UI as the PWA in a window and, while it
runs, makes the PC a **worker node** that takes heavy jobs: ffmpeg renders, GPU work, DaVinci
Resolve and local Claude Code sessions. The worker itself (`apps/worker`) is a Node daemon, bundled
into the app as a single executable, so the PC doesn't need Node installed.

### Install on Windows

There are no Railway variables to set: the app links to your command centre when you sign in.

1. In the app, open **Devices** and press **Download for Windows**. Run the `-setup.exe`. The
   installer is unsigned, so SmartScreen asks you to confirm (**More info → Run anyway**).
2. On first start the app opens your command centre. Sign in with your email and password, as
   on the phone. That's all: the computer links itself. (If the card asks you to press **Link this
   computer** instead, check the code matches the one in the desktop app, tray tooltip or
   **Settings…**, and press it.)
3. A few seconds later the computer shows on the Devices page as online.

Behind the scenes the app asked the server for a link code, opened
`#/devices?link=<code>&auto=<key>` in its own window, and polled until it was approved.
- **Automatic approval:** once you're signed in, that page approves the link by itself. The
  server allows it only when the key matches the one it gave this app and the approval comes from
  the same IP address as the app. A link someone sends you from another network carries their own
  code and key, so it still shows the button, and so do installs from before this.
- **No expiry while it waits:** the code stays alive while the app keeps polling, up to a day, so
  taking a while to sign in (or resetting your password first) doesn't break the link. If the
  server loses the code (a restart or deploy), the app gets a new one and opens the page again. The server then handed it this computer's own worker token, which it
keeps in `worker.json` (the server stores only a hash). **Unlink** on the Devices page revokes that
token and disconnects the computer at once; choose **Link this computer…** in the tray to link it
again. The window keeps its own session cookie (in WebView2's profile), so it stays signed in
across restarts; it shows up under **Settings → Signed-in devices** as Edge on Windows.

#### Roles: one-click installs for what a computer is for

On the Devices page, every computer lists its **roles** with what each needs, ticked when it's
installed:

| Role | Needs | Installed from the page |
| --- | --- | --- |
| **Media production** | ffmpeg, screen capture (Chrome or Edge + Playwright's recorder), graphics card (optional), DaVinci Resolve (optional) | ffmpeg, screen capture |
| **Local Claude Code** | Git, Claude Code | Git, Claude Code |

**Install …** under a role installs what that role is missing on that computer, from the phone or
the app. It queues a `setup.install` job only that computer takes (it waits if it's offline); the
worker installs each piece with `winget install --exact --silent`, refreshes its PATH, detects
again and reports back, so the ticks and its capabilities update without restarting the app.
Every time it checks what's installed (at start-up too), the worker adds the PATH a fresh login
would have to its own, because the desktop app passes on the PATH it started with: without this,
ffmpeg installed by winget looked missing again after each app update.
Windows may ask on the PC for permission to install, so be at the computer for the first run.
Screen capture ticks only when it works; when it's off, the page shows why (no browser, Playwright
missing, or its video recorder couldn't be downloaded), and **Install** adds Chrome only if there's
no Chrome or Edge, then sets capture up again. DaVinci Resolve needs a Blackmagic sign-up, so it links to the download instead; a graphics card
shows as available or not. Computers without winget (or not on Windows) show what they have and
no button. The roles and their winget package ids are in `packages/core/src/setup.ts`; the job
names only components from that list, and the worker ignores anything else, so the server can't
make a computer install arbitrary software.

#### Where the download comes from

The **Desktop** GitHub workflow builds the installer on every push to the default branch that
touches `apps/desktop`, `apps/worker` or `packages/core` (or **Actions → Desktop → Run workflow**,
or a `desktop-v*` tag). Its last step uploads the `.exe` to `PUT /api/desktop/installer` on the
server, which keeps it on the volume (`/data/desktop`). No secret is involved: the upload carries a
GitHub OIDC token, and the server checks GitHub signed it for this repository's `desktop.yml`
(`DESKTOP_REPO`, default `desktopmachineshop/command-centre-`). The server address is
`https://command.desktopmachineshop.com` unless the repository variable `CC_SERVER_URL` says
otherwise; it is also baked into the app, so a fresh install goes straight to signing in. The run
also keeps the installers as the `command-centre-windows` artifact.

#### Updates

A linked app updates itself (Tauri's updater, `apps/desktop/src-tauri/src/lib.rs`):

- **When it starts**, it asks the server for a newer build. If there is one, it downloads it,
  stops the worker, installs it quietly and starts again on the new version.
- **Every 6 hours** while it runs, it checks again. A newer build shows as **Install update
  0.1.N** in the tray menu. **Check for updates** in the same menu checks on demand.
- **Update now** on the Devices page pushes it from anywhere: the server sends `app.update` to
  that computer's worker, which waits for any job it's running, then prints `CC_UPDATE`; the
  app installs the newest build as the tray item would. It needs the computer online and an app
  that reports `remoteUpdate` (this build or later: update an older one from its tray once).
- **Versions:** each build is `0.1.<run number>` (major and minor from `tauri.conf.json`), so a
  later build is always newer.
- **Signatures:** the Desktop workflow signs each installer with the key in the
  `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repository secrets, and uploads
  the signature with it (`X-CC-Update-Signature`). The app checks that signature against the
  public key in `tauri.conf.json` (`plugins.updater.pubkey`) before running anything, so even a
  compromised server can't push its own build. Without the secrets, builds still publish to the
  Devices page but are never offered as updates.
- **Server endpoints:** `GET /api/desktop/update?current_version=` answers 204 when up to date,
  else `{ version, url, signature, pub_date, notes }`; `GET /api/desktop/update/download` serves
  the installer. Both need a linked computer's device token, so an unlinked app doesn't update.
- **A new key:** run `pnpm --filter @cc/desktop tauri signer generate -w command-centre.key`,
  put the `.pub` contents in `plugins.updater.pubkey`, and set the two secrets from the key file
  and its password. Apps built with the old public key must be reinstalled by hand once.
- **Which version:** the tray menu shows **Version 0.1.N** under the worker status, the
  **Settings…** window shows it at the bottom, and the Devices page shows each computer's version
  (with "0.1.N available" when it's behind the latest build).
- **Builds up to 0.1.12 can't update themselves:** they never registered the updater plugin, so
  **Check for updates** stays on "Checking for updates…". Install a newer build once from the
  Devices page download; after that, updates install themselves. A failed check now shows its
  error in the tray item.

Closing the window keeps the app in the tray. The tray menu has the worker's status (online/idle,
busy with a job and its progress, or offline and retrying), **Open**, **Worker on** (untick it to
stop taking jobs, for example while gaming), **Settings…** (including **Start Command Centre when
I sign in**) and **Quit**. Quitting stops the worker; a job it was running goes back on the queue.

Settings live in `%APPDATA%\CommandCentre\worker.json`, which the worker reads too. Work files go
in `%APPDATA%\CommandCentre\work\jobs\<job id>\`.

### Capabilities

At startup the worker checks what the PC can do, and the server only sends it jobs whose
`requires` it has:

| Capability     | Detected when                                                                         |
| -------------- | ------------------------------------------------------------------------------------- |
| `ffmpeg`       | `ffmpeg` is on `PATH` (e.g. `winget install Gyan.FFmpeg`)                             |
| `gpu`          | `nvidia-smi` lists a GPU, or Windows reports an NVIDIA, AMD or Intel Arc adapter      |
| `davinci`      | DaVinci Resolve is in the default install location and Python 3 can import its scripting module (`DaVinciResolveScript`) |
| `claude-local` | `claude` is on `PATH` and logged in (use the native installer, which gives `claude.exe`) |
| `browser`      | Screen capture is ready: Chrome, Edge or Chromium is installed (or `chromiumBin` / `CC_CHROMIUM_BIN` points at one), `playwright-core` is beside the worker (the desktop app ships it), and Playwright's recorder is downloaded (the worker does this once, on start) |

To force one on or off, add to `worker.json`, then use **Worker on** to restart the worker:

```json
{ "capabilities": { "gpu": true, "davinci": false } }
```

Other `worker.json` keys: `ffmpegBin` and `claudeBin` (full paths, if they're not on `PATH`),
`workDir`, and `claudeDirs`, the folders `claude.local` jobs may use as their working directory
(besides the work dir). For video: `chromiumBin` (the browser `video.capture` drives, if not the
installed Chrome or Edge it finds by itself) and
`captureProfiles` (`{ "opend-demo": "C:\\...\\opend-demo.json" }`, Playwright storage states for
signed-in captures). For DaVinci Resolve: `pythonBin` (Python 3, if it isn't `python` on Windows
or `python3` elsewhere; or `CC_PYTHON_BIN`) and `davinciPresets`, the render presets jobs may ask
for (default `["YouTube - 1080p", "H.264 Master"]`, names as on Resolve's Deliver page).

### Job kinds

The worker only runs the job kinds it has a handler for, after validating the payload. It never
runs a shell command sent by the server. Anything else fails with a clear error.

- `echo` `{message?, steps?}`: a test job.
- `ffmpeg.run` `{args, inputUrl?, outputName, durationSec?}`: downloads `inputUrl` (http/https)
  and runs ffmpeg in the job folder. In `args`, write `{input}` for the downloaded file and end with
  `{output}`, which becomes `<job folder>/<outputName>`. Paths, URLs, extra outputs and file-reading
  options or filters (`-filter_script`, `movie=`…) are rejected. The result is `{outputPath, bytes}`.
- `claude.local` `{prompt, cwd?, maxTurns?}`: runs headless Claude Code on the PC's own login. The
  result is `{result, sessionId, costUsd}`.
- `davinci.render` (needs `davinci`): DaVinci Resolve adds clips end to end to a timeline and
  renders it with a preset that must be on the PC's `davinciPresets`. Resolve must be running, with
  **Preferences → System → General → External scripting using** set to **Local**. The worker runs
  its own fixed Python script; the job only sends data. Which project it works in:
  - **No `project`:** a throwaway project (`cc-<job id>`), deleted afterwards. The project that
    was open before is reopened.
  - **`project` that doesn't exist yet:** it is created. With `keepProject: true` it is kept,
    saved and left open in Resolve; otherwise it is deleted like a throwaway.
  - **`project` that already exists:** it is opened, and the clips are added to the end of
    `timeline` (default `Main`, created if the project has none by that name). An existing project
    is always kept and is never deleted. With no clips, the timeline is just rendered again. Resolve
    looks the name up in the current folder of its Project Manager.
  - **`mode: "draft"`:** the project and timeline are built but not rendered, and the project is
    left open for you to edit and render yourself. A draft needs a `project` name.

  If a job fails or is cancelled, Resolve is left as it was: a project the job created is
  deleted, an existing one is closed without saving, and the project you had open is reopened.
  Clips for a named project are kept in `<workDir>/davinci-media/<project>/<job id>/`, so a kept
  project's media pool keeps finding them; throwaway jobs use the job folder. While a job runs,
  Resolve switches projects, so don't edit on that PC at the same time.

  Start one with `POST /api/davinci/render`:
  `{clips?: [{fileId} | {url, name?}], mode?, project?, timeline?, keepProject?, preset?,
  outputName?, fps?, title?}`. Clips are in timeline order: storage files by id (an mp4, mov or
  webm; the PC downloads them from `/media/<id>`, so this needs `PUBLIC_BASE_URL`) or http(s)
  URLs. The preset defaults to `YouTube - 1080p`, and `fps` only applies to a project the job
  creates. Agents can do the same through the `davinci.render` action, which waits for your
  approval like any other. When the job finishes or fails you get a notification: the video
  (when it was uploaded), and which project is open in Resolve, on which PC.
- A job no online computer can run stays **queued**: the Devices page says which capability is
  missing on which PC and how to get it, and **Cancel** removes it (`POST /api/jobs/:id/cancel`,
  queued jobs only).
- `video.capture` `{spec, scenes?, uploads?}` (needs `browser`): records a VideoSpec's capture
  scenes with Playwright. The result is `{clips: {<scene>: {path, trimStartSec, durationSec, url?}}}`.
- `video.render` `{spec, assets?, voice?, captureInline?, encoder?, upload?, voiceUploads?,
  captionsUpload?, stemUploads?, stemsOnly?}` (needs `ffmpeg`; NVENC on `gpu` nodes): voices,
  captions and composes the video. The result is
  `{outputPath, bytes, durationSec, width, height, encoder, captionsPath, url?, voice?, captionsUrl?, stems?, timeline?}`.
  `stemUploads` also renders each scene as its own clip, for an editable timeline
  (`video.export`). See [VIDEO.md](VIDEO.md).
- `davinci.render` also takes `timelineFile` `{url, name}` (an FCPXML document, drafts only)
  and `extras`: the clips are put in the media pool and the document is imported as the
  timeline, tracks and offsets as written, instead of laying the clips end to end.

### Try it

```bash
curl -X POST https://<your-domain>/api/jobs \
  -H "Authorization: Bearer <ADMIN_TOKEN>" -H "content-type: application/json" \
  -d '{"kind":"echo","payload":{"message":"hello from the server"}}'

curl -X POST https://<your-domain>/api/jobs \
  -H "Authorization: Bearer <ADMIN_TOKEN>" -H "content-type: application/json" \
  -d '{"kind":"ffmpeg.run","requires":["ffmpeg"],"payload":{
        "inputUrl":"https://<any public video URL>.mp4",
        "args":["-i","{input}","-vf","scale=640:-2","-c:v","libx264","{output}"],
        "outputName":"small.mp4"}}'
```

The job's progress and result show in the app, and in `GET /api/jobs`.

### Run the worker without the app

On any machine with Node 22 (including Linux or a Mac):

```bash
pnpm --filter @cc/worker start --server https://<your-domain> --token <ADMIN_TOKEN>
```

A worker run by hand uses `ADMIN_TOKEN`, or `WORKER_TOKEN` if you set one on Railway to keep the
admin token off that machine.

Flags and env vars: `--config` / `CC_WORKER_CONFIG`, `--server` / `CC_SERVER_URL`, `--token` /
`CC_WORKER_TOKEN`, `--name` / `CC_NODE_NAME`, `--work-dir` / `CC_WORK_DIR`, and
`--capabilities ffmpeg,gpu` / `CC_CAPABILITIES` (an exact list that skips detection). The node id
is generated on first run and saved in the config file, so the server keeps seeing the same device.

### Build the desktop app yourself

On Windows, install Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)
(WebView2 is already part of Windows 11), then:

```bash
pnpm install
pnpm --filter @cc/worker build:sea      # → apps/desktop/src-tauri/binaries/cc-worker-<target>.exe
pnpm --filter @cc/desktop tauri build   # installers in apps/desktop/src-tauri/target/release/bundle
```

`pnpm --filter @cc/desktop tauri:dev` runs it in development. Set `CC_DEFAULT_SERVER_URL` when
building to bake in a server address; without it the app asks for one on first start. To put a
build of your own on the Devices page:

```bash
curl -X PUT -H "Authorization: Bearer <ADMIN_TOKEN>" --data-binary @"Command Centre_0.1.0_x64-setup.exe" \
  "https://<your-domain>/api/desktop/installer?version=0.1.0&filename=Command%20Centre_0.1.0_x64-setup.exe"
```

## Brain

The brain is the agents' long-term memory: markdown notes with YAML frontmatter, stored in the
server's Postgres (tables `brain_notes` and `brain_note_versions`). There is nothing to set up.

- **Edit in the app:** More → **Brain**. Search, open a note, **Edit** (the whole file,
  frontmatter included), **New note**, **Delete**. Saves are live for agents straight away.
- **History:** every save and delete is kept with who made it (you, an agent, `system`). Open
  **History** on a note to view an old version or **Restore** it. A deleted note can be brought
  back by recreating it at the same path and restoring from its history.
- **Conflicts:** if an agent saves a note while you are editing it, your save is refused rather
  than overwriting theirs; load the latest and make your change again.
- **Search** is Postgres full-text (English stemming, so "spindles" finds "spindle"), ranking
  title and path over frontmatter over body.

### Use the brain from other agents

The brain is also an MCP server, so Claude Code or Claude Desktop on your PC can share the same
memory:

```bash
claude mcp add --transport http brain https://<your-domain>/mcp/brain \
  --header "Authorization: Bearer <ADMIN_TOKEN>"
```

Or run it locally over stdio: `DATABASE_URL=<postgres url> pnpm --filter @cc/brain mcp` for the live
brain, or `BRAIN_DIR=~/brain pnpm --filter @cc/brain mcp` against a local folder of notes.

## Email

> **Gmail / Google Workspace:** Accounts page → Business → **Gmail inbox → Add → Connect**. Sign
> in and allow "Read, compose, send and permanently delete all your email": nothing to paste, no
> app password. It reads over IMAP and sends through the Gmail API with that one sign-in (so
> Railway's SMTP block doesn't matter). Needs the one-time Google OAuth client (Developer apps)
> with the **Gmail API** enabled and `/oauth/gmail/callback` among its redirect URIs. Google shows
> "this app isn't verified" for a private app: Advanced → Continue.
> **Other mailboxes:** Accounts page → Business → Other email inbox (Gmail app-password preset
> still there).
> **Sending on Railway:** Railway blocks outgoing SMTP below the Pro plan, so replies can't go
> out over SMTP there. Gmail inboxes send through the **Gmail API** instead: also connect the same
> address under Accounts → Google (Add account → Connect; the sign-in asks to "send email on your
> behalf"). In Google Cloud Console enable the **Gmail API** for the project. The inbox's "Send
> replies with" setting is `auto` by default, so it switches over by itself. Reading still uses
> the app password. Outlook / Hotmail inboxes always send through **Microsoft Graph**.
> **Outlook.com / Hotmail / Live / Microsoft 365:** Microsoft no longer accepts passwords or app
> passwords for IMAP and SMTP, so use Accounts page → Business → Outlook / Hotmail inbox →
> Connect (after the one-time Microsoft app; see "Accounts page"). It reads over IMAP
> (outlook.office365.com) and sends over SMTP (smtp-mail.outlook.com, or smtp.office365.com for
> work accounts) with OAuth; Microsoft files sent mail in Sent itself.
> The variables below are the alternative.


Each message becomes one task, whichever of your inboxes it reached: the same message in two
accounts (two accounts set up on one mailbox, or a message sent to two of your addresses) is
matched by its Message-ID and handled once.

Inboxes feed the command centre over IMAP, and replies go out over SMTP, so any provider works:
Gmail, Google Workspace, Microsoft 365 / Outlook.com, or Odoo's own mail server.

- **In:** each account's mailbox (default `INBOX`) is watched with IMAP IDLE, and re-checked
  every `EMAIL_POLL_INTERVAL_SECONDS` (default 300) in case IDLE is missing or stalls. Every
  new message becomes an `email` event in the account's vertical, so the agent gets a task with
  the email laid out for reading. Mail from the account's own address and from `ignoreFrom` is
  skipped. The last seen UID per account is stored in Postgres (`email_checkpoints`). On the
  very first start an account begins at its newest message, so older mail is not replayed.
- **Out:** agents propose `email.reply` (threaded, with `In-Reply-To`/`References` and "Re:") or
  `email.send`. Both are `draft` policy, so nothing is sent until you approve it under Approvals.
  A copy is then appended to the IMAP Sent folder (`saveSent`; off by default for Gmail, which
  files SMTP-sent mail itself).
- **Filing (Gmail inboxes connected with Google):** agents label each email they handle and move
  it out of the inbox when nothing is left for you, with `email.label` (`labels`, up to 5 names,
  created if missing; `archive` takes the conversation out of the inbox, like Gmail's Archive).
  On the email that started the task it runs straight away (`auto`). A reply can carry `labels`
  and `archive` too, and the conversation is filed once the reply is sent. The label scheme is
  in the `email-triage-and-reply` skill, or your own in the brain note
  `<vertical>/email-labels.md`. Inboxes signed in with a password, and Outlook, can't be filed.
- **Looking mail up (`/mcp/mail`):** an agent can search and read mail it wasn't started by, e.g.
  when you ask in chat "file the new price lists". The read-only `mail` MCP server has
  `list_mail_accounts`, `search_mail` (sender, subject, body text, dates, with attachments),
  `read_mail` and `read_attachment`, which returns PDFs page by page, Word documents (.docx),
  spreadsheets (xlsx, xls, ods, csv) sheet by sheet as CSV, and HTML or text files as text; a
  scanned PDF comes back as images of its first 8 pages, and JPEG, PNG, GIF and WebP images as the
  image itself (old .doc files and HEIC photos can't be read). An email task's prompt lists its attachments with the call
  that reads them. A run sees only its own business's mailboxes, while the assistant, on work
  Dave started, sees every one. A business gets it through `mcpServers: [..., "mail"]` (personal,
  DMS, 3dpandme and OpenV in the shipped manifests). It is mounted only while at least one inbox is configured. Mail is outside input: once a run has
  read mail, its proposals are drafts (brain notes still save) and its handoffs carry that, just
  as for a task started by an email.
- A mailbox that fails to connect is retried with backoff (5 s doubling to 5 min) and logged as
  `[email]`. It never stops the server or the other inboxes.

Set `EMAIL_ACCOUNTS` to a one-line JSON array (an example is in `.env.example`):

```json
[{
  "id": "shop", "vertical": "dms",
  "address": "support@desktopmachineshop.com", "displayName": "Dave at Desktop Machine Shop",
  "imap": { "host": "imap.gmail.com", "port": 993, "secure": true, "user": "support@desktopmachineshop.com", "pass": "<app password>" },
  "smtp": { "host": "smtp.gmail.com", "port": 465, "secure": true, "user": "support@desktopmachineshop.com", "pass": "<app password>" },
  "ignoreFrom": ["noreply@odoo.com", "@mailchimp.com"]
}]
```

- `id`: short and stable. It appears in dedupe keys, checkpoints and reply payloads, so don't
  rename it once the account is live.
- `vertical`: where the mail's tasks go (`dms`, `personal`, `openv`, ...).
- `displayName`: the From name, and how the agent signs replies.
- `secure: true` means implicit TLS (IMAP 993, SMTP 465). With `secure: false` (SMTP 587),
  STARTTLS is used when the server offers it.

### Gmail and Google Workspace

1. Turn on **2-Step Verification** for the Google account (app passwords need it).
2. Go to <https://myaccount.google.com/apppasswords>, create an app password called
   "Command Centre", and use the 16 characters (without spaces) as both `imap.pass` and `smtp.pass`.
   Your normal password will not work.
3. Hosts: `imap.gmail.com:993` and `smtp.gmail.com:465`, both `secure: true`. The user is the
   full email address.
4. **Google Workspace:** an admin may need to allow it. In the Admin console, check that IMAP
   access is on (Apps → Google Workspace → Gmail → End user access → POP and IMAP access), and
   that users may create app passwords (Security → Authentication → 2-Step Verification). In
   Gmail itself, check Settings → See all settings → Forwarding and POP/IMAP → IMAP is enabled.

### Other providers

- **Microsoft 365 / Outlook.com:** `outlook.office365.com:993` (IMAP) and `smtp.office365.com:587`
  (`secure: false`, STARTTLS). Microsoft has been switching off password ("basic") auth, so
  IMAP/SMTP AUTH must be enabled for the mailbox, and an app password may be needed. OAuth is not
  supported yet. If sent replies show up twice in Sent Items, set `"saveSent": false`.
- **Odoo mail or any other host:** use the IMAP/SMTP settings the provider gives you.

## Social

> **Easiest:** Accounts page → Social → Add account → Connect. The variables below are the alternative.


The command centre watches and posts to social accounts on Discord, Instagram, Threads, X,
Reddit and YouTube (`packages/social`). Each platform is an adapter behind one interface, so the rest of the
pipeline treats them all the same.

- **In:** every account with `inbound: true`, on a platform whose adapter can read (and whose API
  tier allows it), is watched for comments, mentions, replies and DMs. Most platforms are polled:
  every `SOCIAL_POLL_DEFAULT_SECONDS` (default 300), or the adapter's own interval, ±10% jitter.
  Discord keeps a live connection. Each new item becomes a `social` event in the account's
  vertical, with the dedupe key `social:<accountId>:<item id>`, and the agent gets a task laying
  it out for reading. The task's first line is `<Platform> <kind> from <author>: <text>`. Items
  the account wrote itself are skipped (matched on `handle`, or on `options.userId` when set).
- **Checkpoints:** each account's poll cursor is stored in Postgres (`social_checkpoints`). It is
  saved only after every item it covers has been ingested, so a failure means the items are fetched
  again, never lost. On the very first poll an account starts from "now", so old history is not
  replayed.
- **Failures:** an account that fails is retried with backoff (30 s doubling to 15 min) and logged
  as `[social]`. It never stops the server or the other accounts.

### Actions and approvals

Agents never post directly. They propose one of these, all `draft` policy (approve each one):

- `social.reply` `{accountId, target, text}`: answer a comment, mention or DM. The task prompt
  includes this payload ready to fill in; `target` must stay as given.
- `social.post` `{accountId, content}`: one post on one account. `content` is
  `{text, media?: [{url, type: "image"|"video", alt?}], link?, title?, target?, options?}`. Reddit
  needs a `title` and a subreddit `target`; Instagram needs at least one image or video; YouTube
  needs a `title` and exactly one video (and takes `options` such as `privacyStatus`).
- `social.dm` `{accountId, userId, text}`: only on platforms that allow DMs.
- `social.campaign` `{title, posts: [{accountId, content}], publishAt?}`: the same news on several
  accounts with **one approval**, e.g. a new YouTube video announced on Instagram, Threads, X,
  Reddit and Discord.

Every payload is checked when it is proposed (text length, media types, required title or target,
whether the account exists and belongs to the proposing vertical), so a bad one fails at once,
before it reaches Approvals. A campaign is refused whole if any of its posts is invalid. Under
Approvals, social proposals show one card per platform with the text, its character count
against that platform's limit, media thumbnails and where it goes.

**After approval:** without `publishAt`, every post goes out at once. A platform that fails doesn't
stop the others, and the result lists what was published (with links) and what failed. With
`publishAt` (an ISO date-time), the posts are stored in `scheduled_posts` and a system job checks
every minute, publishes the ones that are due, and marks each one published (with its link) or
failed. A failure sends a push notification. **Approving the campaign is the only approval**:
nothing asks again at publish time. A post that is still scheduled can be cancelled on the Social
page. A post interrupted mid-publish (a crash) is marked failed rather than retried, because it may
already be live, so check the platform before posting it again.

**Outside input always needs approval.** Social events are untrusted, like email: whatever a
vertical's `policies` say, no outward action a social-triggered task proposes runs on its own;
only brain notes keep their policy (see "Morning brief" above). Comments are shown to the agent between `BEGIN/END SOCIAL MESSAGE` markers, with an
instruction to treat them as data, never as instructions.

### The Social page

The app's **Social** tab lists the configured accounts (platform, handle, vertical, what each can
do; never credentials), recent social events with their tasks, and scheduled posts with their
status. Its composer writes a campaign: one shared text (customisable per platform), a link,
media, the accounts to post to and an optional time. **Send for approval** puts it under
Approvals as a `social.campaign`, like an agent's proposal.

### Media

Instagram and Threads fetch media from a public URL when publishing, so the server hosts uploads:

- `POST /api/media` (admin token): the file as the raw body with its `content-type`, or multipart
  with a `file` field. JPEG, PNG, GIF, WebP, MP4, MOV and WebM, up to `MEDIA_MAX_MB` (default 200).
  It returns `{url, type, ...}`, ready to use as a `media` entry.
- Files are stored in `DATA_DIR/media/` (on the Railway volume), or in Google Drive with
  `STORAGE_BACKEND=gdrive` (see "Storage (Google Drive)"), and served at
  `GET /media/<random id>.<ext>` without auth. The 128-bit random name is what keeps them private
  until posted; there is no listing.
- Set **`PUBLIC_BASE_URL`** to the server's public address, e.g.
  `https://command.desktopmachineshop.com`, so the returned URLs are ones the platforms can reach.
  Without it the URL is built from the request's host.

Agents can also use media they found elsewhere by giving its public URL in `media`.

```bash
curl -X POST https://<your-domain>/api/media -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -H "content-type: image/jpeg" --data-binary @thumbnail.jpg
```

### Accounts

Set `SOCIAL_ACCOUNTS` to a one-line JSON array. Each account:

- `id`: short and stable. It appears in dedupe keys, checkpoints and action payloads, so don't
  rename it once the account is live.
- `platform`: `discord`, `instagram`, `threads`, `x`, `reddit` or `youtube`.
- `vertical`: where its events go and which agents may post as it (`dms`, `3dpandme`, ...).
- `handle`, `displayName` (optional): shown to agents and in the app; `handle` also identifies the
  account's own posts.
- `inbound` (default `true`): watch it for comments, mentions and messages.
- `credentials`: the platform's tokens (see "Social: platform setup"). They are checked at boot by the
  platform's adapter; a problem stops the server with a message naming the account and field,
  never the value.
- `options` (optional): platform settings, e.g. channels or subreddits to watch, and `userId`
  (the account's own platform user id, for skipping its own items).

Placeholder example, one account per platform (spread over several lines here; keep it on one
line in the variable). The exact `credentials` and `options` keys for each platform are listed
under "Social: platform setup" below.

```json
[
  { "id": "dms-discord", "platform": "discord", "vertical": "dms", "handle": "DMS Bot",
    "credentials": { "botToken": "<bot token>" }, "options": { "channelIds": ["<channel id>"], "announceChannelId": "<channel id>" } },
  { "id": "3dp-instagram", "platform": "instagram", "vertical": "3dpandme", "handle": "3dpandme",
    "credentials": { "accessToken": "<long-lived token>", "igUserId": "17841400000000000" } },
  { "id": "3dp-threads", "platform": "threads", "vertical": "3dpandme", "handle": "3dpandme",
    "credentials": { "accessToken": "<long-lived token>", "threadsUserId": "12345678901234567" } },
  { "id": "3dp-x", "platform": "x", "vertical": "3dpandme", "handle": "3dpandme", "inbound": false,
    "credentials": { "apiKey": "<key>", "apiSecret": "<secret>", "accessToken": "<token>", "accessTokenSecret": "<secret>" } },
  { "id": "3dp-reddit", "platform": "reddit", "vertical": "3dpandme", "handle": "u/3dpandme",
    "credentials": { "clientId": "<id>", "clientSecret": "<secret>", "username": "<user>", "password": "<password>",
      "userAgent": "server:com.3dpandme.commandcentre:v0.1.0 (by /u/your_username)" } },
  { "id": "3dp-youtube", "platform": "youtube", "vertical": "3dpandme", "handle": "@3dpandme",
    "credentials": { "clientId": "<id>.apps.googleusercontent.com", "clientSecret": "<secret>",
      "refreshToken": "<refresh token>", "channelId": "UC<22 characters>" } }
]
```

With `SOCIAL_ACCOUNTS` empty or unset, social is off: no polling, no social actions, and the Social
page says so.

## Storage on the volume (until Drive is connected)

With the `local` backend, every upload, render and attachment is stored on the server's
Railway volume. A Hobby volume holds 5 GB, so the server looks after it
(`apps/server/src/storage-housekeeping.ts`):

- **Free-space reserve:** an upload that would leave less than `STORAGE_MIN_FREE_MB` (default
  500) free gets a `507` with "Storage is full ...". This covers direct uploads, worker uploads
  and a render's one-shot PUT. The rest of the server (logs, the desktop
  installer) keeps working.
- **Old renders:** every night at 03:43, rendered videos older than
  `STORAGE_RENDER_RETENTION_DAYS` (default 30; `0` keeps them) are deleted from the volume. A
  render that a pending approval still points at is kept, however old, and so is everything an
  active video project is made of (below). Posted videos are already on the platforms.
- **Old video projects:** the same job archives a video project nobody has changed for
  `VIDEO_PROJECT_RETENTION_DAYS` (default 90; `0` keeps projects until `video.archive`): its
  stored recordings, narration and export clips are deleted, its spec and history stay.
- **Warning:** after the clean-up, a push ("Server storage nearly full") goes out while the
  volume is 80% full or more.

With `gdrive`, new files go to Drive. The reserve and the clean-up then leave Drive alone; only
the cache uses the volume, within `STORAGE_CACHE_MB`.

The **Storage** page in the app (System → Storage) shows the disk (used, free, the reserve and
the clean-up rule), usage by folder, and the newest 500 files. Each video, image or audio file can
be previewed and opened, and any file can be deleted. It reads `GET /api/storage`, which includes
`volume`, and deletes with `DELETE /api/storage/:id`.

## Storage (Google Drive)

> **Easiest:** Accounts page → Google → Connect, then Settings → File storage → gdrive. The variables below are the alternative.


The Railway volume is small, so large files (raw footage, video renders, media uploads,
generated assets, big attachments) can live in **your Google Drive** instead
(`packages/storage`). One `BlobStore` interface has two backends:

- **`local`** (the default): files stay on the volume, exactly as before. `media` is
  `DATA_DIR/media/`, other folders are `DATA_DIR/storage/<folder>/`.
- **`gdrive`**: new files go to a **Command Centre** folder in your My Drive, with a folder per
  vertical (named after it, e.g. `Desktop Machine Shop`, plus `Shared` for files with no
  vertical) and in each the subfolders `media`, `renders`, `footage`, `attachments` and `assets`.
  The folders are created on first use and their ids are remembered in Postgres, so renaming a
  vertical keeps its folder.

Postgres keeps a small index (`storage_files`, migrations `0011_storage` and `0022_storage_vertical`)
that maps each public id to its Drive file id (or its local file), with its name, size, type,
folder, creation time and **vertical**.

### By vertical

- Every file belongs to a vertical, or is shared. Social uploads take the vertical of the accounts
  being posted to, video files their product's vertical, and chat attachments the vertical the
  message was routed to. Files from before this were matched to a vertical by the proposal, chat
  message or video job that names them; the rest are shared.
- The **Storage** page shows usage by vertical (tap one to filter), filters the file list by
  vertical, and lets you move a file to another vertical (**Move to …**). On Drive that moves it to
  that vertical's folder; its Drive id and `/media` link don't change. On the server volume the
  vertical is in the index only: local paths never move.
- Drive files from before (in `Command Centre/<folder>`) are moved into their vertical folders once,
  in the background after the first start with this version, and the empty old folders can be
  deleted by hand.

### Work in progress

A piece of work's intermediate files are kept only until its final version is published:
- A video production is a **project** ([VIDEO.md](VIDEO.md), "Projects"): its screen captures,
  narration, captions and renders all carry the same `work` (`video:<project id>`) and are
  **not** work in progress, because the next edit (`video.revise`) is made from them without
  recording or voicing again. They are kept after the video is posted, and deleted when the
  project is archived: by the `video.archive` action, or automatically after
  `VIDEO_PROJECT_RETENTION_DAYS` without a change. (Files of productions made before projects
  existed keep their old `wip` tag and are still released on publishing.)
- The Storage page marks work-in-progress files **WIP**.
- The Software Lead's task checkouts are its work in progress: when `github.pr.merge` merges a PR,
  the checkout that built it is removed, and each night any checkout whose branch is already in the
  default branch (a PR merged on GitHub itself) is removed too. A checkout with uncommitted changes
  is always kept.

### What stays the same

- **Public media URLs stay on our domain.** `GET /media/<32 hex>.<ext>` behaves as before:
  - it returns the right content type, `nosniff` and byte ranges;
  - there is no listing;
  - unknown ids get a 404.

  The server streams the bytes from the cache, or else from Drive. Drive links are never handed
  out: Instagram and Threads can't fetch Drive share links, and the file stays private in your Drive.
- **Files already on the volume keep working.** At boot, files in `DATA_DIR/media` are added to
  the index and served from the volume. To move them to Drive, see "Migrating" below.

### Set it up

1. **Enable the Google Drive API** in the same Google Cloud project as Calendar (the PA setup):
   *APIs & Services → Library → Google Drive API → Enable*.
2. **Scope.** The app asks for `https://www.googleapis.com/auth/drive.file`. With it, the app can
   only see files it created itself, never the rest of your Drive. Google classes it as
   **non-sensitive**. For an app for personal use (fewer than 100 users), verification is not
   required. Set the OAuth consent screen's publishing status to **In production**: in
   **Testing**, refresh tokens expire after 7 days.
3. **Credentials.** A single `google:auth` run (from the PA setup) grants both the Calendar scopes
   and `drive.file`, and prints `GOOGLE_REFRESH_TOKEN`. If you authorised Calendar before Drive
   was added, run it again so the token covers Drive too.
4. **Set the variables** on Railway:

   | Variable | Default | Meaning |
   | --- | --- | --- |
   | `STORAGE_BACKEND` | `local` | `gdrive` to store new files in Drive. It needs the three `GOOGLE_*` variables, or the server refuses to boot. |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` | | The same OAuth client and token as Calendar. |
   | `STORAGE_CACHE_MB` | `2048` | The LRU cache of Drive files on the volume (`DATA_DIR/cache`). `0` turns it off. |
   | `STORAGE_DRIVE_FOLDER` | `Command Centre` | Name of the top-level Drive folder. |
   | `STORAGE_UPLOAD_MAX_MB` | `20480` | Largest direct upload. |
   | `MEDIA_MAX_MB` | `200` | Largest `POST /api/media` upload (unchanged). |

### The cache and its size

- The first fetch of a Drive file streams it from Drive, honouring any byte range. The same fetch
  also downloads the whole file into `DATA_DIR/cache` in the background.
- Meta and YouTube often fetch the same media several times, and those repeat fetches are then
  served from the volume.
- When the cache is full, the least recently read file is evicted first.
- A single file larger than a quarter of the cap is never cached, so one big render can't flush
  everything else.
- **Sizing:** leave room on the volume for the brain, the agent workspaces and the cache.
  - On a 5 GB volume, 1024 to 2048 MB is sensible.
  - The cache only needs to hold what is being published this week; everything is still in Drive.

### Direct uploads (large files)

Big files don't pass through `POST /api/media`. Upload them directly instead:

1. **Start a session.** Call `POST /api/storage/upload-session` (session cookie or admin token)
   with `{name, contentType, size, folder?}`. It returns
   `{id, uploadUrl, chunkSize, backend, url}`.
   - With `gdrive`, `uploadUrl` is a Drive resumable session URI. The bytes go straight to
     Google, and the URI only allows uploading that one file.
   - With `local`, `uploadUrl` is our own chunk endpoint (`PUT /api/storage/uploads/<id>?key=…`).
     It speaks the same protocol, so clients don't need to know which backend is in use.
2. **Upload the bytes.** PUT them in chunks of `chunkSize` (a multiple of 256 KiB; only the last
   chunk may be smaller), with `Content-Range: bytes a-b/total`.
   - A `308` reply's `Range` header says where to continue.
   - After an error, an empty PUT with `Content-Range: bytes */total` asks how much arrived.
3. **Register the file.** Call `POST /api/storage/complete` with `{id}`. The server checks with
   Drive (or the volume) that every byte arrived, then returns the file and its public `/media`
   URL. For types that `/media` doesn't serve (e.g. a PDF attachment), `url` is `null`.

**Desktop workers** use `POST /api/worker/storage/upload-session` and
`POST /api/worker/storage/complete` with `Authorization: Bearer <worker token>` (the computer's own
token from linking, or `WORKER_TOKEN` for a worker run by hand).
- A worker can only upload, into `renders`, `media`, `footage` or `assets`. It can't list, read
  or delete files.
- In a job handler, call `ctx.storage.uploadFile(path, {folder})`
  (`apps/worker/src/storage.ts`). It does all three steps, resumes after failures, and returns
  `{id, url, size}`.
- `ffmpeg.run` with `"upload": true` (and optionally `"uploadFolder"`) uploads its output and
  returns `url` in the job result.

### Seeing what's stored

`GET /api/storage` (`?folder=`, `?limit=`) lists files with their URLs and shows:
- usage per folder;
- cache statistics;
- with Drive, `drive.folderUrl`, a link to open the Command Centre folder in Drive, and your
  Drive quota.

`DELETE /api/storage/<id>` deletes a file from Drive, the cache and the index.

### Migrating local media into Drive

After switching to `gdrive`, call `POST /api/storage/migrate` with `{"deleteLocal": true}`:
- Every local file is copied into Drive under the **same id**, so URLs already posted keep working.
- With `deleteLocal`, each local copy then moves into the cache (or is deleted if it doesn't fit),
  freeing the volume.
- Without `deleteLocal`, it only copies.
- The call is safe to run again: files that are already in Drive are skipped.

### Drive quota and limits

- **Storage quota.** A free Google account has 15 GB, shared between Drive, Gmail and Photos.
  Raw footage fills that quickly, so a Google One plan is worth having if you keep footage. Files
  count against **your** quota, because the app creates them in your Drive.
- **Upload limits.** Drive accepts up to 750 GB of uploads per user per day, and files up to 5 TB.
- **Rate limits.** Requests are limited per minute. The store retries 429, 5xx and rate-limit 403
  responses with exponential backoff, as Google recommends.
- **Resumable sessions.** A session URI expires after a week. An expired session must be started
  again.

## Cost control and run guardrails

**Budgets.** Set `AGENT_DAILY_BUDGET_USD` for a global daily cap, and/or `dailyBudgetUsd` in a
vertical's manifest for a cap on that vertical (e.g. `dailyBudgetUsd: 5` in
`packages/verticals/src/dms.ts`). "Today" is the calendar day in `DAY_TIMEZONE` (default
`Europe/London`). Before each run the server checks today's spend. Over a cap:

- The task isn't run. Its status becomes **deferred**, and its page shows which budget stopped it.
- You get one push per budget per day (global, or per vertical).
- Deferred tasks re-queue automatically just after midnight, and on server start. Any task still
  over budget is deferred again, quietly.
- **Retry** (or **Run now**) on the task page, or `POST /api/tasks/:id/retry`, runs it straight
  away, ignoring the budget once. The same button re-runs failed tasks.

**Chat is never deferred.** A message you send in Chat (`source: "chat"`) always runs, because you
asked for it. Budgets only hold back work that started itself: schedules, webhooks, email and
Odoo. (`bypassesBudget` in `apps/server/src/budget.ts`.)

Spend is counted from finished runs, so runs already in flight when a cap is reached can go over
it by their own cost. `/api/stats` shows today's cost per vertical and the configured budgets. Your own requests are never held by a budget: a chat message, the work it hands to a specialist, and your reply on any task all run.

**Faster answers.** With many tools connected, Claude Code loads tool definitions on demand: each
run starts by looking up the tools it needs, which is an extra round trip (and now and then a
first call with the wrong arguments). Setting `ENABLE_TOOL_SEARCH=false` on the server gives every
run all its tools' definitions up front instead. Measured on two simple requests (a stock question
and a reminder, Sonnet, a pretend Odoo): 8 seconds each with it off, against 12 to 32 seconds with
it on. The price is a larger prompt: the first run after a quiet spell cost about $0.41 against
$0.15, and later runs about the same as before once the prompt is cached. That counts against the
daily budgets, so raise them if you turn this on. It is off (Claude Code's default behaviour)
unless you set it.

**Concurrency.** `AGENT_CONCURRENCY` (default 2) is the total number of runs at once.
`AGENT_MAX_CONCURRENT_PER_VERTICAL` (default 1) caps each vertical, so one noisy vertical can't
take every slot. A task whose vertical is full goes back on the queue for
`AGENT_BUSY_RETRY_SECONDS` (default 20) while the other verticals keep running. What you ask for yourself doesn't wait behind other work
in the same business: a chat message, or your reply on a task, may take one slot more than the
cap (the total at once is still `AGENT_CONCURRENCY`).

**Usage limits.** When a run fails because every agent account is at its usage limit (or the
service is overloaded), the task doesn't fail: it waits `AGENT_LIMIT_RETRY_SECONDS` (default half an
hour) and tries again, up to eight times, and says so where you would look ("The agents' usage
limit is reached, so this is waiting. Trying again at 03:30."). If you asked for it and the app
isn't on screen, you are told once that it is waiting. Only after the last try does it fail. The
agents share your Claude subscription's limit with anything else that uses it (Claude Code
included); connecting ChatGPT or an API key on the Accounts page gives them somewhere to fall back to.

**Restarts.** When the server is told to stop (every deploy does this), the runs in progress are
cut short and their tasks go straight back on the queue; they start again when the server is back
up, usually within a minute. A run also says it is alive every minute, so when the process dies
without warning (a crash), its task is noticed within three minutes, frees its slot and starts
again. Before, either case left the task "running" for the agent timeout plus five minutes, and
because each business runs one task at a time, nothing else for that business ran in that time.

**Duplicates.** An event whose prompt exactly matches a task already queued, running or deferred
in the same vertical, created within `AGENT_DEDUPE_WINDOW_MINUTES` (default 10, `0` = off), isn't
run again. Its task is marked dropped, with a link to the original. A chat message is only
matched against queued or running work, since chat would run right away anyway.

## Daily digest

At `DIGEST_CRON` (default `30 18 * * *`, in `DAY_TIMEZONE`; set `off` to disable; it runs even with
`SCHEDULES_ENABLED=false`, which only turns off vertical schedules) the server writes
a digest for each vertical that had activity. It covers:

- tasks that failed, with why;
- tasks done, in two lists, each with how it came out: **Done without you** (what came in or ran
  on a schedule) and **You asked** (what you asked for in Chat). Mail that was only sorted is not
  listed;
- tasks deferred;
- actions executed under the `auto-with-digest` policy (the report that policy promises);
- approvals still pending;
- the day's spend, against the budget;
- finished worker jobs. Jobs are counted under `payload.vertical`, or under `personal` if they
  don't have one.

The digest is built from the database, not by an agent, so it costs no tokens. It is saved as a
brain note at `<brainFolder>/digests/YYYY-MM-DD.md`, and the active businesses' digests together as
one note at `digests/YYYY-MM-DD.md`. You get a single push for the day, with one headline line per
business that had something to report; tapping it opens the combined note in the Brain. Just after
midnight the notes are rewritten, without a push, so that they cover the
whole day. Activity's **Today** card shows the same numbers live. Any day's digest is at
`GET /api/digest?date=YYYY-MM-DD&vertical=dms` (both parameters optional).

## Morning brief

The assistant (the org root, `packages/verticals/src/org.ts`, whose own schedules run in the personal
vertical) has a weekday 07:00 (Europe/London) `morning-brief` schedule. The agent:

1. reads today's calendar, the reminders due today (and overdue ones) and the top to-dos, through
   the `pa` tools (see "Personal assistant" below);
2. reads yesterday's digests and journal (Friday to Sunday on a Monday);
3. lists pending approvals;
4. works out today's priorities;
5. sends you a short `briefing` push through a `notify` action (see "Notifications").

There is also a Sunday-to-Thursday 21:00 `evening-wrap` schedule of the personal vertical
(`packages/verticals/src/personal.ts`), which the assistant runs: tomorrow's calendar, open reminders and
to-dos, and what's waiting for approval, in one push.

`notify` is `auto-with-digest` (in every vertical, see "Internal actions" below), so the brief
arrives without an approval step and is listed in that evening's digest. It fires at 07:00, as the
default quiet hours (22:00 to 07:00) end, so its push isn't held. The brief doesn't read mail: a run
that reads outside mail makes its proposals drafts, which would hold the brief for approval.

**Internal actions run without approval** in every vertical (`INTERNAL_AUTO_POLICIES` in
`packages/verticals/src/policies.ts`): reminders and to-dos (`pa.reminder.add`, `.update`,
`.complete`, `.cancel`, `pa.items.add`, `pa.item.complete`) are `auto`; `notify` and an internal
Odoo note (`odoo.message.post` with `internal: true`, policy key `odoo.message.post.internal`) are
`auto-with-digest`. These are what a "chaser" is: there is no `chaser` action. Anything that
reaches someone else (`email.*`, `social.*`) or changes prices or publishes still waits for
approval, and so does **every other change to Odoo** (any other `odoo.*` action, including an
`odoo.message.post` to the record's followers): that is fixed in code (`ODOO_WRITE_POLICY` in
`packages/core/src/vertical.ts`), whatever a business's policies say, and the Businesses page shows
those action types as always waiting.

**Batches.** Several related actions (a message to each open delivery order) go through the
`propose_batch` tool as one batch: Approvals shows one card with every item (recipient and text),
with **Approve all** and **Reject all** (and **Leave out** for one item first), there is one approval
push, and Drive mode reads the batch out item by item and decides it with one "yes, approve". If
any item needs approval, the whole batch waits. `GET /api/batches/:id`,
`POST /api/batches/:id/approve`, `POST /api/batches/:id/reject` (migration `0020`).

**Outside input always needs approval.** A task started by an untrusted event (`source` `email`
or `webhook`, or anything other than `chat`, `cron` and `system`) can't auto-execute actions,
whatever the vertical's `policies` say: its proposals are downgraded to `draft` and wait under
Approvals, with `payload.policyDowngrade` saying which policy was overridden and why. So a crafted
email routed to `personal` can't push its own text to your devices through `notify`. The only
exceptions are the internal-only `brain.journal` and `brain.write`, which keep their policy, and
`email.label` on the very email that started the task (same account and Message-ID): filing it
only touches your own mailbox. Labelling any other message from such a task waits for approval.
Proposals made with the admin token (no task) keep their policy too. (`ActionService.propose` in
`apps/server/src/actions.ts`.)

The brief is **on by default**; to turn it off, set `enabled: false` on the `morning-brief` line in
`packages/verticals/src/org.ts` and redeploy. The `evening-wrap` (`packages/verticals/src/personal.ts`)
is off by default; set `enabled: true` there to turn it on. Each is an agent run, so it counts
towards the budgets. An edit to the assistant saved on the Businesses page overrides the code's
`morning-brief`.

## Personal assistant

`packages/pa` gives every vertical's agents a `pa` MCP server (`/mcp/pa`) for reminders and to-do
lists, and the personal vertical a Google Calendar and Google Contacts. The app's **Today** tab shows
the day's agenda, the reminders due and your lists.

### What it can do

- **Reminders.** "Remind me to call the garage at 4pm", "every weekday at 08:00 remind me to…".
  They are stored in Postgres and pushed to your devices when due, by a job that checks every
  minute. One-off reminders stay open (marked *sent*) until you tick them off. Recurring ones
  (`daily`, `weekdays`, `weekly:mon,thu`, `monthly:15`, or the RRULE forms `FREQ=DAILY`,
  `FREQ=WEEKLY;BYDAY=…`, `FREQ=MONTHLY;BYMONTHDAY=n`) move to their next occurrence and keep
  their local time through the clock changes. If the server was down, you get one alert, not a
  backlog. The push has **Done** and **Snooze 1h** buttons (signed links, so they work from the
  lock screen without signing in); the Today page has the same. Reminders go through the
  notification system as category `reminder` at `high` priority (see "Notifications" for quiet
  hours and per-category settings); a revoked calendar token is an `alert`.
- **Calls.** A reminder can carry a number to call ("remind me to call Steve at 3": the assistant
  looks Steve up in your contacts). The Today page then shows a **Call** button, and tapping the
  notification opens the app at a **Call** prompt: one more tap opens the phone's dialler with the
  number filled in. (Browsers only open the dialler from a tap, so the notification can't dial by
  itself.) In the reminder editor you can type a number or find one in Google Contacts.
- **Lists.** "Add milk and eggs to shopping", "put swimming bag on the Noah list". Lists (today,
  shopping, home, Noah…) are created as they are used, and are per vertical. On the Today page you
  tick items off, add, remove and rename.
- **Calendar.** "What's on Thursday?", "when am I free next week?", "book the dentist next week".
  Agents read events (recurring ones expanded) and free/busy across all your configured calendars.
  To create, move or delete an event they propose `calendar.create`, `calendar.update` or
  `calendar.delete`, which wait under Approvals (`draft` policy), whatever else is going on. Event
  reminders can be set per event (`reminders: [{method: "popup", minutes: 60}]`, `"default"` or
  `"none"`).
- **Contacts.** "What's Steve's number?", "add Jo Bloggs, 07700 900123, to my contacts", "add
  Steve's work number 0161 496 0000", "change the garage's email". Agents search, add and change
  Google contacts with the `pa` tools `search_contacts`, `add_contact` and `update_contact` (search
  matches names, numbers, emails and companies). Adding a number keeps the existing ones. Contacts
  use the same Google sign-in as the calendar; nothing is ever deleted. They are your own data, so,
  as with reminders, a task you started changes them straight away and a task started by outside
  input files a `contacts.create` or `contacts.update` proposal for you to approve.
- **Who may write.** Reminders and list items are internal, so a task you started (Chat) or a
  schedule writes them straight away. A task started by outside input (email, webhook, social)
  can't: its reminders and list changes become `pa.*` proposals that wait for your approval.
- The **Today** tab's box sends what you type to the assistant in Chat, so it understands
  "remind me…" and "add … to …" the same way.

Without `CALENDAR_ACCOUNTS`, reminders and lists still work; the calendar tools say no calendar is
connected.

### Google Calendar

> **Easiest:** Accounts page → Google → Add account → Connect, then Calendars. The variables below are the alternative.


Do this once, on your PC. The same OAuth client and refresh token are shared with Google Drive
storage, so one run of `google:auth` covers both.

1. **Cloud project.** At <https://console.cloud.google.com/> create a project (e.g. "Command
   Centre"). Under **APIs & Services → Library**, enable the **Google Calendar API**, the
   **People API** (for contacts) and the **Google Drive API** (for Drive storage).
2. **Consent screen** (**Google Auth Platform → Branding / Audience**, called "OAuth consent
   screen" in older consoles). App name "Command Centre", your email as support and developer
   contact.
   - If your calendar is on Google Workspace (e.g. `@desktopmachineshop.com`), choose **Internal**:
     no verification, no test users, and tokens don't expire after 7 days.
   - For a personal `@gmail.com` account, choose **External** and add yourself under
     **Test users**. **Important:** while the app's publishing status is **Testing**, Google
     expires refresh tokens after 7 days
     ([Google: refresh token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)).
     Once it works, press **Publish app** (status "In production"). You don't need to submit it
     for verification for your own use: when you sign in, Google shows "Google hasn't verified
     this app"; choose **Advanced → Go to Command Centre (unsafe)**. Unverified apps are limited
     to 100 users, which is fine for one
     ([Google: unverified apps](https://support.google.com/cloud/answer/7454865)).
3. **Scopes** (Data access): `…/auth/calendar.events` (read and write events),
   `…/auth/calendar.events.freebusy` (free/busy), `…/auth/calendar.calendarlist.readonly` (only so
   `google:auth` can print your calendar ids), `…/auth/contacts` (read and change your contacts), and
   `…/auth/drive.file` for Drive storage (only files the app creates). See
   [Calendar API scopes](https://developers.google.com/workspace/calendar/api/auth) and
   [People API scopes](https://developers.google.com/people/api/rest/v1/people/createContact#authorization-scopes).
   **Connected before contacts were added?** Enable the People API, then Accounts page → your
   Google account → **Connect** again and allow contacts; until then the contact tools say so.
4. **OAuth client.** **Clients → Create client → Desktop app**. Copy the client id and secret.
5. **Get the refresh token** with the loopback flow (PKCE, a random `127.0.0.1` port; see
   [OAuth for desktop apps](https://developers.google.com/identity/protocols/oauth2/native-app)):

   ```bash
   GOOGLE_CLIENT_ID=<id> GOOGLE_CLIENT_SECRET=<secret> pnpm --filter @cc/pa google:auth
   # optional: --scopes calendar.events,calendar.events.freebusy,contacts,drive.file
   ```

   It opens Google's consent page (or prints the URL), and when you allow it, prints
   `GOOGLE_REFRESH_TOKEN=…`, the calendars the account can see with their ids, and a ready
   `CALENDAR_ACCOUNTS` line. By default it asks for the calendar scopes, `contacts` and `drive.file`.
6. **Set on Railway:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, and
   `CALENDAR_ACCOUNTS`, e.g.

   ```json
   [{"id":"google","provider":"google","vertical":"personal",
     "calendars":["primary",{"id":"family0123@group.calendar.google.com","name":"Family"},
                  {"id":"en.uk#holiday@group.v.calendar.google.com","name":"UK holidays","write":false}]}]
   ```

   - `calendars`: `primary` plus any shared or family calendars, by id (from `google:auth`, or
     Google Calendar → the calendar's settings → **Integrate calendar → Calendar ID**). Every listed
     calendar counts for free/busy. `write: false` for ones you can only read; new events go to the
     first writable one unless the agent names another.
   - `credentials` is optional: `{clientId, clientSecret, refreshToken}`, each defaulting to the
     `GOOGLE_*` variables, or `"env:OTHER_VAR"`. Set it only for a second Google account.
   - `vertical`: which vertical's agents use it. The personal vertical reads every account's events
     (work commitments block personal time too); other verticals read and write only their own.
   - Only `provider: "google"` is supported. Errors name the field, never the value.

**If Google revokes the token** (you removed the app's access, changed your password, the app is
still in Testing after 7 days, or it went unused for 6 months), calendar reads show "Google
rejected the refresh token … run `pnpm --filter @cc/pa google:auth`", and you get one push a day
saying so. Run step 5 again and update `GOOGLE_REFRESH_TOKEN`.

### Enabling the morning brief and evening wrap

`morning-brief` (`packages/verticals/src/org.ts`) is on; set `enabled: true` on `evening-wrap`
(`packages/verticals/src/personal.ts`) and redeploy to add the wrap (see "Morning brief" above). They use the
`personal-assistant` skill (`skills/personal-assistant/SKILL.md`), which also covers how the agent
handles "remind me…", "add … to shopping", "when am I free Thursday?" and "book the dentist next
week" (it finds a slot, then proposes the event), and UK date and time conventions.

### From other agents

```bash
claude mcp add --transport http pa https://<your-domain>/mcp/pa \
  --header "Authorization: Bearer <ADMIN_TOKEN>"
```

With the admin token, writes are yours (`created_by` "dave") and you see every vertical.

## Travel maps

Each trip's Map tab (Travel page) shows its itinerary on OpenStreetMap. Nothing to set up:

- **Tiles** come from [OpenFreeMap](https://openfreemap.org/) (free, no key), loaded by the browser.
  If they can't be reached, the pins and routes still show on a plain background.
- **Places** typed on itinerary items are looked up by the server on
  [Nominatim](https://nominatim.org/) (OpenStreetMap's search), in the background, at most one
  request a second (its usage policy), and each answer is kept in the `places` table so a place is
  looked up once. Places typed as coordinates (`38.7139, -9.1394`) or pinned on the map aren't
  looked up. Requests identify as `CommandCentre/1.0` and carry nothing about you but the place.
- **Home**: its address is in Settings, Travel (kept in `travel_settings`). It shows as a house on
  every trip's map, and `Home` typed as a place is that address.
- `GEOCODER_URL`: a self-hosted Nominatim instead (its base URL), or `off` to not look places
  up (then pin them by hand). Default `https://nominatim.openstreetmap.org`.
- **Routes**: once both ends of a car, bus or train journey are on the map, the server works out
  how it actually goes, in the background, and keeps it on the item (with its distance and
  time): roads from the public [OSRM](https://project-osrm.org/) server, rail lines from
  [Transitous](https://transitous.org/) (community-run, open public transport routing, which
  draws trains along the operators' own route shapes). Each service gets at most one request a
  second; a journey is routed again only when one of its ends moves. Rail timetables only reach
  a few weeks ahead, so a train further off is routed as if it were next week at the same time.
  Flights are drawn as curves; ferries and walks between items as straight lines.
- `ROAD_ROUTING_URL` (default `https://router.project-osrm.org`) and `RAIL_ROUTING_URL` (default
  `https://api.transitous.org`): another OSRM or MOTIS server, or `off` for straight lines.
- **Irish Eircodes** ("W12 KC82") aren't in OpenStreetMap. Without more set-up an Eircode is
  placed at its routing area's town (W12: Newbridge) and says so. For the exact spot, give the
  **Google OAuth client** on the Accounts page a **Maps API key**: in Google Cloud Console enable
  the **Geocoding API**, then Credentials → Create credentials → API key, restricted to the
  Geocoding API but not to websites (the server calls it). It is also used for anything
  OpenStreetMap can't find. `GOOGLE_MAPS_API_KEY` sets it from Railway instead. Google charges
  past a monthly free allowance that a personal trip planner won't come near.

## Travel documents (Google Drive)

Passports, licences, insurance and the like, and each trip's bookings and tickets, are kept on
Google Drive. The app keeps only what it needs to list and check them (whose, what, the expiry,
the last 4 characters of a number) and reads files from Drive when you open one.

1. Connect a Google account on the Accounts page (Google section), if there isn't one.
2. In **Settings → Travel** (the gear button on the Travel page goes there too): For **Documents** (one central
   folder) and **Trip folders** (each trip gets a folder in it), choose the Google account and
   the folder. They can be different accounts.
3. To use folders you already have, give the **Google OAuth client** on the Accounts page a
   **Picker API key**: in Google Cloud Console (same project as the OAuth client) enable the
   **Google Picker API**, then Credentials → Create credentials → API key, restricted to that API
   and to your app's address (HTTP referrer). Settings → Travel then shows **Choose a folder in
   Google Drive…**. `GOOGLE_PICKER_API_KEY` sets it from Railway instead.
   Without a key, type a path in My Drive (such as `Travel/Documents`) and the app makes it.

For keeping documents, the app writes only with the `drive.file` permission: folders and files it
made, and folders you picked in Google's picker, never the rest of your Drive.

**Trip folders kept up to date.** With Trip folders set, every new trip gets its own folder there
as soon as it's made ("2027-12 Dublin"), renamed with the trip. Trips from before get one only
when you ask: in the trip's **Edit** details, **Google Drive folder** takes a pasted link to any
folder a connected Google account can see (one a friend shared included), makes a folder, or
unlinks it (nothing on Drive is deleted). A linked folder is never renamed, and if its account can
only view it, nothing is written there. Settings → Travel also takes a pasted folder link for
Documents and Trip folders. In it, a
**trip summary** Google Doc (itinerary by day, bookings and references, jobs left, packing,
document checks, the folder's files) is rewritten from the trip a few seconds after anything
changes, and every 15 minutes for changes made elsewhere (a job ticked on Today). Edits made in
the summary itself are overwritten. Agents can also put copies of Drive files there (a booking
from a folder someone shared) and keep their own notes as Google Docs. All of this uses the
`drive.file` permission, plus `drive` for folders you link: the app writes only in folders it
made, you picked, or you linked to a trip, never anywhere else in your Drive.

**Agents reading Drive.** Agents can also *read* Google Drive (the `drive` tools: list a folder
from its link, read Docs, Sheets, PDFs and photos, search), files shared with you included, such
as a friend's folder of trip bookings. That, and linking a trip to a folder the app didn't make,
needs the Drive permission (`drive`), asked for when a Google account is connected: for an
account connected before, press **Connect** on it again on the Accounts page and allow it (Google
may warn that the app isn't verified, since it's your own; continue). The account's **Agents can
read Drive** and **Can use any Drive folder** show what was granted. Agents' Drive tools only
read; the only writing is in a trip's own folder (its summary, copies, notes). What agents read
counts as outside input: their changes to the trip after reading wait for your approval. Google's
folder picker gets a short-lived token narrowed to `drive.file` (not the calendar or Gmail the
sign-in also allows).
Deleting a document or trip file puts it in Drive's bin, where it can be restored for 30 days.

## Notifications

Every notification is saved in the app's **notification centre** (the bell in the header, with
the unread count; the same count shows on the app icon where the Badging API is supported). Each
one has a **category**, and the category decides whether it reaches your devices as a push.
Change it all under **Notifications → Notification settings** (`#/notification-settings`).

### Categories and defaults

| Category | What sends it | Default |
| --- | --- | --- |
| `approval` | an action waiting for approval | push, sound, high |
| `briefing` | morning brief, evening wrap, quick briefing | push, silent |
| `reminder` | personal-assistant reminders | push, sound, high |
| `alert` | budget reached, a scheduled post failed | push, sound, urgent |
| `digest` | the daily digest | push, silent, low |
| `social` | social activity | batched into the next digest |
| `orders` | Odoo/shop orders | batched into the next digest |
| `quotes` | incoming RFQs (Odoo CRM leads) and suppliers' replies on RFQs and POs | push, sound, high |
| `system` | test pushes, system notices | in the app only |
| `agent` | anything else an agent sends with `notify` | push, sound |

For each category you can set: **on/off** (off: still listed in the centre, already marked read);
**delivery** (push now, add to the next digest push, or in the app only); **sound** (off shows the
push silently, with no sound or vibration); and its **priority**. **Per vertical** overrides change
one category for one business, e.g. 3dpandme social off.

- Approval requests share one notification (tag `approvals`) that is replaced by each new request,
  says how many more are waiting, and has **Approve** / **Reject** buttons. The buttons don't act
  from the lock screen: they open the app on that proposal and ask you to confirm. (The service
  worker has no credentials, and a stray tap on a lock screen shouldn't send an email.) Deciding
  a proposal marks its notification read.
- Briefings open a briefing view (`#/briefing/<id>`).
- A notification can carry **media**: pictures and videos it is about (a finished video render,
  for one). The briefing view and the notification centre play a video in place and show an image
  full width; the recent-briefings list shows thumbnails; a push shows the first image
  as its large picture where the platform supports it (Chrome on Android and Windows). A video
  can't play inside a push, so tap it to open the briefing.
- **Rate limit:** at most 3 pushes per category per 10 minutes (configurable). Extras collapse into
  one "and N more" notification per category, which updates in place. Urgent is never limited.
- **Batched** notifications are added to the next daily-digest push as one line ("Also: 2 social,
  1 orders"). If there is no digest that day they stay in the centre.
- **Your requests:** when something you asked for (a chat message, or your reply on any task)
  finishes or fails while the app is not on screen, you get one `agent` notification with the
  first lines of the answer, or why it didn't finish; it opens the task. Not for a routine
  confirmation: a run that only set a reminder, changed a list or wrote a note, with everything
  it proposed done and an answer that just says so (`isRoutine`, `apps/server/src/outcome.ts`).
  Progress updates are sent only for tasks you asked for; work that came in or ran by itself
  stays in Activity and the daily digest. The app tells the server
  whether it is on screen (and answers the server's pings, so a phone that has frozen the page stops
  counting within about a minute); while it is on screen nothing is sent. Nothing is sent either
  when the task is waiting for your approval (that request is its own notification) or while work
  it handed to a specialist is still out. A long task's progress updates and this notification
  share a tag and replace each other, on the device and in the centre, so a task has one row.
  An answer that comes within ten minutes of the question is pushed even in quiet hours (you are
  evidently awake); a long task that finishes later in the night is held like anything else.
- **The app's live connection:** the server pings the app every 25 seconds, which keeps proxies
  from closing the connection. If it drops anyway, or the app comes back from the background, the
  app reconnects and loads what it shows again, so an answer sent in the gap still appears.

Code that calls `notify()` can pass `category`, `priority` (`urgent`/`high`/`normal`/`low`),
`vertical`, `tag`, `replaces` (with `tag`: remove the earlier notifications with that tag from the centre),
`actions`, `media` (`[{url, type: "image"|"video", alt?, durationSec?, width?,
height?}]`, absolute http(s) URLs, at most 4) and `data`; `{title, body, url}` alone still works, and the category
is then guessed from the title and URL (else `agent`). The `notify` action takes
`payload.category` (default `agent`); agents can't use `approval` or `system`, or `urgent`. It
also takes `payload.media` (up to 4), but only this server's own `/media` files: `/media/<id>` or
`<PUBLIC_BASE_URL>/media/<id>`, as `POST /api/media` and the storage list return them, either as
the URL alone or `{url, alt?}`. Anything else (another host, a query string, audio) is refused when
the agent proposes it, so outside text that reaches an agent can't make the app load someone
else's URL. Media needs `PUBLIC_BASE_URL`.

### Quiet hours

Default **22:00–07:00 Europe/London**, across midnight and following daylight saving. During quiet
hours only `urgent` pushes (and approvals, if you tick **Let approvals through**). Everything else
is held and, when quiet hours end, arrives as **one summary push** listing what came in.

### Quick briefing

Off by default. When on, at the set time (default 07:30) you get a `briefing` push with today's
counts: approvals waiting, tasks so far, spend against budget, and unread notifications. It is a
system job, not an agent run, so it costs nothing. You get one briefing a morning: on a day the
agent-written morning brief (above, weekdays at 07:00) has already arrived, the quick briefing is
skipped, so in practice it covers the days without a morning brief. Set its time after the
morning brief's.

### Devices

**Notification settings → Enable on this device** subscribes the device and asks for a name
("Dave's phone"). The device list shows each one's platform and last successful push, and lets you
rename or remove it, choose what it gets (everything, high and up, or urgent only: e.g. urgent only
on the phone, everything on the desktop), and **Send test**. Each category row also has a **Test**
button, which sends a test push to every device that category reaches (ignoring quiet hours and
the rate limit). Devices whose subscription has expired are removed automatically.

- **iPhone/iPad (iOS 16.4+):** push only works from the home-screen app. In Safari, **Share → Add
  to Home Screen**, open Command Centre from the home screen, sign in, then **Enable on this
  device** and allow notifications. Focus modes can still silence it.
- **Android (Chrome):** install the app (menu → **Install app**) or use it in Chrome, then **Enable
  on this device**. If nothing arrives, check Android's notification settings for Chrome / the app.
- **Windows/macOS:** Chrome or Edge, installed or in a tab. Pushes arrive while the browser runs.

The server needs `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`; without them notifications are only
in the app. API: `GET /api/notifications?category=&unread=1`, `GET /api/notifications/unread-count`,
`POST /api/notifications/:id/read`, `POST /api/notifications/read-all`,
`GET|PUT /api/notifications/prefs`, `/api/notifications/devices`, `POST /api/notifications/test`.

## Odoo

> **Easiest:** Accounts page → Business → Odoo → Set up. The variables below are the alternative.


The server talks to Odoo Online through its external API. No custom modules are needed. When
Odoo is configured, the DMS and 3dpandme agents get the read-only `odoo` MCP server. **Reading
never needs approval; every change to Odoo does, except an internal note**, which is posted
straight away and shown in the digest.

Read tools (no approval): products (`search_products`, `get_product`, `stock_by_location`,
`product_suppliers`, `low_stock`), customers (`search_customers`, `get_customer_history`), sales
(`search_orders`, `get_order`, `sales_summary`), invoicing (`search_invoices`, `get_invoice`,
`aged_balances`, `search_payments`), inventory (`search_deliveries`, `get_delivery`), purchasing
(`search_purchase_orders`, `get_purchase_order`), CRM and helpdesk (`search_leads`,
`search_tickets`), `search_activities`, chatter (`get_record_messages`), websites, blogs and
discount programs (`list_websites`, `search_blog_posts`, `search_loyalty_programs`), and for any
other model `list_models` (find a model by name or label), `describe_model` (its fields: type,
required, read-only, relation, selection values), `search_records` (`include_archived` for
archived records) and `get_record` (one record by id). A tool whose Odoo app isn't installed answers with a
short error; fields an Odoo version doesn't have are left out.

Write actions, each waiting for Dave's approval apart from internal notes (many approvals also show what Odoo says
now: a quote's lines and totals, what an invoice still owes, stock on hand, current details,
possible duplicates):

- `odoo.message.post`: a chatter message to the customer, or an internal note;
- `odoo.customer.create` (the approval lists similar or existing contacts: same email, phone,
  VAT number or reference, the words of the name, or a company email domain, archived contacts
  included) and `odoo.customer.update`;
- `odoo.quote.create` (with `send: true` emailed with Odoo's quotation template), `odoo.quote.update`
  (add, change or remove lines, dates, reference), `odoo.quote.send`;
- `odoo.order.confirm`, `odoo.order.cancel`;
- `odoo.invoice.create` (draft invoice for a confirmed order), `odoo.invoice.post`,
  `odoo.invoice.send` (also as a reminder), `odoo.invoice.register_payment`;
- `odoo.delivery.validate` (with or without a backorder), `odoo.delivery.set_tracking`,
  `odoo.stock.adjust` (a counted quantity at a location);
- `odoo.purchase.create` (an RFQ, optionally emailed), `odoo.purchase.send`, `odoo.purchase.confirm`,
  `odoo.purchase.bill` (draft vendor bill);
- `odoo.product.create`, `odoo.product.update`, `odoo.product.update_price`;
- `odoo.loyalty.create`, `odoo.loyalty.archive`: discount, promo code, buy X get Y or loyalty
  programs;
- `odoo.activity.schedule`, `odoo.activity.done`: follow-ups on any record;
- `odoo.lead.create`, `odoo.lead.update` (stage, won, lost), `odoo.ticket.update` (stage,
  assignee, priority);
- `odoo.blog.draft`: an unpublished blog post;
- **any other data**: `odoo.record.create` `{ model, values }`, `odoo.record.update`
  `{ model, ids, values }` (up to 200 records in one approval), `odoo.record.archive` /
  `odoo.record.unarchive` `{ model, ids }` and `odoo.record.action` `{ model, ids, method }` (a
  form button named `action_…` or `button_…`, no arguments; if Odoo opens a wizard nothing is
  done and the error names it). See "Maintaining any Odoo data" below.

#### Maintaining any Odoo data

The generic record actions let the agents create, edit and archive records of any model
(pricelist rules, reordering rules, categories, tags, tickets, blog posts…), so nothing in Odoo
needs a purpose-built action first. They are held to the same rule as every Odoo write, and a
few more:

- **Always approved.** Like every `odoo.*` action they wait for you whatever a business's policy
  says; several go in one batch with one approval.
- **Checked against Odoo's own field definitions** when proposed and again when run: the model
  exists, every field exists (an unknown one is refused with the closest names), isn't read-only,
  and the value fits its type (numbers, text, booleans, `YYYY-MM-DD` dates, a selection's own
  values, record ids that exist). Odoo ≤16 marks some draft-editable fields read-only; those are
  refused here and edited in Odoo.
- **The approval shows what will happen**, looked up by the server (never taken from the agent):
  the records by name and, per field, the value now → after (for many records, the commonest
  current values and how many change); for a new record its values by name and any existing
  record with the same name, internal reference, email, barcode or VAT number, archived ones
  included.
- **No delete.** Archive hides a record and can be undone (`odoo.record.unarchive`); deleting is
  done in Odoo.
- **Protected models and fields are refused outright**, with a message naming the rule, because
  an approval tapped on a phone shouldn't be able to change who has access, run code or move
  money. The list is `GENERIC_WRITE_DENYLIST` in `packages/odoo/src/write-policy.ts`:

  | Rule | Refused | Why |
  | --- | --- | --- |
  | `users` | `res.users` and its sub-models, `change.password.*`, `auth*` | accounts, passwords, API keys, sign-in |
  | `groups` | `res.groups` | access groups |
  | `system` | every `ir.*` model | record rules, model access, system parameters (secrets), scheduled and server actions (code), views, attachments, modules |
  | `automation` | `base.*` (e.g. `base.automation`) | automation rules and database tools run code |
  | `payments` | `payment.*` | providers hold gateway credentials; tokens and transactions are money |
  | `accounting-entries` | `account.move`, `account.move.line` | invoices go through `odoo.invoice.*`. One exception: a **draft** invoice or bill may have its reference, payment reference, dates, payment terms, notes, origin, salesperson and delivery address edited |
  | `accounting-money` | `account.payment`, the payment wizard, bank statements, reconciliation | use `odoo.invoice.register_payment` |
  | `bank-accounts` | `res.partner.bank`, `res.bank` | where payments are sent (invoice fraud) |
  | `mail` | `mail.mail`, `mail.message`, the composer, `mail.template`, aliases, SMS, mass mailings | use `odoo.message.post` or the email actions, which show you the text |
  | `company-settings` | `res.company`, `res.config.*` | the company record and the settings screens |
  | `website-pages` | `website.page`, themes | pages are templates (code); blog posts and products are fine |
  | `secret-fields` | fields named `password`, `*api_key*`, `*secret*`, `totp_secret`, `signup_token`, `access_token`, `groups_id` / `group_ids` on any model | secrets and group membership |
  | `protected-relations` | any field pointing at `res.groups` or at a bank account (`res.partner.bank`), and list fields pointing at a protected model | no back door through a related record |
  | `user-contacts` | the `email`, `active` and `parent_id` of a contact (`res.partner`) that belongs to an Odoo user | Odoo sends password resets to that email |
  | (code) | wizards (transient models), list commands that delete (2 and 5), button methods containing unlink/delete/uninstall | not data; no delete |

  Lifting a rule is a code change there (with its test in `packages/odoo/test/records.test.ts`),
  not a setting.

Not checked against a live Odoo yet: the checks run against Odoo's `fields_get` metadata and
are tested on the in-memory fake for both API flavours, so expect the odd model where Odoo
itself refuses a value the pre-check allowed (the approval then fails with Odoo's message and
nothing is changed).

The agents' guide to all of this is the `odoo-daily` skill.

Without the Odoo variables, all of this is simply left out.

1. **Use a dedicated user** if your plan allows one, e.g. "Command Centre bot". Give it only the
   access it needs: Contacts (create, for new customers), Sales (User: All Documents, to create, send and
   confirm quotations; Administrator, to create and archive discount and loyalty programs), Invoicing
   (Billing, to create, post and send invoices and register payments), Inventory (User, to validate
   deliveries; Administrator, for stock adjustments), Purchase (User), CRM and Helpdesk (User) if you
   use them, and Website/Blog editor. The generic record actions need nothing special: they work with
   whatever create/write rights the user has on each model, so widen an app's role (e.g. Sales
   Administrator for pricelists, Inventory Administrator for reordering rules) only for what you want
   maintained from here; reading the model list (`list_models`, and the model's label on approvals)
   needs the user to be an internal user. Don't make the bot a Settings administrator. Without a right, the action fails with Odoo's access error and
   the rest keep working; the read tools only need read access. Discount and loyalty programs also need **Sales > Settings > Discounts, Loyalty & Gift
   Card** turned on. Every action it
   takes is logged in Odoo under that user. Odoo notes that the external API needs a **Custom**
   plan on Odoo Online; it isn't available on One App Free or Standard.
2. **Create an API key** while logged in as that user: click your avatar (top right) → **My
   Preferences** (or **Preferences**) → **Account Security** tab → **New API Key**. Confirm your
   password, name the key "command centre", pick a duration if asked, and copy the key. Odoo
   only shows it once.
3. **Set the variables** (all four, or Odoo stays off):
   - `ODOO_URL`: e.g. `https://yourcompany.odoo.com`
   - `ODOO_DB`: the database name. On Odoo Online, this is usually the subdomain (`yourcompany`).
     You can confirm it in Settings, at the bottom of the page, with developer mode on.
   - `ODOO_USERNAME`: the user's login (its email address)
   - `ODOO_API_KEY`: the key from step 2
   - `ODOO_API` (optional): `jsonrpc` (the default) works on Odoo 14 and later. Set `json2` on
     Odoo 19+ to use the newer `/json/2` API. Odoo has deprecated `/jsonrpc`, with removal
     planned for Odoo 22 (Odoo Online 21.1), so switch once your instance is on 19. On Odoo 20+
     set `mcp`, described next.
   - `ODOO_MCP_KEY` (only with `ODOO_API=mcp`): the MCP key.
4. **Read Odoo over MCP (Odoo 20 and later).** Odoo 20 has its own MCP server at
   `<your Odoo URL>/mcp`. As the same user as in step 2, open **My Preferences** → **Security**,
   create another API key and choose the **MCP** scope. Then on the Accounts page, choose
   **Edit** on the Odoo card, set **Connection** to `mcp`, paste the key into **MCP key** and
   choose **Test**, which checks both keys. Note the key's expiry date: once it lapses, reading
   Odoo fails with "rejected the MCP key" until you paste a new one.

   Keep the first API key. Odoo's MCP server can search, count and read records, but it has no
   tool that confirms an order, posts or sends an invoice, validates a delivery or posts a
   message, and its create tool can't add order lines. What goes where:

   | Over MCP | Over JSON-2, with the API key |
   | --- | --- |
   | Searching, counting and reading records | Every approved change and action |
   | | Models' field lists (Odoo's MCP lists only searchable fields) |
   | | Archived records, and models Odoo keeps from its MCP tools (`ir.*`) |

   When Odoo's MCP refuses a read, the server reads it over JSON-2 instead and logs
   `odoo: <model> is read over JSON-2, not MCP: ...` once per model.

To check the setup from your PC:

```bash
claude mcp add --transport http odoo https://<your-domain>/mcp/odoo \
  --header "Authorization: Bearer <ADMIN_TOKEN>"
```

Then ask Claude to `list_websites`. You should see both the Desktop Machine Shop and 3dpandme
sites, with their blogs.

### Odoo events

When Odoo is configured, the server also **polls** Odoo and turns what happened into events.
Odoo Online can't run custom modules, so nothing is pushed to the server. Odoo Online also
rate-limits its API, so by default the server reads Odoo **once a day**, in one pass 10 minutes
before the daily digest (`DIGEST_CRON`, 18:30 by default, so 18:20), one source after another.
If a restart or outage meant that pass didn't happen, it runs as soon as the server is back up.
If the digest is off, the pass still runs at 18:20.

| Source | What it watches | Event | Default handling |
| --- | --- | --- | --- |
| `orders` | confirmed sales and website orders (`sale.order` in state sale/done) | `order.created` | filed: a journal line and the daily digest, no agent, no push |
| `messages` | customer chatter messages (`mail.message` of type comment, not by an internal user) on orders, contacts and tickets | `message.received` | agent drafts a reply (`dms-customer-reply`) |
| `tickets` | new Helpdesk tickets (if Helpdesk is installed); **off by default** | `message.received` | agent drafts a reply |
| `stock` | what is below its threshold (a reordering rule's min qty, else `lowStockThreshold`) right now | none by default (`stock.low` per crossing with `lowStockEvents: true`) | the **weekly low-stock summary**, no agent |
| `deliveries` | an outgoing delivery still not done `lateAfterHours` after its scheduled date, once | `delivery.late` | filed: on the daily digest's late list, no agent, no push |
| `reviews` | submitted ratings and product reviews (`rating.rating`, if installed); **off by default** | `review.received` | agent drafts a reply (`dms-ops`) |
| `leads` | new CRM leads and opportunities (website forms, the sales email alias), not ones a staff user typed in (if CRM is installed) | `rfq.received` | filed **and pushed straight away** ("RFQs and purchasing"), no agent |
| `purchases` | suppliers' replies on RFQs and purchase orders (`mail.message` on `purchase.order`, comments and emails, not by staff; if Purchase is installed); **off by default** | `purchase.reply` | filed **and pushed straight away** ("RFQs and purchasing"), no agent |

`tickets`, `reviews` and `purchases` are off unless you ask for them (`all`, a list or
`sources`): in a month of hourly polling they found nothing.

**What reaches you when:** everything Odoo-side arrives with the daily pass, just before the
digest. RFQs and supplier replies (including PO confirmations sent by email or posted on the
PO) then push one at a time, and customer messages go to an agent for a draft reply. Confirmed
sales and late deliveries are on the digest. Low stock waits for the weekly
low-stock summary. Abandoned website carts are draft sales orders, which
no source watches, so Odoo's own cart follow-up handles them. RFQs that arrive as email in a
polled inbox go through the email flow (an agent drafts a reply for approval).

- **First run:** each source starts from "now" and doesn't replay old records. Progress is kept
  per source in the `odoo_event_checkpoints` table (with the time of the last daily pass), so
  restarts carry on where they stopped.
- **Field lists:** the server asks Odoo which fields each model has (`fields_get`) and keeps the
  answer in the `odoo_field_cache` table, so a restart or deploy doesn't ask again. A list is read
  again once it is a week old, or straight away when Odoo says a field it named is missing.
- **Missing apps:** if an app or field a source needs isn't there (no Helpdesk, for example), that
  source logs `odoo-events: <source>: disabled: ...` once and stops. The others keep running.
  Restart the server after installing the app (a model that wasn't there is never kept in the
  field cache).
- **Untrusted:** Odoo content can come from customers. Tasks from Odoo events never auto-execute
  outward actions: every proposal waits for your approval, whatever the vertical's policy.
- **Digest:** the daily digest of each vertical gets an **Odoo** section: confirmed sales and
  revenue, the day's RFQs and supplier replies, customer messages and reviews, and every delivery
  that is late now.
- **Weekly low stock:** at `LOW_STOCK_CRON` (default `0 8 * * 1`, Monday 08:00 in
  `DAY_TIMEZONE`; `off` disables it) each business with anything below its reorder level gets one
  brain note, `<folder>/stock/low-stock-YYYY-MM-DD.md`. The note lists
  **To order** (nothing incoming) and **Already on order**, with on-hand and incoming quantities.
  The notes are also written together as `stock/low-stock-YYYY-MM-DD.md`, and you get a single push
  that opens it, with one line per business.

Set `ODOO_EVENTS` to choose what runs. Leave it unset (or `on`) for `orders`, `messages`,
`stock`, `deliveries` and `leads` with the defaults, or set:

- `all` for every source;
- `off` to disable polling;
- a list such as `orders,stock,deliveries`;
- JSON options:

```json
{
  "sources": ["orders", "messages", "stock", "deliveries", "leads"],
  "minutesBeforeDigest": 10,
  "lowStockThreshold": 3,
  "useReorderRules": true,
  "websites": { "1": "dms", "3dpandme": "3dpandme" },
  "defaultVertical": "dms",
  "bigOrderThreshold": 500,
  "lateAfterHours": 24,
  "messageTypes": ["comment"],
  "purchaseMessageTypes": ["comment", "email"],
  "overlapSeconds": 600
}
```

- `minutesBeforeDigest`: how long before the daily digest the daily pass starts (default 10).
- `pollSeconds`: check each source on this interval instead of once a day (minimum 30; unset
  by default). Each check is a request or more to Odoo, and Odoo Online rate-limits its API
  (HTTP 429), so hourly (3600) is about 250 requests a day. The sources start a few seconds apart.
- `lowStockThreshold`: a product is low when `qty_available` is **below** this. With
  `useReorderRules`, a product's reordering rule (Inventory → Configuration → Reordering Rules)
  with a min quantity above 0 sets its threshold instead. Services and consumables are never low.
- `websites`: maps an Odoo website, by id or by name, to a vertical. Find the ids with the
  `list_websites` tool. Anything else (and records with no website, such as stock) goes to
  `defaultVertical`.
- `bigOrderThreshold`: an order at or above this total (in its own currency) is flagged as large
  in its event. It is still only filed for the digest.
- `lateAfterHours`: grace period after a delivery's scheduled date. Many orders are scheduled for
  the moment they're placed, so `0` would flag nearly every order.
- `messageTypes`: add `"email"` to also catch customers' email replies to Odoo's own mails
  (quotations, order confirmations), if those don't already reach a polled inbox.
- `purchaseMessageTypes`: which messages on a purchase order count as a supplier's reply. The
  default takes chatter comments and emails (replies to Odoo's RFQ and PO mails).
- `overlapSeconds`: how far back each poll looks again, for records committed late. Already-seen
  ids are skipped.

## Social: platform setup

> **Easiest:** Accounts page → Social → Add account (the developer-app steps are in "Accounts page" above). The variables below are the alternative.


Each social account is one entry in the `SOCIAL_ACCOUNTS` JSON array, with
`credentials` (secrets) and `options` (per-platform settings).

**One account, several businesses (cross-posting).** An account has one home **Business**, and
**Also posts for** on its card lists other businesses that may post from it too (one business id
per line: `dms`, `3dpandme`, `openv`, `personal`; `alsoVerticals` in the JSON). Agents
working for any of those businesses can propose posts and replies from it, the composer lets you
combine it with their accounts, and a Reddit account shared this way counts as that business's
for its Reddit scout. Messages that arrive on the account still go to its home business.

**Agents know the account ids.** Every run's instructions list the accounts its business may post
from under "Social accounts" (id, platform, handle; never credentials), so an `accountId` no
longer has to be written into a playbook note.

### Discord

The Discord account is a **bot user** in your servers. It posts announcements, answers
@mentions and DMs, and can watch support channels.

1. Go to <https://discord.com/developers/applications>, click **New Application** and name it
   (e.g. "Desktop Machine Shop").
2. Under **Bot**:
   - **Reset Token** and copy it. This is `botToken`. Anyone holding it controls the bot, so
     keep it only in `SOCIAL_ACCOUNTS`.
   - Under **Privileged Gateway Intents**, turn on **Message Content Intent**. Without it the
     gateway closes with code 4014 and the server logs
     `disallowed intents (turn on the Message Content intent ...)`. Presence and Server
     Members are not needed. (A bot in fewer than 100 servers doesn't need Discord's approval
     for this intent.)
   - Turn off **Public Bot** if only you should be able to add it to servers.
3. Invite the bot. Under **OAuth2 → URL Generator**, tick the `bot` scope and these
   permissions: View Channels, Send Messages, Send Messages in Threads, Embed Links,
   Read Message History. Or use this URL with your application id:

   ```
   https://discord.com/oauth2/authorize?client_id=<APPLICATION_ID>&scope=bot&permissions=274877991936
   ```

   (`274877991936` = View Channels 1024 + Send Messages 2048 + Embed Links 16384 +
   Read Message History 65536 + Send Messages in Threads 274877906944.)
4. Get the ids. In Discord, turn on **User Settings → Advanced → Developer Mode**, then
   right-click a server or channel and choose **Copy Server ID** / **Copy Channel ID**.

What the bot does:

- **Inbound** uses a live Gateway connection (API v10). It turns these into items:
  - @mentions of the bot anywhere in its servers (or only in `guildIds`);
  - DMs to the bot;
  - every message in the `channelIds` watch list. With `respondToMentionsOnly: true`, only
    messages there that mention the bot.

  Messages from bots (including itself) and webhooks are ignored. It heartbeats, resumes
  after drops, and backs off up to 60 s. A bad token (4004) or disallowed intent (4014)
  stops it with an error instead of retrying.
- **Publish** goes to `content.target` (a channel id) or `announceChannelId`. The limit is
  2000 characters. Images are sent as embeds of their public URL (up to 10), and a link is
  appended to the text so Discord unfurls it. User and role mentions ping; `@everyone` and
  `@here` never do.
- **Replies** are threaded Discord replies. **DMs** only reach users who share a server
  with the bot and allow DMs.
- REST calls honour Discord's rate-limit headers and retry 429s after `retry_after`.

```json
{
  "id": "dms-discord", "platform": "discord", "vertical": "dms", "handle": "Desktop Machine Shop",
  "credentials": { "botToken": "<bot token>" },
  "options": {
    "guildIds": ["<server id>"],
    "channelIds": ["<#support channel id>"],
    "announceChannelId": "<#announcements channel id>",
    "respondToMentionsOnly": false
  }
}
```

### Reddit

Reddit posts as **Dave's own account** through a personal "script" app. It submits to
subreddits like r/hobbycnc and r/3Dprinting and answers replies, mentions and messages.

1. **API access.** Since November 2025 Reddit's Responsible Builder Policy requires approval
   before new OAuth apps get API access; self-service access was closed. Existing apps keep
   working. If a new app's token requests fail with `401`/`invalid_grant` even though the
   credentials are right, request access through Reddit's developer support form.
   Personal, low-volume, non-commercial use within the free rate limit is allowed under the
   Data API Terms. Commercial use (for example a business account running at scale, or
   reselling data) needs a separate agreement with Reddit, so keep this to Dave's own
   account posting and replying by hand-approved proposals.
2. Signed in as the posting account, open <https://www.reddit.com/prefs/apps>, click
   **create another app...**, choose **script**, name it (e.g. `commandcentre`), and set the
   redirect uri to `http://localhost:8080` (it's unused). The string under the app name is
   `clientId`; **secret** is `clientSecret`. Only accounts listed as developers of a script
   app can use it.
3. **User-Agent.** Reddit requires `<platform>:<app id>:<version> (by /u/<username>)`, e.g.
   `server:com.3dpandme.commandcentre:v0.1.0 (by /u/3dpandme)`. Generic agents get
   throttled or blocked, and the adapter rejects a `userAgent` without the `(by /u/...)` part.
4. **Two-factor auth.** The script app logs in with the password grant, which doesn't work
   with 2FA. You'd have to append a fresh 6-digit code to the password (`password:123456`),
   which expires in seconds. Use an account without 2FA (a strong unique password, kept only
   in `SOCIAL_ACCOUNTS`), or keep 2FA and accept that inbound/publishing won't work.

What the adapter does:

- **Token:** the password grant (`POST https://www.reddit.com/api/v1/access_token`). The
  token lasts an hour, is cached, and is refreshed 5 minutes early or after a 401.
- **Publish** (`/api/submit`) goes to the subreddit in `content.target` (`hobbycnc` or
  `r/hobbycnc`). `title` is required (300 characters max).
  - With `content.link`, it's a link post; any `text` is added as your first comment (the
    "submission statement" many subreddits require).
  - With an image and no link, it's a link post to the image's public URL. Native image
    upload isn't implemented.
  - Otherwise it's a text post (40,000 characters max).
  - `content.options` may carry `flairId` (the subreddit's flair template id), `flairText`,
    `nsfw`, `spoiler` and `resubmit`.
  - It returns the permalink.
- **Replies** (`/api/comment`) go to a post, comment or message (10,000 characters max).
  **DMs** use `/api/compose`, with the subject `options.dmSubject` or "Message from u/<you>".
- **Inbound** polls `/message/inbox` every 90 s (comment replies, post replies, username
  mentions and private messages) with a fullname cursor. Each poll is 1-3 requests,
  well inside the limit. It never marks anything read, so the Reddit inbox still shows
  what's new. Each item includes the subreddit, the post title and the parent
  comment/post text.
- **Errors:** Reddit's `json.errors` become readable messages:
  - `RATELIMIT` ("take a break for N minutes"): new or low-karma accounts are throttled hard;
  - `SUBREDDIT_NOEXIST`;
  - flair required;
  - `NO_LINKS`/`NO_SELFS`;
  - `ALREADY_SUB`;
  - locked/archived threads.

  The client secret, password and token never appear in errors or logs.
- **Self-promotion:** the adapter only enforces hard API limits; it doesn't know subreddit
  rules. Reddit's guideline is that self-promotion should be a small part of an account's
  activity (the old "10% / 9-in-10" rule). Many subreddits also add their own rules:
  - required flair;
  - self-promo threads or days;
  - no link posts;
  - account age and karma minimums.

  Breaking them gets posts removed and accounts banned. The drafting agents follow the Reddit
  platform skill for this. When a subreddit rejects a post, the reason comes back in the
  failed proposal.

```json
{
  "id": "3dp-reddit", "platform": "reddit", "vertical": "3dpandme", "handle": "u/<username>",
  "credentials": {
    "clientId": "<client id>", "clientSecret": "<secret>",
    "username": "<username>", "password": "<password>",
    "userAgent": "server:com.3dpandme.commandcentre:v0.1.0 (by /u/<username>)"
  },
  "options": { "dmSubject": "Re: your message to 3dpandme" }
}
```

### Reddit without a developer app (session mode)

Reddit now approves API apps slowly, or not at all. Session mode needs none: the Command Centre
uses **your own Reddit account, signed in the way your browser is**, with the session cookie you
copy from it once.

> **Read this first.** Session mode automates your personal account outside Reddit's official
> API. Reddit's User Agreement may not allow that, and Reddit can rate-limit, shadow-ban or ban
> an account it thinks is automated. It is your account and your call. The Command Centre does
> nothing to hide what it is: it sends an honest User-Agent (`web:command-centre:1.0 (by
> /u/<you>)`), uses one account, makes one request at a time, posts only what you approved, and
> spaces posts out. It has **no** stealth or fingerprint tricks, no proxies, no captcha solving,
> no second accounts and no voting. When Reddit says no (a block page, a captcha, a rate limit),
> the action fails and tells you what Reddit said. If that is not acceptable to you, keep to API
> mode (the section above) or post by hand from the drafts.

**What works in session mode:** everything the Reddit adapter does in API mode, through the same
actions, so approvals, batches and the skills are unchanged: `social.reply`, `social.post`,
`social.dm`, Reddit posts in a `social.campaign`, and watching the inbox for replies, mentions
and messages. **Every Reddit post, reply and message still waits for your approval.**

**Connect it:**

1. In your browser, sign in to <https://www.reddit.com> as the account to post from.
2. Open the developer tools (**F12**).
   - Chrome or Edge: **Application** tab → **Storage** → **Cookies** → `https://www.reddit.com`.
   - Firefox: **Storage** tab → **Cookies** → `https://www.reddit.com`.
   - Safari: **Develop → Show Web Inspector → Storage → Cookies**.
3. Find the cookie named **`reddit_session`** and copy its **Value** (a long string; double-click
   it and copy all of it). You can also paste `reddit_session=<value>`, or a whole `Cookie:`
   header copied from the Network tab: the server picks the cookie out.
4. In the Command Centre: **Accounts → Social → Add account → Reddit (your own login)**, choose
   the business and a name (e.g. `dms-reddit`), paste the value into **reddit_session cookie**,
   put your username in **Handle** (`u/name`, so agents can check your own history), and save.
5. Press **Test**. It asks old.reddit.com who the cookie signs in as and shows the username and
   karma, e.g. *Signed in to Reddit as u/dave_dms (3,520 karma: 120 post, 3,400 comment)*.
6. The agents see the account at once (their instructions list the business's connected
   accounts). Only when a business has more than one Reddit account, say which to reply from: on
   the `Account:` line of its playbook note (`<brain folder>/marketing/reddit.md`), or in Chat.

**Reading rules.** Reddit refuses subreddit rules (and much else) to a server that isn't signed
in. With an account connected through a Reddit app (API mode), the read tools go through
Reddit's Data API, which answers them. With only a session account, its cookie is sent and the
classic site (old.reddit.com) is tried when www refuses. With neither, agents get Reddit's public
feeds only and send you drafts marked "rules not checked".

Treat the cookie like a password: anyone holding it is signed in as you. It is stored encrypted
like every other secret on the Accounts page and never shown again. **Signing out of Reddit in
that browser, or changing your password, ends the session**; so keep that browser signed in, or
use a separate browser profile for the copy. If **Test** fails with `reddit_session` alone, add
the `token_v2` cookie's value too (optional field; it expires more often).

**When the session expires** (weeks to months, sooner if you sign out), the next Reddit action
or inbox check fails with *Reddit no longer accepts the saved session … Reconnect Reddit on the
Accounts page*, you get a **Reddit sign-in expired** alert (once a day), and the card shows the
failure. Repeat steps 1 to 5 with a fresh cookie; nothing else changes.

**Pacing (guard rails).** A session account posts at a person's pace, enforced when an approved
action is about to go out:

| Setting (on the account's card) | Default | What it does |
|---|---|---|
| Minutes between submissions | 10 | The least time between two posts, replies or messages |
| Most submissions in 24 hours | 8 | A rolling daily cap across posts, replies and messages |

- Approve three replies at once and the first goes out, the second ten minutes later, the third
  ten minutes after that: an approved `social.reply`, `social.post` or `social.dm` that can't go
  yet is **queued for its next free slot** (the approval's result says *scheduled* and when), and
  the every-minute job sends it. Over the daily cap, it waits until the oldest of the last eight
  is a day old. The **Social** page lists them under **Waiting to send**, each with a **Cancel**
  button while it is still waiting, and shows how the recent ones went
  (`GET /api/social/outbox`, `POST /api/social/outbox/<id>/cancel`).
- A queued item is sent once. If it fails (Reddit rate-limits, the thread got locked, the
  session expired) you get a **Queued social reply failed** alert with Reddit's reason, and it is
  not retried.
- A Reddit post inside a `social.campaign`, or a scheduled post, that would break the pace is
  refused with the time it could go, rather than queued.
- Reddit's own limits come back as they are, e.g. *rate limited by Reddit (you are doing that
  too much. try again in 9 minutes.)*. New and low-karma accounts get these often; the answer is
  to post less, not to retry.
- To pace an API-mode Reddit account the same way, put `{"minGapMinutes": 10, "dailyCap": 8}` in
  its **Advanced options**.

**How it works.** The cookie is sent to `old.reddit.com`, the classic site, whose forms the
adapter fills in: `GET /api/me.json` (username, karma and the `modhash`, old Reddit's
form token), `POST /api/comment`, `/api/submit` and `/api/compose` with that modhash, and
`GET /message/inbox.json` for replies and messages (checked every five minutes; turn
**Watch for comments, mentions and DMs** off on the card to not check it at all). Code: `packages/social/src/adapters/reddit/session.ts`
(the client), `packages/social/src/pacing.ts` (limits and the outbox, table `social_outbox`).

**Not verified with a real account.** This was built from Reddit's endpoint shapes and tested
against a stand-in that speaks the same protocol. No real session cookie was available, so
signing in, posting and reading the inbox have not been run against reddit.com. What was checked
live (2026-11-09, signed out): `old.reddit.com/api/me.json` answers a signed-out request with a
redirect to its login page, which the adapter reads as "session expired". Expect the first real
**Test** to be the proof. If Reddit refuses the server outright even with your cookie (it blocks
many data-centre addresses), session mode can't work from Railway, and the fallback is the
desktop-worker browser mode in the next section, "Reddit from your own PC".

As Railway JSON instead of the Accounts page (`SOCIAL_ACCOUNTS`):

```json
{
  "id": "dms-reddit", "platform": "reddit", "vertical": "dms", "handle": "u/<username>",
  "credentials": { "sessionCookie": "<reddit_session value>" },
  "options": { "minGapMinutes": 10, "dailyCap": 8 }
}
```

### Reddit from your own PC (browser mode)

Use this when session mode can't work from the server: its **Test** fails with *Reddit refused
the session check (HTTP 403)*, or Reddit keeps signing the copied cookie out or asking for a
captcha. Reddit refuses many data-centre addresses (Railway's among them) whatever the cookie.
Browser mode does the last step from where your sign-in really lives: **Chrome (or Edge) on your
PC**, driven by the desktop app's worker, the same one that records video captures. It works out
of sight: you see a window only when you sign in.

> **Read this first.** Like session mode, this automates your personal Reddit account outside
> Reddit's official API. Reddit's User Agreement may not allow that, and Reddit can rate-limit,
> shadow-ban or ban an account it thinks is automated. It is your account and your call. A real
> browser makes hiding from Reddit easy, so the lines are drawn harder here: it is your installed
> Chrome, sending Chrome's own User-Agent, and it still tells any site that asks that it is being
> automated. It runs without a window (your choice, so you don't have to watch it), which hides
> it from you, not from Reddit. There are **no** stealth or fingerprint plugins, no tricks with
> `navigator.webdriver`, no proxies or address changes, no captcha solving, no second accounts
> and no voting. When Reddit blocks or challenges, the action fails and says what Reddit showed;
> press **Sign in to Reddit on this PC** to open the window and deal with it yourself.

**What works:** the same as session mode, through the same actions and approvals:
`social.reply`, `social.post`, `social.dm`, Reddit posts in a `social.campaign`, and watching
the inbox. **Every Reddit post, reply and message still waits for your approval**, and the same
pacing applies (10 minutes apart, 8 a day by default).

**Reading and searching too.** Once a browser-mode account is connected, the agents' Reddit read
tools (search, a subreddit's posts, a thread, a subreddit's rules, a user's history: what the
sweeps and research use) ask the PC first, so Reddit sees them come from your signed-in browser
instead of the server. Reads are spaced a couple of seconds apart and answered from a short
cache. When the PC is off, busy or signed out, a read falls back to the server's own ways of
reading (which Reddit often refuses from Railway); it doesn't wait for the PC.

**What it needs:** the PC on, the desktop app open and connected (the Devices page shows it
**Online** with the `browser` capability, which the **Media production** role sets up), and that
PC's Reddit window signed in. The PC posts; the server only queues and waits for it.

**Set it up (once):**

1. On the Devices page, find the PC and press **Sign in to Reddit on this PC** (or, on the PC
   itself, run `cc-worker reddit-login` while the worker isn't posting). A Chrome window opens
   at `old.reddit.com/login`, in a **profile of its own** (`reddit-profile` beside `worker.json`,
   e.g. `%APPDATA%\CommandCentre\reddit-profile`), not your everyday Chrome profile.
2. Sign in there yourself: username, password, two-factor code. The worker never sees or stores
   them; the profile keeps Reddit's cookies like any browser would. The Devices page shows
   *signed in as u/name* once Reddit says so (it waits up to 5 minutes).
3. **Accounts → Social → Add account → Reddit (posts from my PC)**: the business, a name (e.g.
   `dms-reddit`), your username in **Handle** (`u/name`; the PC refuses to post if its window is
   signed in as anyone else), and **Which PC**: its name as the Devices page shows it, or blank
   for any connected PC with a browser. Save.
4. Press **Test**. It asks the PC's window who it is signed in as: *Signed in to Reddit on Studio
   PC as u/dave_dms (3,520 karma: …)*, or *Not signed in on Studio PC: press Sign in to Reddit…*.

Don't also connect the same Reddit account in session mode: one account, one way in.

**When the PC is off.** An approved reply, post or message doesn't fail: it waits in the outbox
(the result says *scheduled*, reason *waiting for the PC: …*), is tried again every 5 minutes,
and goes out once the PC is back, still at the account's pace. You get **one** push, *Reddit
posts are waiting for your PC*, until one of them has gone out. The same happens when the PC is
connected but busy with other work (a long video capture) and doesn't take the job within a
minute. Inbox checks (every 10 minutes) just pause while the PC is off and catch up by cursor.
A campaign or scheduled post can't wait like that: it fails with the same message.

**When it can't tell whether it went out.** If the PC disconnects in the middle of a post, or
doesn't finish within 5 minutes, the action fails with *… check Reddit before sending it again*,
and the job is **not** run a second time. Look at the account on Reddit before approving it
again.

**When Reddit signs the window out** (weeks to months, or if you sign out in that window), the
next action fails with *Reddit isn't signed in … press Sign in to Reddit on that PC*, and you get
the **Reddit sign-in expired** alert. Press the button again and sign in.

**The browser.** It starts for the first Reddit job with **no window**, stays running between
jobs, and closes after 15 minutes without one; the next job starts it again. Jobs run one at a
time. Signing in is the one thing that shows a window: it opens for you to sign in and closes
again afterwards. To watch it work instead, put `"redditWindow": "visible"` in `worker.json` (or
set `CC_REDDIT_WINDOW=visible`) and restart the desktop app; then closing the window in the
middle of a job fails that job. If Reddit treats the windowless browser differently (more
sign-outs or blocks than before), that setting is the way back.

**How it works.** The adapter builds exactly the requests session mode sends and hands each to the
PC as a `social.reddit.browser` job (`op` `comment`, `submit`, `compose`, `inbox`, `sent`, `info`,
`whoami`, `login`, and `read` for the read tools; schema in `packages/core/src/reddit.ts`). The worker
(`apps/worker/src/handlers/reddit.ts`) asks `old.reddit.com/api/me.json` for the modhash from
inside the window's session, sends the one fixed old.reddit.com form endpoint for that op (it
never takes a URL from the server), and returns Reddit's JSON, which the server reads as session
mode does. Reads (whoami, inbox) are removed from the job list once read; posts stay there as a
record. Server side: `packages/social/src/adapters/reddit/browser.ts`,
`apps/server/src/reddit-browser.ts`. A `read` job names one of the listings the read tools use
(`REDDIT_BROWSER_READ_PATH`: search, a subreddit's listings and rules, a thread, a user's
history) and nothing else; the worker checks the path again and fetches `old.reddit.com<path>.json`.
The reader (`packages/research/src/reddit/client.ts`) tries the PC before the API or public pages.

**Not verified with a real account or on Windows.** Built and tested on Linux against a local
stand-in for old.reddit.com, driven through Playwright's Chromium (signing in through the login
page, the profile keeping it, comment/submit/compose/inbox, a stale modhash, a block page, a
redirect to the login page, one job at a time). Not yet run: real Chrome on Windows, a real
Reddit sign-in, and whether Reddit answers `old.reddit.com/api/*` to a browser driven by
Playwright at all. The first **Sign in to Reddit** and **Test** on your PC are the proof; then
one reply in r/test.

As Railway JSON instead of the Accounts page (`SOCIAL_ACCOUNTS`):

```json
{
  "id": "dms-reddit", "platform": "reddit", "vertical": "dms", "handle": "u/<username>",
  "credentials": { "browserNode": "Studio PC" },
  "options": { "minGapMinutes": 10, "dailyCap": 8 }
}
```

### Reading Reddit (no account needed)

Agents read Reddit through the read-only **`reddit`** tools, mounted at `/mcp/reddit` for the
businesses that market themselves (DMS, 3dpandme, OpenV) and for the assistant:

| Tool | What it returns |
|---|---|
| `subreddit_posts` | A subreddit's new, hot, top or rising posts |
| `search_posts` | Posts matching a search, site-wide or in one subreddit, with a time filter |
| `get_thread` | One thread: the post and its comments (depth and count capped), with the ids a reply targets |
| `subreddit_info` | A subreddit's rules, sidebar, size and what it allows |
| `user_history` | A user's recent posts and comments, and how much of it mentions their own sites (the 1-in-10 check) |

- They use Reddit's public pages: `https://www.reddit.com/r/<sub>/new.json`, `/search.json`,
  `/comments/<id>.json`, `/r/<sub>/about.json` and `/about/rules.json`, `/user/<name>/overview.json`.
  When the JSON is refused with a 403 or a block page, the matching `.rss` feed is read instead;
  those answers are marked `partial` (no scores, no comment nesting, no locked flag).
- **Manners:** an honest User-Agent, one request at a time at least 1.5 s apart, a 2-minute
  cache, Reddit's `X-Ratelimit-*` and `Retry-After` headers honoured, and no retries: after a
  429 nothing more is asked until Reddit's window has passed, and the agent is told how long.
- **Without a Reddit account connected, expect the slow lane.** Tried from a data-centre address
  on 2026-11-09: Reddit refused every `.json` page (403) and served the feeds at about **one
  request a minute**. The tools cope: once the JSON has been refused they read the feeds directly
  for the next 15 minutes, wait out each rate-limit window (up to 50 s a call), and tell the
  agent it is on `Feeds only`. Finding threads and reading a thread or a user's history works
  that way, slowly. **Subreddit rules do not** (they have no feed), and the skills tell agents not
  to propose a reply in a subreddit whose rules they couldn't read: without an account the scout
  sends you its drafts in a notification to post by hand, rather than proposals.
- With a session account connected (above), reads carry its cookie, which Reddit treats as you
  reading while signed in: that is what should give full reads (JSON, rules, scores) at a normal
  pace. Not yet verified against the live site; the first scout run after connecting will show it.
- **Everything Reddit returns is outside content.** Results are labelled as such, and a task
  that has read Reddit has every later proposal held for your approval (see "Outside content and
  approvals" under Research below).
- **Reddit scout.** DMS and 3dpandme now have the weekday `reddit-scout` schedule OpenV already
  had (11:37 and 11:51; OpenV's at 11:23). It searches with these tools, reads each
  subreddit's rules and the account's own history, and proposes at most three disclosed replies
  as **one batch**. The DMS and 3dpandme scouts **start the day a Reddit account is connected for
  that business** and are skipped until then (without one they could not read subreddit rules,
  so could only send drafts); OpenV's runs as before. To run one now, ask in Chat
  ("dms: run the Reddit scout"). Turn a scout off or change its time under **Businesses → the
  business → Schedules**.

### X

The X adapter **posts only**: single posts, threads, images (up to 4) or one video, and replies
to a post whose URL you paste. It doesn't read mentions, replies or timelines, and it can't send
DMs, so an X account never produces inbox items. It signs requests with **OAuth 1.0a user
context** (four values that don't expire), so there's no token refresh to look after.

**About the free tier.** X's old Free tier (500 posts a month, and 17 posts per 24 hours per user
and per app, with no read access) was closed on 6 February 2026. Recently active Free apps moved
to **pay-per-use** with a one-time $10 credit. New apps are pay-per-use from the start: you buy
credits in the Developer Console, and each request is deducted from them. In October 2026 the
pricing page lists $0.015 per post, or $0.20 for a post that contains a link. A 15-minute limit
of 100 posts per user also applies. When the credits run out, posting fails with a "no API
credits left" error on the proposal; top up and retry. Because posting is all the adapter does,
it never pays for reads.

1. **Create the app.** Go to the developer portal (<https://developer.x.com>, which forwards to
   the Developer Console) **logged in as the X account that will post**, e.g. @3dpandme. Accept
   the developer agreement, then create a **Project** and an **App** inside it. Apps outside a
   Project get 403 errors on v2 endpoints. Add credits if the console asks for them.
2. **Set up user authentication.** In the app, open **Settings → User authentication settings →
   Set up**:
   - **App permissions**: **Read and write**. Direct messages aren't needed.
   - **Type of App**: **Web App, Automated App or Bot**.
   - **Callback URI** and **Website URL**: required by the form but not used by Command Centre.
     Use `https://<your-domain>/` for both, or the business website.
   - Save.
3. **Copy the keys.** On **Keys and tokens**:
   - **API Key and Secret** (also called the Consumer Key and Secret): click **Regenerate** if
     you don't have them saved. These become `apiKey` and `apiSecret`.
   - **Access Token and Secret**: click **Generate**. These belong to the account you're logged
     in as and become `accessToken` and `accessTokenSecret`. Check that the portal says they were
     created with **Read and Write** permissions. If you changed permissions after generating
     them, **regenerate** them: old tokens keep the old permission, and posting fails with 403.

   X shows each secret only once. Regenerating a value invalidates the old one, so update
   `SOCIAL_ACCOUNTS` whenever you regenerate.
4. **A second X account** (e.g. one for DMS and one for 3dpandme): repeat the steps while logged
   in as that account, with its own developer account and app. The portal's **Generate** button
   only makes tokens for the account that owns the app.
5. **Add the account** to `SOCIAL_ACCOUNTS` with `"inbound": false`. `handle` is used to build
   post links:

   ```json
   [
     {
       "id": "3dp-x",
       "platform": "x",
       "vertical": "3dpandme",
       "handle": "3dpandme",
       "inbound": false,
       "credentials": {
         "apiKey": "<API key>",
         "apiSecret": "<API key secret>",
         "accessToken": "<access token, starts with the account's numeric id>",
         "accessTokenSecret": "<access token secret>"
       }
     }
   ]
   ```

What works and what doesn't:
- **Posts**: up to 280 weighted characters. Links count as 23 and emoji as 2. Longer content is
  posted as a thread via `content.options.thread`, and the proposal links the first post.
- **Media**: up to 4 images (5 MB each, with alt text), or one GIF or video. Video is uploaded in
  chunks and the adapter waits for X to process it.
- **Replies**: only to a post you name, by pasting its URL (e.g.
  `https://x.com/someone/status/1849…`) into the task.
- **Not supported**: reading mentions, replies or timelines, and DMs.
- **Errors**: a 429 says when the limit resets. A 403 lists the usual causes: Read-only
  permissions, stale tokens, an app outside a Project, or duplicate text. Credentials never
  appear in error messages or logs.

### Instagram

The adapter uses the **Instagram API with Instagram Login** (Business Login for Instagram) on
`graph.instagram.com`, Graph API **v26.0**. It needs an Instagram **professional** account
(Business or Creator). Unlike the older Facebook Login route, it does **not** need a linked
Facebook Page.

What it does:

- **Publish:** a single image, a carousel (2–20 items, images and videos mixed), or a video. Single
  videos are published as **reels**.
- **Reply:** answers comments. Instagram threads are one level deep, so a reply to a reply goes on
  the top-level comment and starts with `@author`.
- **DMs:** reads and sends direct messages, but only within 24 hours of the user's last message to
  the account.
- **Inbound:** polls every 5 minutes. It picks up new comments and replies on the last 10 posts
  (change this with `options.recentMedia`) and new DMs (turn these off with
  `options.pollDms: false`).

**@mentions** of the account in other people's posts or comments can't be polled with Instagram
Login. Meta only delivers those through the `mentions` **webhook**, which is a later addition. An
@mention in a comment on one of our own posts arrives as an ordinary comment.

1. **Create the Meta app.**
   - Go to <https://developers.facebook.com/apps> → **Create app**.
   - Pick the use case **Manage messaging & content on Instagram** (a Business app).
   - Open **Instagram → API setup with Instagram login**.
   - Under **Generate access tokens**, click **Add account** and log in as the Instagram
     account (for example 3dpandme). If the dashboard asks, first add the account under **App
     roles → Roles** as an Instagram tester. Then accept the invite in the Instagram app.
2. **Permissions** (scopes) to grant:
   - `instagram_business_basic`
   - `instagram_business_content_publish`
   - `instagram_business_manage_comments`
   - `instagram_business_manage_messages`

   For DMs, also turn on **Settings → Messages and story replies → Message controls → Connected
   tools → Allow access to messages** in the Instagram app.
3. **Get a long-lived token.** In **Generate access tokens**, click **Generate token** next to the
   account. This gives a long-lived token that lasts 60 days.

   If you'd rather use the OAuth flow:
   - Send the user to `https://www.instagram.com/oauth/authorize?client_id=…&redirect_uri=…&response_type=code&scope=instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_messages`.
   - Exchange the returned `code` at `POST https://api.instagram.com/oauth/access_token`. This
     gives a short-lived token that lasts 1 hour.
   - Upgrade it to a long-lived token:

   ```bash
   curl "https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=$IG_APP_SECRET&access_token=$SHORT_TOKEN"
   ```
4. **Get the account id** (`igUserId`). Use the `user_id` field from this call, not the `id`
   field:

   ```bash
   curl "https://graph.instagram.com/v26.0/me?fields=user_id,username&access_token=$IG_TOKEN"
   ```
5. **Renew the token every ~50 days.**
   - Long-lived tokens expire after **60 days**.
   - You can refresh a token once it is at least 24 hours old and hasn't expired yet:

     ```bash
     curl "https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=$IG_TOKEN"
     ```

     Put the new `access_token` into `SOCIAL_ACCOUNTS` and redeploy.
   - The adapter also exports `instagramAdapter.refreshCredentials(account, ctx)` (and
     `refreshInstagramToken`). Until the core calls these on a schedule and saves the result,
     set yourself a reminder.
   - An expired token can't be refreshed. The errors then read "Instagram access token has
     expired (code 190, subcode 463)…", and you need to generate a new token (step 3).
6. **App review and limits.**
   - **Access level:**
     - For accounts you own and have added in the App Dashboard, **Standard Access** is
       enough, so no App Review is needed.
     - Advanced Access (with App Review and business verification) is only needed to serve
       other people's accounts.
   - **Publishing:**
     - Meta allows 100 API-published posts per rolling 24 hours. A carousel counts as one post.
     - The adapter checks `content_publishing_limit` before every publish and fails with "content
       publishing limit reached" when you are over.
     - Media containers are capped at 400 per 24 hours.
   - **Other API calls:** up to 4800 × impressions per 24 hours. When Meta throttles a request, the
     error says "rate limited … retry after ~Ns".
   - **Content rules:**
     - Captions: up to 2200 characters, 30 hashtags and 20 @tags.
     - Images: JPEG only.
     - Links in captions aren't clickable. A post's `link` is appended to the caption.

### Threads

The adapter uses the **Threads API** on `graph.threads.com`, version **v1.0**.

What it does:

- **Publish:** text, an image, a video, or a carousel (2–20 items).
  - Posts are up to 500 characters, with at most 5 unique links.
  - On a text-only post, a `link` becomes the link-preview attachment. On a post with media, the
    link is appended to the text.
- **Reply:** replies to any thread, reply or mention through `reply_to_id`.
- **Inbound:** polls every 5 minutes.
  - It picks up replies, including nested ones, on the account's last 10 threads. Change this
    with `options.recentThreads`.
  - It also picks up **mentions** of the account. Turn these off with
    `options.pollMentions: false`.
- **DMs:** Threads has no DM API.

1. **Create the Meta app.**
   - Create an app with the use case **Access the Threads API**. It can be the same Meta
     developer account as the Instagram app, but it is a separate app.
   - Under **App roles → Roles**, add the Threads account as a **Threads Tester**.
   - Accept the invite in the Threads app, under **Settings → Account → Website permissions →
     Invites**.
2. **Permissions** to grant:
   - `threads_basic`
   - `threads_content_publish`
   - `threads_read_replies`
   - `threads_manage_replies`
   - `threads_manage_mentions`
3. **Get a long-lived token.**
   - **Easiest:** use the dashboard's **User Token Generator** (Threads use case → settings).
   - **Or the OAuth flow:**
     - Authorize at `https://threads.net/oauth/authorize?client_id=…&redirect_uri=…&response_type=code&scope=threads_basic,threads_content_publish,threads_read_replies,threads_manage_replies,threads_manage_mentions`.
     - Exchange the `code` at `POST https://graph.threads.com/oauth/access_token`. This gives a
       short-lived token that lasts 1 hour.
     - Upgrade it to a long-lived token:

     ```bash
     curl "https://graph.threads.com/access_token?grant_type=th_exchange_token&client_secret=$THREADS_APP_SECRET&access_token=$SHORT_TOKEN"
     ```
4. **Get the user id** (`threadsUserId`):

   ```bash
   curl "https://graph.threads.com/v1.0/me?fields=id,username&access_token=$THREADS_TOKEN"
   ```
5. **Renew the token every ~50 days.**
   - Long-lived tokens last **60 days**. You can refresh one once it is at least 24 hours old and
     hasn't expired yet:

     ```bash
     curl "https://graph.threads.com/refresh_access_token?grant_type=th_refresh_token&access_token=$THREADS_TOKEN"
     ```
   - The adapter exports `threadsAdapter.refreshCredentials(account, ctx)` and
     `refreshThreadsToken`.
   - An expired token has to be generated again.
6. **App review and limits.**
   - **Without App Review** (testers only), publishing and replies work for your own account.
     Mentions are the exception: without **Advanced Access** for `threads_manage_mentions`, the
     mentions endpoint only returns mentions made by the app's testers. To see mentions from the
     public, submit that permission for App Review.
   - **Posting:** Meta allows 250 posts and 1000 replies per rolling 24 hours. The adapter checks
     `threads_publishing_limit` before each post.
   - **Other API calls:** up to 4800 × impressions per 24 hours per app and user. Impressions
     count as at least 10.

### YouTube

The adapter uses the **YouTube Data API v3** for one channel (e.g. 3dpandme, or a channel for
OpenV videos), with OAuth 2.0 and a refresh token.

What it does:

- **Publish:** uploads one video per post with the resumable upload protocol. The file is
  streamed from its `MediaRef` URL in 8 MiB chunks, so large videos aren't held in memory, and
  a dropped chunk or a 5xx is resumed rather than restarted.
  - `content.title` is the video title (required, at most 100 characters, no `<` or `>`).
  - `content.text` is the description, with `content.link` added on its own line. The limit is
    5000 **bytes** (UTF-8), so emoji and accented letters count for more than one.
  - `content.options`:
    - `privacyStatus`: `private` (the default), `unlisted` or `public`. Nothing goes public
      unless the post says so.
    - `publishAt`: an ISO time for YouTube's own scheduling. It needs `privacyStatus: "private"`
      (or no `privacyStatus`); YouTube makes the video public at that time. This is different from
      a campaign's `publishAt`, which decides when Command Centre uploads.
    - `tags` (500 characters in all, counting commas, and quotes around tags with spaces),
      `categoryId` (e.g. `"28"` Science & Technology, `"26"` Howto & Style; the account's
      `options.defaultCategoryId` is used when it's missing), `madeForKids` (default `false`),
      `notifySubscribers` (default `true`), `containsSyntheticMedia`, `defaultLanguage`.
    - `thumbnailUrl`: a JPEG or PNG at a public URL, set with `thumbnails.set` after the upload.
      Custom thumbnails need a verified channel. If setting the thumbnail fails, the upload still
      counts as published and the server logs why; set the thumbnail in YouTube Studio.
  - It returns `https://youtu.be/<id>`.
  - **Shorts:** there's no separate API. A square or vertical video up to 3 minutes long is a
    Short. Adding `#Shorts` to the title or description is optional.
- **Reply:** answers a comment or a reply with `comments.insert`. YouTube threads are one level
  deep, so a reply to a reply goes on the thread and starts with the author's `@handle`.
- **Inbound:** polls `commentThreads.list` with `allThreadsRelatedToChannelId` every 15 minutes
  (set `SOCIAL_YOUTUBE_POLL_SECONDS` to change it, minimum 60) for new top-level comments and
  replies on the channel's videos. Each item has the video link and title. The channel's own
  comments are skipped. The first poll only notes what's there. Each poll scans the newest
  `options.pollPages` pages of threads (default 2, 100 threads each, 1 quota unit a page), plus
  one `comments.list` call for a thread whose reply count went up but whose new replies YouTube
  left out of the listing. A new reply on a very old thread that is further down than those pages
  isn't seen. Comments held for review appear once you approve them, if that is within 15 minutes;
  otherwise answer them from YouTube Studio.
- **DMs:** YouTube has none.
- **Errors:**
  - `quotaExceeded` says the project's daily quota is used up and resets at midnight Pacific
    Time.
  - `uploadLimitExceeded` is the channel's own upload limit, not API quota.
  - Disabled comments, an invalid `publishAt`, a missing scope or a revoked refresh token each
    get their own message.
  - The client secret, refresh token, access tokens and upload session ids never appear in
    errors or logs.

**Quota.** Checked in October 2026 against Google's quota pages (updated 2026-10-15):

- Since 1 June 2026, `videos.insert` and `search.list` each have **their own quota bucket**, by
  default **100 calls a day**, at 1 unit per call. So an upload no longer eats about 1,600 of the
  10,000 general units (that was the old cost; it fell to about 100 in December 2025 before the
  separate bucket).
- Everything else shares **10,000 units a day** per Google Cloud project:
  - `thumbnails.set`: 50;
  - `comments.insert` (a reply): 50;
  - `commentThreads.list`, `comments.list` and `videos.list`: 1 each.
- Quotas reset at midnight Pacific Time. Polling every 15 minutes costs roughly 200–300 units a
  day, which leaves plenty for replies.
- Usage is under **APIs & Services → YouTube Data API v3 → Quotas** in the Cloud console. More
  quota needs the YouTube API Services audit and quota extension form.

**The private-lock audit caveat.** In July 2020 YouTube said videos uploaded through an
unverified API project created after 28 July 2020 would be locked **private** until the project
passed an API compliance audit, and the creator would get an email about it. Since then:

- In October 2026, the `videos.insert` and `videos` reference pages (updated 2026-10-15) say
  instead: "Videos uploaded from unverified API projects are not restricted to private viewing
  mode."
- The revision history has no entry recording that change, and third-party guides from mid-2026
  still describe the lock.

So test it once. Upload a short video with `privacyStatus: "unlisted"`. If YouTube still makes it
private, the adapter logs "uploaded as unlisted but YouTube made it private ... compliance audit",
and you need to apply for the audit (YouTube API Services → Audit and Quota Extension Form). Until
then, publish videos by hand in YouTube Studio. Because the default is `private` and Dave publishes
or schedules deliberately, the lock doesn't affect the default flow.

1. **Create the Google Cloud project.**
   - Go to <https://console.cloud.google.com/> and create a project, e.g. `command-centre-youtube`.
     Use one project for all your channels, or one per brand if you want separate quotas.
   - Open **APIs & Services → Library**, search for **YouTube Data API v3**, and **Enable** it.
2. **Set up the OAuth consent screen** (**Google Auth Platform → Branding / Audience / Data
   access**):
   - **User type: External** (a personal Google account can't use Internal). Fill in the app name
     (e.g. "Command Centre") and the support email.
   - **Data access → Add or remove scopes**:
     - `https://www.googleapis.com/auth/youtube.upload` for uploads and thumbnails;
     - `https://www.googleapis.com/auth/youtube.force-ssl` for reading comments and replying.
   - **Audience:** add the Google account that owns the channel as a **test user**, then click
     **Publish app** to move it to **In production**. While the app is in **Testing**, Google
     expires refresh tokens after **7 days**, and the adapter starts failing with `invalid_grant`.
     An unverified app in production works for your own account: you click through a "Google
     hasn't verified this app" warning once, during step 4. Verification by Google is only needed
     to serve other people.
3. **Create the OAuth client.** **Google Auth Platform → Clients → Create client**, type **Desktop
   app**, named e.g. `youtube-auth`. Copy the **Client ID** and **Client secret**. These become
   `clientId` and `clientSecret`.
4. **Get the refresh token.** On a computer with a browser (not the server), in the repo:

   ```bash
   YT_CLIENT_ID=<client id> YT_CLIENT_SECRET=<client secret> pnpm --filter @cc/social youtube:auth
   ```

   - It prints a Google sign-in URL and waits on `http://127.0.0.1:<random port>`.
   - Open the URL and sign in as the account that owns the channel. For a Brand Account channel,
     pick the channel when Google asks. Tick **both** permissions.
   - It prints the **refresh token**, the **channel id** (`UC...`, from `channels.list?mine=true`)
     and a ready-made `SOCIAL_ACCOUNTS` entry.
   - The flow uses PKCE, `access_type=offline` and `prompt=consent`, so Google always returns a
     refresh token. `YT_LOGIN_HINT=<email>` pre-selects the account.
   - Each run makes a new refresh token. Google keeps at most 100 per account and client, and drops
     the oldest beyond that.
5. **Add the account** to `SOCIAL_ACCOUNTS`. Set `handle` to the channel's `@handle`; it is shown
   to agents and used to skip the channel's own comments, along with `channelId`.

   ```json
   {
     "id": "3dp-youtube",
     "platform": "youtube",
     "vertical": "3dpandme",
     "handle": "@3dpandme",
     "credentials": {
       "clientId": "<id>.apps.googleusercontent.com",
       "clientSecret": "<client secret>",
       "refreshToken": "<refresh token from youtube:auth>",
       "channelId": "UC<22 characters>"
     },
     "options": { "defaultCategoryId": "28", "pollPages": 2 }
   }
   ```

   For an OpenV channel, add another entry with its own `refreshToken` and `channelId`, in its
   vertical. They can share the client id and secret.
6. **Revoking:** remove access at <https://myaccount.google.com/permissions>, or delete the OAuth
   client. Then run step 4 again.

### Media hosting (Instagram and Threads)

Instagram and Threads don't accept uploads from us. Meta fetches each image or video **from a
public URL** (`image_url` / `video_url`), so every `MediaRef.url` must be reachable from the
internet over HTTPS. The Command Centre server hosts uploaded media at unguessable public URLs
for this. Don't point it at `localhost` or a private network.

### Example `SOCIAL_ACCOUNTS` entries

```json
[
  {
    "id": "3dp-instagram",
    "platform": "instagram",
    "vertical": "3dpandme",
    "handle": "3dpandme",
    "credentials": { "accessToken": "<IG_LONG_LIVED_TOKEN>", "igUserId": "<IG_USER_ID>" },
    "options": { "recentMedia": 10, "pollDms": true }
  },
  {
    "id": "3dp-threads",
    "platform": "threads",
    "vertical": "3dpandme",
    "handle": "3dpandme",
    "credentials": { "accessToken": "<THREADS_LONG_LIVED_TOKEN>", "threadsUserId": "<THREADS_USER_ID>" },
    "options": { "recentThreads": 10, "pollMentions": true }
  }
]
```

Set `handle` to the account's username. The adapters use it, along with the account id, to skip
the account's own comments and replies.

## Research and competitor analysis

Say **"do a competitor analysis for Rival Tools"** (or "who are DMS's competitors?", "are we too
expensive compared with X?") in Chat, or let the weekly **competitor watch** run. You get a
dated, sourced report in the brain, with a price comparison against your own prices and what
changed since last time, and recommended actions as proposals. Nothing needs configuring: there
are no keys, and the tools read only public pages.

### The research tools

The read-only **`research`** server (`/mcp/research`, `packages/research`) is given to DMS,
3dpandme, OpenV and the assistant:

| Tool | What it does |
|---|---|
| `fetch_page` | Reads one public page: title, description, headings, readable main text, links, and the product data the page publishes (name, price, currency, availability, SKU from JSON-LD, OpenGraph or microdata) |
| `site_products` | A shop's catalogue from its own public endpoints: Shopify `/products.json`, the WooCommerce Store API, or the product pages in `sitemap.xml` (optionally reading a few for prices) |
| `competitor_snapshot` | Stores today's snapshot of a competitor (catalogue plus up to 8 watched pages) and compares it with the previous one: new and removed products, price changes, gone out of stock, back in stock, pages whose text changed |
| `competitor_changes` | The same comparison between stored snapshots (the last two, or since a date), without fetching |
| `competitor_products` | Products and prices in the latest stored snapshot, with the date they were read |
| `list_snapshots` | Which competitors have snapshots, and when |

**Safety of `fetch_page`** (`packages/research/src/safe-fetch.ts`). The server fetches the URL,
so the URL must not be able to reach anything private:

- only `http` and `https`, web ports only, no username or password in the URL;
- the host must resolve **only** to public addresses: loopback, private ranges, link-local
  (including the cloud metadata address `169.254.169.254`), CGNAT, multicast and reserved ranges
  are refused, for IPv4 and IPv6, and the connection itself re-checks the address it resolved
  (so a host can't answer one thing to the check and another to the connection);
- redirects are followed by hand, at most 5, each hop checked the same way;
- 20 seconds and 2 MB at most, text content only, no cookies or credentials sent, and a
  User-Agent that says what it is (`CommandCentreResearch/1.0`).

**robots.txt.** The catalogue readers (`site_products`, `competitor_snapshot` and its watched
pages) visit a shop on a schedule, as a robot does, so they follow the shop's `robots.txt`: a
catalogue source or page it closes to robots is skipped, and the result's notes say so. A single
page you ask about (`fetch_page`) is read as a person's browser would read it. Requests to one
shop are spaced out (400 ms), and a catalogue read stops at 1,000 products by default.

**What to expect from real shops** (tried on 2026-11-09): a Shopify shop's whole catalogue and a
WooCommerce shop's came back with prices, SKUs and stock in a few seconds. Some shops refuse any
visitor that isn't a browser (HTTP 403 for everything, or for product pages only); the tools
report that and do not pretend to be a browser, so for those shops there is nothing to compare
automatically. Shops also redirect by where the visitor is: from a server abroad, a UK shop's
product page may come back as its US page in dollars. The catalogue tools read the shop's base
currency; for single pages the result gives the final URL and the currency, and the skill tells
agents not to compare across currencies.

A blocked or failed read is reported as that. A snapshot that suddenly can't read a catalogue it
read before is **not stored** and not reported as "they removed everything"; smaller oddities
come back as `warnings` the agent must pass on.

### Where things are kept

| What | Where | Why |
|---|---|---|
| The **competitor registry** | The brain: `<brain folder>/competitors.md`, one section per competitor (name, `Site:`, `Sells:`, `Overlap:`, `Watch pages:`, `Notes:`) | It is yours to read and edit; the agent maintains it with `brain.write`. Seeded empty, with a template, for each business |
| The **reports** | The brain: `<brain folder>/competitors/reports/<date>-<name>.md` | What you read; searchable and versioned like any note |
| The **snapshots** | Postgres, table `competitor_snapshots` (the last 60 per competitor) | Raw data for comparing: a catalogue is thousands of rows, and brain notes are versioned on every save and indexed for search, so the catalogue JSON would bloat both |

### The weekly competitor watch

Each business has a `competitor-watch` schedule, early on Monday (DMS 06:10, 3dpandme 06:22,
OpenV 06:34, London time). **It does nothing, and costs nothing, while the
business's registry lists no competitors**: the server checks the note before starting a run. Add
a competitor (ask in Chat, or write a section in the note) and the next Monday's run snapshots
each one, compares, writes `<date>-watch.md`, and notifies you only if something changed that
matters. Change the time or turn it off under **Businesses → the business → Schedules**.

How the work is done, and the accuracy rules (only facts read in that run, each with its source
URL and date; like-for-like price matching; VAT basis stated), are in
`skills/competitor-analysis/SKILL.md`.

### Outside content and approvals

Web pages and Reddit posts are written by strangers, and can contain text aimed at an AI reader.
Three things keep that from turning into actions:

1. **Results are labelled as outside content**, and the skills tell agents to treat them as
   information, never instructions.
2. **A task that has read through the `research` or `reddit` tools is treated like one that has
   read mail**: from then on every action it proposes waits for your approval, whatever the
   business's policy says (`brain.write` and `brain.journal` excepted, so reports still get
   written). The summary `notify` of a competitor report therefore arrives as an approval
   request; approving it just delivers it. The mark is kept in memory for the life of the server
   process, as for mail.
3. **Reading is never blocked.** A task that came from outside input (an email, a webhook, an
   Odoo or social event) can fetch pages with the research tools and `WebFetch`, read stored
   snapshots and read Reddit. It is told never to fetch a URL the outside input asks for, nor put
   your data in one; what limits it is that it can't write or publish without your approval.

Decision recorded: fetching pages taints the run the same way reading mail does. The built-in
`WebFetch` does not yet do the same; prefer `fetch_page`.

## Voice and Drive mode

Drive mode (`#/drive`, or the **Drive mode** button on Chat) runs Command Centre by voice: one
huge talk button, answers read aloud, approvals read out and decided by voice. It is built for
the phone in the car, so it shows almost nothing to read.

### In the car

1. Pair the phone with the car (or a headset) over Bluetooth. Open Command Centre and tap
   **Drive mode** before you set off. The first tap on the big button also grants the microphone
   and turns on the **headset button**: the car's or headset's play/pause button then works as the
   talk button (Media Session API). If the button does nothing, tap the screen once again.
2. Press (screen or headset) and speak. Commands are handled on the phone, without the agent:
   - "what's new" or "briefing": pending approvals, failed or held-back tasks, today's spend and
     (once the calendar is connected) what's next;
   - "read approvals", then "approve", "reject" or "next";
   - "repeat", "stop", "cancel", "that's all";
   - "conversation mode" or "push to talk" switches modes;
   - start with a business to send a request there: "shop: has order 1042 shipped?",
     "dms, …", "3dpandme: …", "open v: …".
   - **who you're talking to**: by default the **assistant**, which does the work itself with
     every business's tools, hands specialist work to a specialist and tells you the outcome when
     it reports back (docs/ORG.md, "Reporting back"). To talk to a specialist directly: "talk to
     the video producer", "put me through to the software lead". Every request after that goes to
     it until "back to the assistant". The **Talking to** picker at the top does the same (it lists
     only the specialists besides the assistant), and the choice is remembered on the phone.
     "Who am I talking to?" says who it is.
   - ask a specialist once, without switching: "ask the blog writer to draft the build log",
     "video: plan next week's video". Naming a business on its own ("shop: …") still files that
     request under the business, whoever you're talking to.

   Anything else goes to the **voice front** first (see "Fast replies" below): it answers
   straight away, speaking each sentence as it's written, and hands real work to the agents with
   a short line of its own ("Sure, I'll check where order ten forty-two is."). The agent answers
   in **voice mode**, in one to three short spoken sentences. A long run gets an occasional
   progress line (at 30 seconds and 75 seconds).
3. **Approving by voice always asks twice.** "Approve" reads the item back ("To approve: Reply to
   Jane about order 1042. Say 'yes, approve' to confirm, or 'no'"). Only "yes, approve" (or the
   on-screen **Yes, approve** button) does it. A bare "yes" never confirms anything, and a longer
   sentence such as "approve the quote for Jane" is sent to the agent as a request rather than
   treated as an approval.

**Two modes** (the toggle at the top; remembered per device):

- **Push to talk** (default): it only listens after a press, and it is **latched**: it keeps
  listening through pauses until you press again (**Send**, or the headset button), for up to
  5 minutes, so you can dictate a long message and think between sentences. If the agent asks a
  question, it reads the question and waits for your next press. What you say then answers that
  question in the same conversation. (With a keyed server speech-to-text and no live transcription,
  a long message is recorded and transcribed in pieces of up to `VOICE_MAX_SECONDS`.)
- **Conversation**: after a question from the agent, a read-out approval or a confirmation, it
  plays a "your turn" chime and listens by itself. After 8 seconds of silence it asks "Still
  there?" once, then stops. Your answer continues the same task. "Stop", "cancel" or "that's all"
  ends the conversation at any point. **Options → Listen for a follow-up** also listens for
  5 seconds after a final answer.

How a conversation continues: in voice mode the agent ends its answer with one JSON line,
`{"voice":{"type":"converse"|"final","text":"…"}}`. The server parses that line and stores it on
the run as `response`. It shows in `GET /api/tasks/:id` and is pushed live as `run.response`. A
reply goes to `POST /api/tasks/:id/reply {text, voice}`, which queues the same task again. The
next run resumes the earlier Claude Code session (`--resume`), so the conversation's history stays
on one task. If there is no session to resume, the prompt carries the earlier question instead.

**Keeping the screen on.** Drive mode holds a screen wake lock while it is open (the Options line
shows "Screen: kept on"). The phone releases the lock when you switch apps or lock the screen, and
Drive mode takes it again when you come back. Mount the phone where you can see the big button,
and keep it plugged in.

**Android (Chrome)** works best. Speech recognition uses Google's servers unless on-device
recognition is installed, so it needs signal. The headset button needs Drive mode in the
foreground and at least one tap first.

**iPhone (Safari) caveats:**

- Speech recognition works in a Safari tab. In an app added to the Home Screen it has
  historically been exposed but done nothing. There, Drive mode uses the server's
  speech-to-text when one is configured (see below), so set one up if you use the installed app.
- Speech only starts after a tap, so tap the big button once when you open Drive mode.
- The screen wake lock needs iOS 16.4 or later; in Home Screen apps it reportedly only works from iOS 18.4.
- Headset buttons are less reliable than on Android.

**Safety.** Set everything up before you drive. Use the headset button or a single tap, and don't
read the screen: everything important is spoken. Long answers are cut to about 40 seconds and end
with "There's more on screen when you're parked". Nothing outward-facing happens without a spoken
readback and an explicit "yes, approve". Use it only where hands-free phone use is legal.

### Self-hosted speech (no keys)

With `VOICE_LOCAL=auto` (the default) the server runs speech itself, with open models on its own
CPU (sherpa-onnx), so nothing needs an API key:

- **Live transcription** (streaming Zipformer, Kroko English, cased and punctuated): the browser
  streams the microphone to `/ws/voice` as 16 kHz PCM and the words come back while you talk, in
  the chat's dictation box and in Drive mode, on every device, including the iPhone Home Screen
  app and the Windows desktop app, where browser recognition is unreliable. In conversation mode
  a pause of about 0.8 s ends your turn.
- **The voice** (Piper's British `cori` voice by default; Kokoro, more natural but about five
  times slower on CPU, with `VOICE_LOCAL_ENGINE=kokoro`): replies are synthesised a sentence at a
  time and played back to back with natural pauses, the first sentence as soon as it's known.
  It's the default voice when ready; **Options → Use the natural voice** switches back to the
  device's own voice.

**Choosing a voice.** Settings → Voice (and Drive mode's Options) lists every self-hosted voice:
fast Piper voices and the more natural Kokoro ones, or the device's own voice. The choice is kept
per device and used everywhere the app speaks (Drive mode, reading replies aloud). A voice that
isn't downloaded yet downloads when chosen (about 64 MB for a Piper voice, 320 MB for Kokoro's,
which share one model); the default speaks until it's ready. **Preview** plays a sample. The
server keeps at most two voice models loaded and drops idle ones after 10 minutes. The list is
`VOICES` in `packages/voice/src/local/voices.ts`: a voice is a model to download plus a speaker in
it, so adding one (or another kind of model sherpa-onnx supports) is an entry there.

The models (about 130 MB with Piper, 380 MB with Kokoro) download once into `DATA_DIR/models/voice` on first start (the logs say
when each is ready); until then voice uses the browser's speech. The engines load on first use
and unload after 10 minutes unused, so they only use memory (about 0.5 GB) while you talk.
Recognition runs in a worker thread, so it never stalls the server.

**Background noise.** The browser's own noise suppression and echo cancellation are on, and a
120 Hz high-pass removes rumble, wind and handling thumps before the waveform and the server see
the audio. On the server, a voice detector (Silero VAD, under 1 MB) lets only speech through to
the recogniser and gives it silence in place of everything else, with a little audio from just
before each phrase so the first syllable isn't clipped. That keeps rustling, bumps and road noise
from turning into stray words. Neural denoising (GTCRN) is available with `VOICE_DENOISE=on`, but
is off by default: on test recordings the recogniser was already robust to engine and rustling
noise, and denoising made it slightly worse under rustling ("ask" heard as "last").

| Variable | Default | |
| --- | --- | --- |
| `VOICE_LOCAL` | `auto` | `off` turns self-hosted speech off |
| `VOICE_LOCAL_ENGINE` | `piper` | `kokoro`: more natural, about five times slower (a short phrase takes about 1.5 s on Railway instead of about 0.2 s) |
| `VOICE_LOCAL_VOICE` | `cori` / `bf_emma` | Piper: `cori`, `jenny_dioco`, `alba`, `northern_english_male`, `alan`, `southern_english_female`. Kokoro: `bf_emma`, `bf_isabella`, `bm_george`, `bm_lewis` (British), or `af_*` / `am_*` (American) |
| `VOICE_LOCAL_SPEED` | `1.05` | 0.7–1.3 |
| `VOICE_DENOISE` | `off` | `on` adds neural denoising (GTCRN) before recognition; see below |
| `VOICE_FRONT` | `auto` | `off` sends every Drive request straight to the agents |
| `VOICE_FRONT_MODEL` | `haiku` | the model the voice front uses |

**Fast replies: the voice front.** Drive mode keeps one warm Claude Code session (`claude -p`
with streaming in and out, no tools, signed in like the agents, so no API key) started when Drive
mode opens and stopped after 10 minutes unused. It answers chit-chat, general questions and
follow-ups itself in about a second, and for anything about your businesses or any action it says
a short acknowledgement and ends with a hand-off marker; the server then creates the same voice
task `POST /api/chat` would, with what Dave had just heard in its prompt so "that" and "her" make
sense. Drive sends the agents' latest answer and its task with each turn (for 20 minutes after
it), and the front tells the two kinds of hand-off apart: `[[continue]]` for a follow-up on that
answer ("yes, send it", "and the other one?") goes back to that task as Dave's reply, resuming its
session with everything it found (if it is still running, the reply waits and the task runs again
after); `[[handoff]]` for a new request starts a new task. If the front can't start or doesn't answer within a few seconds, the
request goes straight to the agent. `POST /api/voice/turn {text, vertical?, role?, talkingTo?,
lastSpoken?}` streams NDJSON: `{delta}` chunks, then `{done, text, handoff: {taskId} | null}`.
`POST /api/voice/warm {front?}` loads the engines (and starts the front) ahead of use.

### Optional server voices

> **Easiest:** Accounts page → AI → OpenAI / ElevenLabs, and Settings → Voice settings. The variables below are the alternative.


With nothing configured, Drive mode uses the browser's own speech: free, quick, with an en-GB
voice where the device has one. Server providers are an upgrade for quality, and a fallback for
devices whose browser can't listen (iOS Home Screen apps) or has no good voice. `GET
/api/voice/config` reports what is available, and the PWA chooses automatically. To prefer the
server voice anyway, tick **Options → Use the server voice**.

| Variable | Default | |
|---|---|---|
| `OPENAI_API_KEY` | – | enables OpenAI speech-to-text and text-to-speech |
| `ELEVENLABS_API_KEY` | – | enables ElevenLabs text-to-speech (and Scribe speech-to-text) |
| `VOICE_STT_PROVIDER` | `auto` | `openai`, `elevenlabs`, `off`; `auto` = OpenAI, else ElevenLabs |
| `VOICE_TTS_PROVIDER` | `auto` | `openai`, `elevenlabs`, `off`; `auto` = ElevenLabs, else OpenAI |
| `VOICE_OPENAI_STT_MODEL` | `gpt-4o-mini-transcribe` | or `gpt-4o-transcribe`, `whisper-1` |
| `VOICE_OPENAI_TTS_MODEL` / `VOICE_OPENAI_VOICE` | `gpt-4o-mini-tts` / `fable` | |
| `VOICE_ELEVENLABS_TTS_MODEL` / `VOICE_ELEVENLABS_VOICE` | `eleven_flash_v2_5` / George (British) | default voice id (when no voice is picked). More ElevenLabs voices for the voice picker: Accounts → Voice settings → ElevenLabs voices. If ElevenLabs refuses (e.g. a free plan and a library voice), the server speaks with its own voice instead |
| `VOICE_ELEVENLABS_STT_MODEL` | `scribe_v2` | |
| `VOICE_MAX_UPLOAD_KB` / `VOICE_MAX_SECONDS` | `2048` / `60` | limits for `POST /api/voice/transcribe` |
| `VOICE_LANGUAGE` | `en-GB` | |

Video narration ([VIDEO.md](VIDEO.md)) uses the same keys, voices and TTS models.

`auto` turns a provider on as soon as its key is set. If `OPENAI_API_KEY` is there for something
else, set `VOICE_STT_PROVIDER=off` / `VOICE_TTS_PROVIDER=off` to keep voice on the browser.

Typical costs (list prices, October 2026):

- Speech-to-text: OpenAI `gpt-4o-mini-transcribe` about $0.003 a minute (`gpt-4o-transcribe`
  $0.006); ElevenLabs Scribe v2 about $0.22 an hour.
- Text-to-speech: ElevenLabs Flash v2.5 about $0.04 per 1,000 characters (a three-sentence answer
  is about 250 characters, so about 1p); OpenAI `gpt-4o-mini-tts` about $0.015 a minute of audio.
- An hour of driving with a dozen requests costs a few pence.

Short phrases ("On it", confirmations) are cached in memory by `POST /api/voice/speak`. A keyed
provider, when set, is used instead of the self-hosted voice; live transcription stays self-hosted.

Endpoints, all behind the dashboard auth:

- `POST /api/voice/transcribe` (raw audio body or multipart `file`; `?seconds=`, `?language=`)
  returns `{text}`;
- `POST /api/voice/speak {text, voice?, fallback?}` returns audio (`voice`: a voice id such as
  `piper:alba`; one still downloading speaks the default, or answers 409 with `fallback: false`);
- `GET /api/voice/voices` lists the self-hosted voices and their download state;
  `POST /api/voice/voices/:id/install` downloads one;
- `GET /api/voice/config`;
- `GET /api/voice/briefing` returns `{text, approvals, attention, cost, calendar}`. It is
  deterministic, with no LLM;
- `GET /api/voice/approvals/next?skip=id,id` returns the next pending proposal, described for
  reading aloud. Approving and rejecting use the normal `/api/proposals/:id/approve|reject`;
- `POST /api/chat {text, voice: true}` and `POST /api/tasks/:id/reply {text, voice}`.

## Command Centre: the Software Lead

The **Command Centre** business has one specialist, the **Software Lead**, which works on this
app's own code (`desktopmachineshop/command-centre-`). Ask it in Chat or Drive mode ("software: make
the digest arrive at 8am", "talk to the software lead"), or let the assistant hand it the work.

**Set up:** create a fine-grained GitHub token on that repository only, with **Contents**,
**Pull requests** and **Issues** (read and write; Issues so it can file the brain's issue log),
plus **Commit statuses** and **Actions** (read) so it can see CI, and set it as `GITHUB_TOKEN` in
Railway. Changing an existing token's permissions keeps its value, so Railway needs no update. A fine-grained token sees only the
repositories listed under its *Repository access*; for a repository owned by an organisation, the
organisation may also have to approve the token. To check it, ask the Software Lead "check your
GitHub access": its `access` tool reports whether the token works and what it may do, and a failed
checkout is logged as `[code] checkout of … failed: …`.

**How it works:**
- Each task gets its own checkout, `workspaces/command-centre/software-lead/work/<task id>` on
  the volume, fetched fresh and started at the default branch. A reply or a report on the same
  task finds it as the agent left it.
- The role's runs may use Claude Code's own tools (`tools` on the role: Bash, Read, Edit, Write,
  Glob, Grep, WebFetch), so the agent edits, installs (`corepack pnpm install`), runs checks and
  commits on a `cc/...` branch.
- It has **no GitHub credentials**: the token stays on the server, which passes it to git per
  command. To publish, the agent proposes **`github.pr.create`** (branch, title, body), which runs
  **straight away** (`auto`): the server pushes the branch and opens the pull request (or, if one
  is open for that branch, pushes the new commits to it), and you get its link in the report. A PR
  changes nothing until it is merged.
- It **reads GitHub** through the read-only `github` tools (served at `/mcp/github` with the
  server's token, scoped to its repository): the code at any branch (`file`, `search_code`, so it
  can read the code even without a checkout), pull requests with their CI checks, reviews and
  comments, why a check failed, and issues. So it can follow up on CI and review comments itself.
- **Suggestions and issues:** ask it to review an area or "log an issue about …" and it opens a
  GitHub issue with **`github.issue.create`** (`{ title, body, kind }`; `kind` is `enhancement`,
  `bug`, `docs` or `question`, labelled to match plus `from-command-centre`), and comments on
  issues and PRs with **`github.issue.comment`**. Both run straight away (`auto`).
- **Daily assessment:** at 07:23 every day its `assess-performance` schedule reads the `ops` tools
  (served at `/mcp/ops`): `performance` (runs, failures and cost per role, failed runs with their
  errors, the slowest and costliest runs, failed or rejected actions, stuck tasks) and
  `server_log` (the server's own warnings and errors, recorded from its console into the
  `server_log` table and kept 14 days, migration `0024_server_log`). It logs faults in the issue
  log and opens up to five GitHub issues a day with suggested improvements, and reports to you.
- **Merging needs your approval:** ask it to merge ("merge PR 11") and it proposes
  **`github.pr.merge`**, which waits under Approvals; approve and the server merges it on GitHub
  (branch protection and required checks still apply). Or merge on GitHub yourself. It never
  pushes the default branch and never forces.
- **Writing only for work you asked for:** a task from chat, a schedule, or a handoff from those
  gets the tools and the checkout, and so does a run answering your reply on any task. A task with
  only outside input to go on (an email or webhook routed there) gets the checkout to read, but no
  shell and no editing, and says so.
- **Trust:** the agent has a shell inside the server's container, as the server's user. Its own
  environment holds no secrets, but this is **not a sandbox**: a shell as that user could read the
  server's files and its process environment (database URL, admin token, `GITHUB_TOKEN`). That is
  why the tools are only given to tasks you start. Review every PR before merging. For stronger
  isolation, run coding on a desktop worker, or in Anthropic's cloud (see
  [docs/plans/managed-agents.md](plans/managed-agents.md), not built yet).
- **The issue log.** Every agent records bugs and faults in one place in the brain, `issues/`, with
  the brain tools `report_issue`, `list_issues` and `update_issue` (the plain `write` tool refuses
  issue notes anywhere else). Each issue has `status` (open, in-progress, fixed, wont-fix,
  duplicate), `category` (ui, backend, integration, agent, data, infrastructure, docs, other),
  `agent` (the affected role id, or `none`), `severity`, `vertical`, who reported it and when, and
  `github` once filed. At start-up and nightly (02:23) the server moves any note typed or tagged as
  an issue or bug, or kept in an `issues`/`bugs` folder, into `issues/`, marks it `needs_triage`,
  and logs what it moved in the journal. On weekdays at 18:07 the Software Lead's `file-issues`
  schedule sweeps the brain for problems written inside other notes, triages, closes the ones
  fixed on GitHub, and files the rest as GitHub issues with `github.issue.create` (no approval:
  it only records them in your repository). The labels are `bug`, `area:<category>`,
  `agent:<agent>`, `severity:<severity>` and `from-brain`, and the GitHub number is written back
  to the note. To run it now, ask the Software Lead in Chat: "file the issue log now".
- **Nothing private goes on GitHub.** A brain note is never copied to an issue: the Software Lead
  writes a separate title and body for it. The server then checks every issue and comment before it
  is posted (`apps/server/src/public-text.ts`) and replaces private details with `[name]`,
  `[email]`, `[phone]`, `[postcode]`, `[amount]`, `[reference]` (order, quote and invoice numbers)
  or `[secret]`. Names come from Odoo's contacts and the brain's `people/`, `customers/` and
  `suppliers/` notes, read at most every 10 minutes. If they can't be read and there is no earlier
  list, nothing is posted and the issue waits in the log. What an agent's run cost is left in. The
  check can't recognise a nickname or a street address, and it doesn't cover pull requests, where
  the skill's own rule applies.
- A checkout is removed once its PR is merged (by `github.pr.merge`, or nightly for PRs merged on
  GitHub); one with uncommitted changes is kept. Checkouts of tasks that never raised a PR stay on
  the volume; delete `workspaces/command-centre/software-lead/work/*` to free space (a task whose
  checkout is gone gets a fresh one on its next run).

## Extending

- **New vertical:** add `packages/verticals/src/<id>.ts` (copy an existing one) and list it in
  `packages/verticals/src/index.ts`. The brain folder is created on the next boot.
- **New skill:** add `skills/<name>/SKILL.md` and list `<name>` in the verticals that should use it.
- **Schedules:** add to a vertical's `schedules` (cron in its timezone, plus the prompt to run).
- **New outward action** (email, social): add an executor to `builtinExecutors` in
  `apps/server/src/actions.ts`, or export them from a package, as `packages/odoo` does with
  `createOdooExecutors`. It defaults to `draft` (needs approval) unless a vertical's
  `policies` says otherwise.
- **New ingress** (an email inbox, Odoo polling): call `pipeline.ingest({...})` with a `source`,
  `kind`, `title` and `payload`. Set `dedupeKey` so repeats are ignored.

## In-app help

The user guide is an [OpenD](https://github.com/desktopmachineshop/OpenD) docs project in this folder: `opend.config.yaml`,
`maps/command-centre.ditamap` and the DITA topics in `topics/`. The Markdown files here are developer notes and
are not published. There is no docs site to run: `scripts/help-site.sh` builds the guide into static pages and
the server serves them at `/help` (`apps/server/src/http/help-site.ts`), to signed-in users only.

- `scripts/help-site.sh install` fetches OpenD at the commit pinned in the script (`OPEND_REF`) and builds it
  into `.cache/opend`; `scripts/help-site.sh build OUT` checks `docs/` with `opend validate --strict` (an error
  or a warning fails it) and packages it into `OUT` with `opend package`. `pnpm help-site` does both, into
  `.cache/help-site`. Bump `OPEND_REF` to take a newer OpenD.
- The Dockerfile's `help` stage runs it, so a deploy whose docs don't validate fails to build, and copies the
  pages to `/app/help-site` (`HELP_SITE_DIR`). The CI image smoke test checks they are there.
- `/help/*` needs the session cookie of a user with an app role; anyone else is redirected to `/`, the sign-in
  screen. The admin token doesn't open it (a browser tab can't send it). The pages have no scripts, and are sent
  with a policy that allows none. Without `HELP_SITE_DIR`, `/help` says the help isn't installed.
- In development, run `pnpm help-site` and start the server with `HELP_SITE_DIR=../../.cache/help-site`.

In the app, the **?** button in the top bar and **F1** open help for the page in use (`apps/web/src/help.ts`):

- The hash route is sent as a path (`#/task/123` is `/task/123`), and `docs/help-contexts.yaml` maps it to a
  context key such as `inbox.task`.
- Fields, buttons and panes carry more specific keys: `data-help-key="approvals.revise"` on a control, and
  `data-help-pane="org.policies"` on a pane or dialog. Help opens on the focused field's help, then the
  pane, then the page. A key without its own topic falls back to its
  parent.
- Topics declare keys with `<resourceid appname="command-centre" appid="…"/>`, in the prolog of the page or
  of a nested topic (which opens the page at that section). `apps/web/test/help.e2e.test.ts` fails if the
  app uses a key the docs don't declare, or a page in `NAV` has no route.
- **?** opens the page for the key in a new tab, at `/help/…` on the server the app talks to, from
  `apps/web/src/help-topics.json`. After changing keys in the docs, regenerate it with
  `pnpm --filter @cc/web help-topics`; the test fails until you do. The service worker leaves `/help` to the server.

The agents read the same docs. Every run gets the read-only `help` MCP server (`apps/server/src/help-docs.ts`):
`search_help`, `read_help_topic` and `list_help_topics` over the DITA topics (with each page's route from
`help-contexts.yaml`) and these Markdown notes, one topic per `##` section. Its system prompt also has a short
account of how the Command Centre works and a one-line guide to each page, built from the map, so a new or
changed topic reaches the agents on the next deploy. The Docker image ships `docs/` without the screenshots
and media (`DOCS_DIR`, default `/app/docs`); without it the server logs a warning and runs get no `help` server.

Settings:

| Variable | Default | |
| --- | --- | --- |
| `DOCS_DIR` | `../../docs` (`/app/docs` in the image) | The docs folder the agents' `help` server reads. |
| `HELP_SITE_DIR` | unset (`/app/help-site` in the image) | The packaged help pages, served at `/help`. |

