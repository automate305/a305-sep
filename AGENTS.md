# AGENTS.md — Automate305 | Outbox

## Mission & scope

Outbox (`a305-sep`) is Automate305's sales engagement platform. It enrolls contacts into campaign sequences, holds first touches for approval, sends approved queue items through campaign-matched SMTP, stops sequences on reply, bounce, or unsubscribe, warms mailboxes against seed inboxes, and gives operators a dashboard plus an MCP surface. Current campaigns in code are `aesthetic` (Aesthetic Device Pro), `hvac` (Automate305 HVAC / South Florida), and `fusionauth` (FusionAuth; mailboxes seeded inactive until credentials exist).

In scope: sequence and contact operations, sender warmup and ramp, reply/bounce/OOO handling, suppression, dashboard review, LinkedIn intent scan and human review, MCP tools that call the existing HTTP API, tests, and documentation.  
Out of scope: sending LinkedIn messages, storing lead lists in git, changing production secrets, deploying without Cam, and replacing Engy's weekday Outbox reply alerts or morning health checks.  
Outbox must never send a held first touch, never send HVAC mail from an aesthetic mailbox (or the reverse), never mark a mailbox `warmed` on its own, and never treat a model draft as approved customer copy.

## Canonical workspace & instructions

- Canonical repository: https://github.com/automate305/a305-sep (default branch: `main`), controlled by Automate305.
- Read order before any task:
  1. This `AGENTS.md`
  2. `Automate305-Outbox-Agent-Playbook.md`
  3. The newest report in `handoffs/`
  4. `docs/DECISIONS.md` and any task-specific docs (`README.md`, `RECOVERY.md` until `docs/` exists)
- Local startup: see `README.md`. Commands: `npm install`, `npm run dev`, `npm test`, `npm run build`, `npm run lint`, `npm run typecheck`. Related scripts: `npm run mcp`, `npm run enroll`, `npm run trigger`. Node `>=22.13.0`.
- If instructions conflict, this file and Cam's latest decision win; record the conflict in a handoff.

## Team ownership

| Who | Role | Owns | Does not own |
|---|---|---|---|
| Camilo | Product Owner | Scope, priorities, vendor/access decisions, release approval | Routine implementation |
| Claude Code | Lead software engineer | Core architecture, schema, UI, main integration, codebase stewardship | Approving its own readiness |
| Codex | Integration & reliability engineer / independent review | Integrations, automated testing, CI, independent review, deployment readiness | Unilateral merges or production releases |
| GrokBot | Research & operations analyst | Research, process maps, SOPs, test scenarios, handoff reports | Code merges, secrets, unreviewed live data |
| GrokBuild | Optional engineering contributor for isolated tickets | Scoped one-file edits from a written ticket | Architecture, shared interfaces, merges |

Engy currently runs weekday Outbox reply alerts and morning health checks. Agents document and support that operating rhythm. They do not take over those checks or change their schedule unless Cam says so.

## Current priorities & gate

- Current phase: Phase A — protocol adoption and live-system baseline. Outbox is already in production.
- Priorities now:
  1. Land the agent protocol (`AGENTS.md`, this playbook, `CLAUDE.md`, `handoffs/`) without changing application behavior.
  2. Baseline send-gate, reply-stop, suppression, cron auth, and MCP confirm-phrase reliability against the current tree.
  3. Record known gaps for Cam: README drift, Azure ACS env names missing from `.env.example`, Azure ACS domains with no IMAP mapping, FusionAuth senders still unconfigured, and the remaining Vercel dashboard items in `RECOVERY.md`.
- Gate before next phase: Cam accepts the protocol and names the first engineering ticket.
- Blocked / waiting on Cam: production deploys, env or cron changes, campaign automation flags, FusionAuth credentials, live-data use in agent work, and review of open pull requests.

## Folder & document conventions

- `docs/` — specs, architecture, decisions, workflows, test plan (not in the repo yet)
- `research/` — dated, source-linked research and open questions (not in the repo yet)
- `workflows/` — automation contracts, triggers, failure behavior (cron contracts currently live in `vercel.json` and `pages/api/cron/`)
- `integrations/` — adapters and provider contracts (SMTP, IMAP, GetLeads, Apify, and tracking currently live in `lib/services/` and `lib/li/`)
- `tests/` — automated tests and synthetic fixtures (`tests/*.test.mjs`)
- `assets/` — brand and design assets (`public/` holds the current static files)
- `handoffs/` — one Markdown report per task: `YYYY-MM-DD-<agent>-<task-id>.md`
- `Automate305-Outbox-Agent-Playbook.md` — team playbook at repo root
- Keep: `app/` (dashboard), `pages/api/` (HTTP contracts), `lib/` (services), `mcp/` (stdio and HTTP MCP), `scripts/` (enroll, convert, trigger), `supabase/` (schema and additive migrations), `components/dashboard/`

## Engineering & collaboration rules

