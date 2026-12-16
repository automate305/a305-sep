# Automate305 SEP
**Simple Sales Engagement Platform**
Supabase (state) + provider-routed SMTP (sending) + Vercel (webhook) + Cowork (trigger)

Runs **multiple campaigns from one engine**, each with its own senders and copy:

| Campaign | Sequences | Sends from | Copy |
|----------|-----------|------------|------|
| `aesthetic` | `dp4`, `clearview` | Hostinger · `aestheticdevicepro.com` (matt@ / tamiko@) | Device outreach |
| `hvac` | `hvac_a`, `hvac_b` | Google Workspace · `automate305.com` (cam@) | Automate305 HVAC / South Florida (ColdIQ copy) |

Each sequence is tagged with a `campaign`, and the sender for every email is
picked from the **same campaign** — so HVAC mail never goes out from the
aesthetic mailboxes, and vice versa.

---

## Deploy in 4 steps

### Step 1 — Supabase
1. Go to [supabase.com](https://supabase.com) → New project → name it `a305-sep`
2. SQL Editor → paste and run `supabase/schema.sql`
3. Copy your **Project URL** and **service_role key** from Settings → API

### Step 2 — Vercel
1. Push this folder to a GitHub repo (or drag to vercel.com/new)
2. Add all env vars from `.env.example` in Vercel → Settings → Environment Variables
3. Deploy — note your URL (e.g. `https://a305-sep.vercel.app`)

### Step 3 — Local setup (Cowork trigger)
```bash
npm install
cp .env.example .env.local
# Fill in your local values; never commit .env.local
npm run dev
```

Open `http://localhost:3000` for the server-rendered outreach dashboard. It
reads the existing Supabase views and tables on the server; the service-role
key is never included in client code. `DASHBOARD_ACCESS_KEY` protects contact
data and the approval controls with an HttpOnly, same-site session cookie.
Approve/skip actions execute as authenticated Server Actions and never expose
the webhook secret or Supabase key to the browser.

### Step 4 — Build a sequence and enroll contacts

Unlock the dashboard and use **Sequences** to create or edit cadence and copy.
Then use **Contacts** to upload or paste a CSV, choose the sequence, and enroll
the batch. Imports validate email addresses, de-duplicate the batch, preserve
existing contacts, honor bounced/unsubscribed suppression, and place every new
first touch in the hold queue. Importing never sends email.

Required CSV column: `email`. Supported optional columns include `first_name`,
`last_name`, `company`, `practice_name`, `title`, `phone`, `city`, `state`,
`linkedin_url`, `source`, and the personalization fields documented below.

The command-line flow remains available for automation:

```bash
# Aesthetic campaign — getleads export
node scripts/enroll-contacts.js --sequence dp4 --file contacts.json

# HVAC campaign — Automate305 / South Florida list
node scripts/enroll-contacts.js --sequence hvac_a --file hvac-contacts.json

# Run the daily trigger manually to test
node scripts/daily-trigger.js
```

Contact JSON is one object per lead. HVAC leads may carry per-prospect
personalization used by the ColdIQ copy:

```json
[
  {
    "email": "chris@pacmanhef.com",
    "first_name": "Chris",
    "company": "Pacman HVAC",
    "city": "Fort Lauderdale",
    "linkedin_url": "https://www.linkedin.com/in/chrispacc",
    "source": "clay",
    "personalized_line": "Saw Pacman HVAC covers electric and fire on top of AC. That is a lot to coordinate.",
    "pain_point": "scheduling and dispatch",
    "area": "Broward",
    "website_observation": "A few quick wins could help it convert more visitors into booked jobs."
  }
]
```

Missing personalization fields fall back to safe generic copy, so a bare
`email` + `first_name` + `company` is enough to start. The HVAC prospect list
lives in the [`cold-iq-gtm`](https://github.com/automate305/cold-iq-gtm) repo
under `gtm-outbound/prospects/` and `gtm-outbound/data/` — reshape those rows
into the JSON above before enrolling.

> **A/B split:** send prospects with a weak/no website to `hvac_a` (free-website
> carrot) and those with an established presence to `hvac_b` (ROI angle).

**Converting a raw list to enroll JSON.** `scripts/convert-contacts.js` turns a
prospect CSV — or the `cold-iq-gtm` `state.json` queue (which already carries
per-prospect personalization and A/B assignments) — into enroll-ready files,
split by sequence:

```bash
# From the cold-iq-gtm queue (keeps personalized lines + A/B split):
node scripts/convert-contacts.js --queue ../cold-iq-gtm/gtm-outbound/data/state.json

# From a CSV export (Apollo / getleads / Clay headers); --sequence optional:
node scripts/convert-contacts.js --csv prospects.csv --sequence hvac_a
```

It writes `hvac_a.contacts.json` / `hvac_b.contacts.json` (matched by
`.gitignore`, so lead data never lands in git), strips legal suffixes from
company names, de-dupes by email, and prints the exact `enroll-contacts.js`
commands to run next.

---

## Daily workflow

```
Morning → node scripts/daily-trigger.js
          ↓
          Verifies active SMTP accounts (no email sent)
          ↓
          Resets sender counts
          ↓
          Calls Vercel /api/send
          ↓
          Pulls approved items from today's queue in Supabase
          ↓
          Sends via campaign-matched SMTP (Google or Hostinger)
          ↓
          Updates enrollment step + next_send_date
          ↓
          Prints summary to terminal
```

The trigger processes **every** active campaign in one run; each email draws a
sender from its own campaign pool. A sender must be active, marked `warmed`,
have remaining daily capacity, and have a usable `SMTP_PASS_*` credential.
New enrollments default to `held` for first-touch approval. Approving an item in
the dashboard moves it into the next protected send run; skipping pauses it.

---

## Sender warmup and campaign ramp

Warm each new real mailbox for 2–3 weeks with campaign sending disabled. Once
mailbox health is stable, set `warmed=true`, set `active=true`, and use this
conservative campaign ramp:

| Days | limit per active mailbox | Notes |
|------|--------------------------|-------|
| 1–3  | 5   | Start here |
| 4–7  | 10  | |
| 8–14 | 15  | |
| 15+  | 25  | Full send |

- **Aesthetic / Hostinger** (`aestheticdevicepro.com`): matt@ and tamiko@ are
  the two real mailboxes. They start inactive and blocked from campaign sends
  until warmup is complete. Aliases remain inactive because they are not
  independent mailbox capacity.
- **HVAC / Google Workspace** (`automate305.com`): cam@ is the confirmed warmed
  sender and starts at 5/day. `SMTP_PASS_CAM` must contain a Google App Password.
  camilo@ / hello@ / sales@ stay inactive unless they become real mailboxes and
  complete their own warmup.

### Deliverability before you scale
- Set up **SPF, DKIM, and DMARC** on both sending domains before raising limits.
- Run the protected `/api/readiness` check before enabling campaign sends. It
  authenticates each active positive-limit mailbox without sending a message.
- Every sequence send includes `List-Unsubscribe` (an https one-click URL
  plus `mailto:` to the reply mailbox, subject `unsubscribe`) and, when that
  URL is https, `List-Unsubscribe-Post: List-Unsubscribe=One-Click`. The
  visible footer is off unless `EMAIL_FOOTER_ENABLED` or
  `EMAIL_FOOTER_CAMPAIGNS` turns the reply-only line on. `aesthetic` stays
  off unless it is named. The header is not affected by that switch.
- One-click links are signed with `UNSUBSCRIBE_SECRET`, or a key derived from
  `WEBHOOK_SECRET`. Set `PUBLIC_BASE_URL` or `OUTBOX_PUBLIC_URL` to the https
  origin that serves `/api/unsubscribe` (production custom domain:
  `https://outbox.automate305.com`).
- A reply or mailto whose subject or new text asks to unsubscribe, be removed,
  or stop marks that contact unsubscribed and stops the sequence. A normal
  reply still stops the sequence as a reply and does not set the unsubscribe
  flag. Quoted text is ignored, so an old footer line in the thread does not
  count.
- Keep the 3s inter-send throttle (in `pages/api/send.js`) to stay under SMTP limits.

To see the headers on a rendered message without sending mail:

```bash
node scripts/render-list-unsubscribe.mjs
```

---

## Managing replies / bounces

The weekday send reads the sending inboxes first. A message from a contact stops that person's active, held, and paused steps and suppresses the address. The same check runs every day at 7:30 AM ET via `/api/cron/daily-replies`. A permanent SMTP refusal (5xx to the recipient, not an authentication failure) is recorded as a bounce and is not retried the next morning.

The manual endpoint remains for anything the inbox check did not see:

```bash
# Someone replied — stop sequence
curl -X POST https://a305-sep.vercel.app/api/update-status \
  -H "x-a305-secret: YOUR_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"email": "contact@practice.com", "status": "replied"}'

# Hard bounce
curl -X POST https://a305-sep.vercel.app/api/update-status \
  -d '{"email": "bad@email.com", "status": "bounced"}'

# Unsubscribe request
curl -X POST https://a305-sep.vercel.app/api/update-status \
  -d '{"email": "contact@practice.com", "status": "unsubscribed"}'
```

---

## Sequence cadence

Sequences can be any number of steps; `delay_days` on each template row = days
after the previous step. The engine advances to the next step automatically and
marks the enrollment `completed` when no further step exists.

**Aesthetic** (`dp4`, `clearview`) — 3 steps, 12 days:

| Step | Day | Template |
|------|-----|----------|
| 1    | 0   | Intro / hook |
| 2    | +4  | Follow-up angle |
| 3    | +8  | Breakup / last touch |

**HVAC** (`hvac_a`, `hvac_b`) — 4 email steps, 14 days:

| Step | Day | `hvac_a` (offer-led) | `hvac_b` (ROI angle) |
|------|-----|----------------------|----------------------|
| 1    | 0   | opener               | research drop |
| 2    | +3  | proof                | the numbers |
| 3    | +7  | free website         | peer move |
| 4    | +14 | breakup              | direct ask |

> The ColdIQ HVAC playbook also has LinkedIn and phone touches between emails.
> Those are **manual** and out of scope for this SMTP engine — run them from the
> `cold-iq-gtm` task lists. This SEP handles the email touches only.

---

## Outbox MCP

`mcp/server.mjs` is a stdio MCP the agent can use to run Outbox. It calls this app's HTTP API. It does not hold SMTP passwords.

Copy `mcp/cursor-mcp.example.json` into your Cursor MCP config. Set `OUTBOX_URL` to the deployed origin and `OUTBOX_SECRET` to the same value as `WEBHOOK_SECRET`. Keep the secret out of git.

Enroll always leaves the first touch held. `outbox_review_hold` approves or skips one hold. `outbox_send_approved` processes only the already-approved queue, and only when `confirm` is `send-approved-queue`.

### Reading prospect replies

`outbox_read_replies` reads the active sending inboxes for one campaign (default `aesthetic`) and returns prospect replies. Optional `sequence` keeps one sequence, such as `dp4`, `dp4_b`, `clearview`, or `clearview_b`. `since_hours` defaults to 72 and cannot exceed 336. `limit` defaults to 20 and cannot exceed 50.

Each row includes the mailbox that received the reply, the prospect email and name when known, the sequence, and the step last sent to that person from that mailbox before the reply. Reply text is plain text, trimmed to 8000 characters. The quoted original comes from the reply itself. `send_log` stores the step and subject, not the outbound body, so `sent_body` is null. Each mailbox contributes its newest 100 prospect replies in the window before `limit` is applied.

The tool calls `GET /api/replies`. That route opens each inbox read-only and fetches with `BODY.PEEK`, so it does not mark mail read, move it, delete it, or send anything, and it does not change contact status. Stopping a contact who replied stays on the daily reply cron. A mailbox that cannot be read is listed in `errors`; the other mailboxes are still returned. Seeds, our own domains, and bounce daemons are skipped with the same check the cron uses. That check does not recognize auto-replies or out-of-office.

No new environment variable and no database migration. After this is deployed, restart the process that runs `node mcp/server.mjs` so the new tool shows up. The stdio server is not a separate Vercel function; the inbox read runs on the deployed app, which already has the mailbox passwords.

Run it directly with `node mcp/server.mjs`.

### LinkedIn intent signals

Outbox can watch buying signals, match them to an ICP, score them, and draft LinkedIn and email copy. LinkedIn messages are never sent by the app. A person copies the approved note, sends it from LinkedIn, and marks it sent. An approved email is handed to the existing enroll path with `approval_required` forced on, so the first touch stays in the hold queue.

The rows live in the `li` schema:

| Table | Holds |
|-------|--------|
| `li.icps` | One row per client. Titles, company types, geos, keywords, and optional employee and score thresholds. |
| `li.signal_sources` | Which provider and signal kind run for that ICP, plus a JSON config. |
| `li.signals` | Hiring, funding, job-change, and post-engagement events. |
| `li.profile_snapshots` | Periodic profile snapshots. The first one is a baseline. A later title or company change becomes a job-change signal. |
| `li.prospects` | A person, their ICP, score, status, and source signal. |
| `li.messages` | Invite note, DM, or email draft, with `approved_by`, `approved_at`, and `sent_at`. |
| `li.events` | Append-only log of reviews, handoffs, and hand-sent marks. |

Seeded ICPs (edit them in Supabase; the scanner reads the rows):

| Client | Who |
|--------|-----|
| Exec and JustCall | HR executives (CHRO, VP People, Head of HR, and the other titles on the row), largely at SaaS companies. Smaller to mid-size first. Employee min and max are empty until you set them. |
| RunEven | Mid-market and SMB companies. Established marketing and SEO firms are a strong fit. |
| Automate305 | Home services (roofing, HVAC, electrical, plumbing, mold restoration) in Miami and South Florida. |

Providers, behind one interface: GetLeads for funding (`GET /api/v1/funding/signals`) and hiring (GetLeads MCP `search_jobs`), Apify for LinkedIn post search, reactions, comments, profile snapshots, company employees, and the curious_coder jobs actor. A missing `APIFY_TOKEN` or `GETLEADS_API_KEY` skips that provider and continues. The daily cron is `GET /api/cron/daily-linkedin` at 11:00 UTC. It does not send anything. Set `LI_SCAN_ENABLED=false` to pause it. Hard caps in `lib/li/constants.js` keep a configured `max_items` from requesting a large scrape. Company-employee lookup is the `linkedin_find_prospects` tool, not the daily cron.

New environment variables (also in `.env.example`):

| Variable | Required | Role |
|----------|----------|------|
| `APIFY_TOKEN` | For Apify sources | Apify API token. Missing: those sources skip. |
| `GETLEADS_API_KEY` | For GetLeads sources | Already used for contact enrichment. Missing: funding and hiring skip. |
| `LI_LLM_API_KEY` | For model drafts | OpenAI-compatible key. Missing: rubric score and a short template draft. |
| `LI_LLM_BASE_URL` | No | Defaults to `https://api.openai.com/v1`. |
| `LI_LLM_MODEL` | No | Defaults to `gpt-4o-mini`. |
| `MCP_BEARER_TOKEN` | For remote MCP | Bearer token Claude sends to `/api/mcp`. Missing: the endpoint returns 401. |
| `LI_SCAN_ENABLED` | No | `false` pauses the daily scan. |

Apply `supabase/migrations/20261213_li_intent_signals.sql` in the Supabase SQL editor. Then open Project Settings, Data API, Exposed schemas, and add `li`. Keep `public`, `sep`, and `tracker` in that list. The tables are service-role only (RLS on, no anon policies).

HTTP routes under `/api/li/*` use the same `x-a305-secret` header as enroll and review. The review page is `/linkedin` in the dashboard.

Stdio tools, in addition to the existing `outbox_*` tools: `linkedin_signals_scan`, `linkedin_find_prospects`, `linkedin_score_icp`, `linkedin_draft_messages`, `linkedin_review_queue`, `linkedin_mark_sent`, `linkedin_set_status`, `linkedin_to_outbox`, `linkedin_daily_report`.

`linkedin_mark_sent` runs only when `confirm` is `mark-linkedin-sent`. It records that a person already sent the note. `linkedin_to_outbox` runs only when `confirm` is `handoff-to-outbox`, and the enroll body always sets `approval_required` to true.

Remote MCP for Claude custom connectors: `https://outbox.automate305.com/api/mcp`. It is stateless Streamable HTTP. POST a JSON-RPC body with `Authorization: Bearer <MCP_BEARER_TOKEN>`. The same URL lists both the LinkedIn tools and the existing `outbox_*` tools. A request without that bearer token is rejected. In Claude, add a custom connector, set the server URL to that address, and choose bearer authentication with `MCP_BEARER_TOKEN`. Restart a local `node mcp/server.mjs` after deploy so the stdio process loads the new tool list. The remote endpoint updates with the Vercel deploy.

## API endpoints

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/send` | POST | Process today's queue |
| `/api/enroll` | POST | Add contacts to a sequence |
| `/api/update-status` | POST | Mark replied/bounced/unsubscribed |
| `/api/unsubscribe` | GET, POST | Confirm page (GET changes nothing). POST is the signed one-click opt-out |
| `/api/health` | GET | Public placeholder-aware config check |
| `/api/overview` | GET | Sequences, sender caps, pipeline counts, held rows |
| `/api/review` | POST | Approve or skip one held enrollment |
| `/api/readiness` | GET | Protected, no-send SMTP authentication check |
| `/api/replies` | GET | Protected read of prospect replies. Sends nothing and changes no contact |
| `/api/dashboard` | GET | Read-only aggregate data for the operator dashboard |
| `/api/li/*` | GET/POST | LinkedIn scan, score, drafts, review, hand-sent mark, and Outbox handoff |
| `/api/mcp` | POST | Remote Streamable HTTP MCP. Bearer `MCP_BEARER_TOKEN` |
| `/api/cron/daily-linkedin` | GET | Daily signal scan. Bearer `CRON_SECRET`. Sends nothing |

The handlers live under `pages/api/` so their public URLs and request/response
contracts remain unchanged alongside the App Router dashboard.

The mutation endpoints, `/api/readiness`, and `/api/dashboard` require the
`x-a305-secret` header (`/api/dashboard` accepts `DASHBOARD_PASSWORD` if set,
else `WEBHOOK_SECRET`). `/api/health` is unauthenticated by design and reports
booleans only. Values copied unchanged from `.env.example` are treated as
unconfigured.

Run the readiness check only from a trusted terminal. It opens SMTP connections
and authenticates, but it does not send email:

```bash
curl https://a305-sep.vercel.app/api/readiness \
  -H "x-a305-secret: $WEBHOOK_SECRET"
```

---

## Operator dashboard

`/dashboard.html` is a lightweight command center for watching the engine —
open it in a browser and enter your dashboard key (the value of
`DASHBOARD_PASSWORD`, or `WEBHOOK_SECRET` if that's unset).

It shows, live from Supabase:
- **KPIs** — sent today, queued today, active / replied / completed, contacts, unsubscribes, bounces
- **Pipeline by sequence** — per-sequence funnel across both campaigns
- **Senders & warmup** — each mailbox's `sends_today / daily_limit` with a warmup bar, grouped by campaign
- **Today's queue** — who is scheduled to go out today
- **Recent activity** — the latest sends and their status

All Supabase access is server-side (`/api/dashboard` uses the service key); the
browser only ever receives aggregated JSON — no secrets, no service key. The key
you type is kept in that browser's `localStorage` only.