1. One issue/task ID per deliverable, with owner, scope, dependencies and acceptance criteria.
2. Separate branches/worktrees per agent: `claude/...`, `codex/...`, `grokbuild/...`. Never edit the same files concurrently without a coordinated handoff.
3. Focused PRs: one task per PR, with tests, risks and a handoff.
4. Independent review before merge. The author of substantive code cannot be its sole reviewer; no self-approval.
5. Claude Code owns core app/schema; Codex owns agreed adapter/test files. Shared interface changes need an explicit decision and migration plan.
6. Cam approves architectural, cost, data-access and production decisions.
7. Share task ID, branch/commit, precise files, tests and decision references instead of copying large codebases between chats.
8. Do not regress: campaign-matched senders; first-touch holds; `lib/services/sender-gate.js` as the single send guard; reply/bounce/unsubscribe stops; warmup to seed recipients only; MCP send-like tools requiring the exact confirm phrase; Pages Router API contracts; service-role Supabase access on the server only; additive migrations in `supabase/migrations/`; no lead lists or secrets in git.

## Architecture constraints

- Stack: Next.js 16.2.6, React 19, Node `>=22.13.0`, Supabase JS `2.102.0`, Nodemailer, `imapflow`, Vercel Cron, Outbox MCP.
- Hosting: Vercel. Production origins include https://outbox.automate305.com and https://a305-sep.vercel.app. Cron self-calls use `OUTBOX_PUBLIC_URL` or `WEBHOOK_URL`, then `VERCEL_PROJECT_PRODUCTION_URL`. Do not trust the request Host header for those calls.
- Data: Supabase Postgres. Server uses `SUPABASE_SERVICE_KEY`. Dashboard reads stay server-side. RLS is enabled; anon clients are not the access path. Lead CSVs and `*.contacts.json` stay out of git.
- Integrations: Hostinger SMTP/IMAP for `aestheticdevicepro.com`; Google Workspace SMTP/IMAP for `automate305.com`; Azure ACS SMTP for `mail.automate305.com` and `mail.aestheticdevicepro.com`; optional `a305-tracker`; GetLeads; Apify; optional LinkedIn LLM drafts. Prefer deterministic cron triggers, the existing sender gate, and the current HTTP adapters. Retries must not duplicate a send.
- Keep campaign installations logically separate by `senders.campaign` and `sequences.campaign`. Pin dependency versions already declared in `package.json`. Do not apply `supabase/schema.sql` over production; follow `RECOVERY.md` and additive migrations.

## Security, privacy & operations

- Synthetic data first. No live or client data until Cam approves a live-data policy.
- No secrets, API keys, tokens or credentials in commits, logs, prompts, docs or handoffs. Use `.env.example` for names only.
- Least-privilege access; production, payment and customer-communication changes need Cam's approval.
- Idempotency and retries: SMTP sends, warmup sends, enrollments, and suppression writes must not duplicate on retry. `send_log`, reply matching, and daily send-counter reset exist to support that.
- No irreversible action without approval. No deploy or public exposure without authorization.
- Mutation routes, `/api/readiness`, `/api/replies`, and `/api/dashboard` require the configured secret. `/api/health` is public and returns booleans only. Cron routes require `CRON_SECRET`. Remote MCP requires `MCP_BEARER_TOKEN`.
- `CAMPAIGN_AUTOMATION_ENABLED` defaults off for non-aesthetic campaigns. Aesthetic weekday sending is allowed on and after 2026-11-23 even when that flag is off. `WARMUP_AUTOMATION_ENABLED` defaults off. A confirmed SURBL listing blocks a campaign unless the domain is in `SURBL_IGNORE_DOMAINS`.
- Dashboard approval and MCP `outbox_review_hold` are the hold gates. `outbox_send_approved` runs only with confirm `send-approved-queue`. LinkedIn mark-sent and Outbox handoff require their confirm phrases. LinkedIn messages are never sent by the app.
- `/api/replies` and `outbox_read_replies` are read-only. Stopping a contact who replied stays on the reply-sync path used by the weekday send and `/api/cron/daily-replies`.
- Engy currently runs weekday Outbox reply alerts and morning health checks. Do not disable those operational checks as part of an engineering change unless Cam approves.

## Definition of Done

- Acceptance criteria pass in the agreed environment, with actual test output.
- No sensitive data, API keys or credentials in commits/logs.
- Role and data boundaries tested.
- Failure and retry behavior tested, with no duplicate external effects.
- Docs and schema/API contracts updated.
- Independent review completed and unresolved issues recorded.
- Handoff report saved in `handoffs/`.
- Cam approves release if production, payment, or customer communications are affected.

## Handoff template

```markdown
# Handoff — TASK_ID — AGENT — YYYY-MM-DD
- Task ID and owner:
- Objective, scope and acceptance criteria:
- Branch/commit or document path:
- Files changed:
- Decisions:
- Tests / verification performed (actual results):
- Risks, blockers, unknowns or required approvals:
- Next owner and exact next action:
```
