# Automate305 | Outbox
## Multi-Agent Engineering & Operations Playbook

**Version:** 0.1 proposed • **Date:** 2026-12-22  
**Product owner:** Camilo Gonzalez, Automate305  
**Repository:** https://github.com/automate305/a305-sep (default branch: `main`)  
**Stack:** Next.js 16.2.6 (App Router dashboard + Pages Router API), React 19, Node `>=22.13.0`, Supabase (Postgres, service-role access), Nodemailer SMTP, IMAP via `imapflow`, Vercel Cron, Outbox MCP (`mcp/server.mjs` stdio and `/api/mcp` Streamable HTTP)  
**Initial market:** Automate305 outbound for Aesthetic Device Pro (`aestheticdevicepro.com`) and Automate305 HVAC / South Florida home services (`automate305.com`)  
**Expansion market:** FusionAuth (`fusionauth` campaign) and additional campaign keys that reuse the same send, hold, reply-stop, and suppression engine  
**Status:** Production Outbox is live at https://outbox.automate305.com and https://a305-sep.vercel.app. This playbook adds the multi-agent engineering protocol only. It does not authorize a production deploy, a live-data export, a campaign launch, or a change to Vercel Cron, SMTP, or mailbox credentials.

## 1. Mission

Outbox (`a305-sep`) is Automate305's sales engagement platform. It runs multiple campaigns from one engine: sequence copy, contact enrollment, first-touch holds, campaign-matched SMTP sending, weekday send windows, mailbox warmup, reply and bounce handling, suppression, an operator dashboard, and an MCP surface for agents. The current release already sends approved queue items, stops sequences when a prospect replies, and keeps first touches held until a person approves them. Expansion to a new campaign, sender domain, or automation flag happens only after Cam confirms mailbox warmup, DNS authentication, and send-gate reliability.

Outbox does not send LinkedIn messages, does not decide campaign strategy, and does not treat a model draft as approved copy. A person copies an approved LinkedIn note, sends it from LinkedIn, and marks it sent. First-touch email stays held until a person approves it. Cam owns offers, client lists, vendor access, production flags, and release approval.

## 2. Team and decision rights

| Role | Agent | Owns | Does not own |
|---|---|---|---|
| Product owner | Camilo | Scope, offers, client discovery, vendor decisions, access grants, release approval | Routine implementation |
| Lead software engineer | Claude Code | Core architecture, evaluation/customization, schema, internal UI, main integration, codebase stewardship | Independent approval of its own readiness |
| Integration & reliability engineer | Codex | API/workflow integrations, secure uploads, automated testing, CI, independent review, deployment readiness | Unilateral merges or production releases |
| Research & operations analyst | GrokBot | Process maps, source-backed research, market research, SOPs, test scenarios, weekly intel, handoff reports | Campaign or copy determinations, secrets or unreviewed live data; code merges |
| Optional engineering contributor | GrokBuild (formerly Cursor, local `qwen2.5-coder:7b`) | Isolated, scoped tickets of one file or small edit, inside a 4k context window | Architecture decisions, shared-interface changes, merges |

These are proposed responsibilities, not claims of exclusive model capability. GrokBot's actual tool access must be confirmed. It may produce research deliverables independently or through Cam's supervision rather than directly modifying repositories. Claude Code remains the main builder by design, with Codex serving as a second engineering opinion. GrokBuild only picks up tickets that Claude Code or Cam has scoped and written out for it.

Engy currently runs weekday Outbox reply alerts and morning health checks. Those operational checks sit beside the Vercel crons (`/api/cron/daily-replies` at 12:30 UTC and the public `/api/health` plus protected `/api/readiness` endpoints). Engineering agents do not replace Engy's weekday reply alerts or morning health checks, and they do not change those schedules, without Cam's approval. GrokBot may draft SOPs for those checks; it does not operate production mailboxes.

## 3. Working architecture

- Operator dashboard: Next.js App Router at `/`, `/approvals`, `/contacts`, `/sequences`, `/pipeline`, `/replies`, `/thread`, `/sent`, `/activity`, `/infrastructure`, and `/linkedin`. `DASHBOARD_ACCESS_KEY` gates contact data and approval controls with an HttpOnly cookie. `public/dashboard.html` remains a lightweight operator view.
- HTTP API: Pages Router handlers under `pages/api/` keep the existing public contracts (`/api/send`, `/api/enroll`, `/api/review`, `/api/replies`, `/api/readiness`, `/api/health`, `/api/overview`, `/api/dashboard`, `/api/update-status`, `/api/unsubscribe`, `/api/li/*`, `/api/mcp`, and the cron routes).
- Workflow orchestration: Vercel Cron in `vercel.json`. Daily replies at 12:30 UTC. Weekday sends at 14:00, 16:00, and 21:00 UTC (9 AM, 11 AM, and 4 PM Eastern Standard Time; one hour later during daylight time). Daily warmup at 13:00 UTC, gated by `WARMUP_AUTOMATION_ENABLED`. Daily LinkedIn scan at 11:00 UTC, paused by `LI_SCAN_ENABLED=false`. Cron routes require `Authorization: Bearer CRON_SECRET`.
- Database: Supabase project used by this app. Core tables include `senders`, `sequences`, `templates`, `contacts`, `enrollments`, `send_log`, `suppressions`, `outbox_run_log`, `inbound_events`, and `notification_reads`. LinkedIn intent lives in the `li` schema (`icps`, `signal_sources`, `signals`, `profile_snapshots`, `prospects`, `messages`, `events`). Access is service-role from the server. The service-role key never ships to the browser.
- Email send: Nodemailer. `aestheticdevicepro.com` uses Hostinger SMTP. `automate305.com` uses Google Workspace SMTP. `mail.automate305.com` and `mail.aestheticdevicepro.com` use Azure Communication Services SMTP (`smtp.azurecomm.net`) with `AZURE_ACS_RESOURCE`, `AZURE_ACS_APP_ID`, `AZURE_ACS_TENANT_ID`, and `AZURE_ACS_CLIENT_SECRET`. FusionAuth mailboxes are seeded inactive and unwarmed until Cam configures credentials. Sender selection is campaign-matched. `lib/services/sender-gate.js` is the single send guard: active, warmed, under the effective daily cap, credentialed, and able to authenticate.
- Email receive: IMAP on Hostinger (`imap.hostinger.com`) and Gmail (`imap.gmail.com`). Reply reads use `BODY.PEEK` and do not mark mail read. Azure ACS domains currently have no IMAP host mapping in `lib/services/reply-match.js`.
- Warmup: `/api/cron/daily-warmup` and `lib/services/warmup.ts` mail only `WARMUP_SEED_RECIPIENTS`. Warmup never sets `warmed` and never mails a prospect.
- Tracking: optional open/click tracking through `a305-tracker` when `TRACKER_API_KEY` is set and the sender domain is listed in `TRACKER_DOMAINS`. A tracker failure sends the message untracked.
- Enrichment and signals: GetLeads for contact enrichment plus LinkedIn funding and hiring. Apify for LinkedIn post, profile, and jobs actors. Missing `GETLEADS_API_KEY` or `APIFY_TOKEN` skips that provider. LinkedIn drafts may use `LI_LLM_API_KEY`; without it, scoring stays on the ICP rubric and drafts use the safe template.
- MCP: `mcp/server.mjs` calls this app's HTTP API and does not hold SMTP passwords. Remote MCP is `https://outbox.automate305.com/api/mcp` with bearer `MCP_BEARER_TOKEN`. Send-like tools require an exact confirm phrase (`send-approved-queue`, `mark-linkedin-sent`, `handoff-to-outbox`).
- AI: LinkedIn scoring notes and outreach drafts may call an OpenAI-compatible model. Sequence sends use stored templates and merge fields. Keep prospect lists, reply bodies, and credentials out of unapproved model endpoints. A person reviews holds, LinkedIn drafts, and any customer-facing copy change.
- Deployment: Vercel projects serving this repo, including `outbox.automate305.com` and `a305-sep.vercel.app`. Production secrets stay in Vercel and local `.env.local`. `.env.example` holds names and placeholders only. Preview deployments must not carry production SMTP or webhook secrets.
- Future/expansion constraints: a new campaign key must keep sender-campaign matching, first-touch holds, reply-stop, suppression, and the sender gate. Do not apply `supabase/schema.sql` over production; `RECOVERY.md` records that the live posture is RLS enabled with no anon policies, and `supabase/schema.production.sql` is the verified historical snapshot. New schema work goes through additive files in `supabase/migrations/`.

Reference links: `README.md` (startup and daily workflow), `RECOVERY.md` (production source recovery), `.env.example` (variable names), `vercel.json` (cron schedule), `mcp/cursor-mcp.example.json` (stdio MCP), https://github.com/automate305/cold-iq-gtm (HVAC prospect lists, not stored in this repo).

Known uncertainty: `README.md` still describes two campaigns and does not document Azure ACS or FusionAuth. `.env.example` does not list the Azure ACS variables that `lib/services/smtp.js` reads. Azure ACS sending domains have no IMAP mapping, so reply sync for those mailboxes is unverified. `RECOVERY.md` still lists two Vercel dashboard items from 11 Sep 2026: reconnect the project to git, and keep production secrets off Preview. `/api/health` reports a small set of config booleans and is not a full mailbox readiness check. Engy's weekday reply alerts and morning health checks are current operations named by Cam; they are not implemented as files in this repository. Verify each of these in a sandbox or with a read-only production probe before treating them as closed.

## 4. Backlog and handoffs

Work in stages. Outbox is already in production, so these rows cover protocol adoption, reliability, and the next campaign expansion. Use synthetic data until Cam approves a live-data policy for agent work.

| ID | Stage | Owner | Deliverable / acceptance | Dependency |
|---|---|---|---|---|
| P01 | Discovery | Cam + GrokBot | Confirm roles, Engy's weekday reply alerts and morning health checks, and the first reliability scope. Written confirmation in a handoff. | Cam availability |
| P02 | Discovery | GrokBot | Source-dated map of the live Outbox journey: enroll, hold, approve, weekday send, reply-stop, bounce, unsubscribe, warmup, LinkedIn review. No asserted facts without a repo, README, or Cam source. | P01 |
| P03 | Discovery | Claude Code | Architecture note covering App Router vs Pages API, sender gate, campaign matching, cron origins, MCP confirm phrases, and schema boundaries. Limitations and fallback included. | P01 |
| P04 | Discovery | Codex | Independent review of send, reply, suppression, secret handling, cron auth, and backup/recovery. Test strategy for `npm test`, `npm run lint`, and `npm run typecheck`. | P03 |
| P05 | Foundation | Claude Code | Agent protocol files in place: this playbook, `AGENTS.md`, `CLAUDE.md`, and `handoffs/`. No application-code change. | P03/P04 approval |
| P06 | Foundation | Codex | Confirm existing `tests/*.test.mjs` still cover send pipeline, reply-stop, suppression, sender gate, MCP confirm phrases, and dashboard security. Record gaps. | P05 |
| P07 | Foundation | GrokBot | Status definitions and exception scenarios: held, active, paused, replied, bounced, unsubscribed, OOO pause, SURBL block, unwarmed sender, missing credential. | P01/P02 |
| P08 | MVP | Claude Code | Reliability fixes only after Cam scopes them: documentation drift, Azure ACS IMAP gap, FusionAuth sender readiness, or a named send/reply defect. | P05/P07 |
| P09 | MVP | Codex | Integration tests for the scoped fix: duplicate-send prevention, retry behavior, cron auth, and campaign isolation. | P08 API contract |
| P10 | MVP | Claude Code | Dashboard or MCP changes only when the scoped ticket requires them. Holds and review gates stay in place. | P08 |
| P11 | MVP | Codex | Provider adapters stay behind existing SMTP/IMAP/GetLeads/Apify interfaces. Sandbox or read-only credentials only. | P08/P09 |
| P12 | MVP | GrokBot | SOP pack for Engy's weekday reply alerts, morning health checks, hold approval, and bounce/unsubscribe handling. | P02/P07 |
| P13 | Validation | Codex | Independent end-to-end review: permissions, failure/retry, duplicate prevention, campaign isolation, and no secret leakage. | P08–P12 |
| P14 | Validation | Claude Code | Resolve findings. Release candidate notes list tests, risks, and rollback. | P13 |
| P15 | Validation | GrokBot | Business scenario review against the SOP pack. Gaps listed for Cam. | P14 |
| P16 | Pilot / Release | Cam + Claude Code | Cam-approved production release, access, and rollback. No deploy from an agent without that approval. | P13–P15 approval |
| P17 | Growth | GrokBot | Expansion notes for FusionAuth and any new campaign key: ICP, mailbox plan, and warmup requirements. | Pilot outcomes |
| P18 | Growth | Claude Code + Codex | Extract reusable Outbox modules only after Cam approves and pilot evidence exists. | Pilot evidence and Cam approval |

GrokBuild tickets, when used, follow: isolated one-file edit, written by Claude Code or Cam, with a named check.

## 5. Phase milestones (indicative)

### Phase A — Protocol adoption and live-system baseline
- Cam: confirm roles, Engy's weekday reply alerts and morning health checks, and which open reliability items come first.
- GrokBot: current-state map of enroll, hold, send, reply, bounce, warmup, and LinkedIn review, with sources and dates.
- Claude Code: read the live tree locally with synthetic fixtures; document hosting, cron, SMTP, IMAP, and MCP contracts.
- Codex: compare README, `.env.example`, and code; verify the minimum send-gate, reply-stop, and recovery path.

Gate: Cam accepts this playbook and names the first engineering ticket. No production resource is created by adopting the protocol.

### Phase B — Reliability of the live send and reply engine
First workflows:
1. First-touch hold, dashboard or MCP approval, then weekday send of the approved queue only.
2. Reply, bounce, and unsubscribe stop the sequence and suppress the address.
3. Morning health: `/api/health` booleans, protected `/api/readiness` SMTP authentication with no send, and Engy's weekday reply alerts.

Claude Code builds schema, pipeline, and UI changes only for a scoped ticket. Codex implements approved integration contracts and tests. GrokBot delivers SOPs, edge cases, and business acceptance criteria.

Core entities: senders, sequences, templates, contacts, enrollments, send_log, suppressions, inbound_events, outbox_run_log, notification_reads, and the `li` schema tables.

States: held → active → completed, with paused, replied, bounced, and unsubscribed as stop states. Out-of-office pauses until the resume date. Exception handling: missing credential, unwarmed sender, SURBL listing, IMAP read failure, and template copy-safeguard holds. Automation must never send a held first touch, never send from the wrong campaign mailbox, never send LinkedIn messages, and never mark a mailbox warmed.

### Phase C — Reliability review and controlled change
Test duplicates, partial SMTP failures, IMAP outages, expired dashboard sessions, notification accuracy, dashboard lock, cron bearer auth, MCP confirm phrases, warmup seed-only sending, backup/restore of Supabase, and export of operator data without secrets.
- No send without the campaign automation rule, sender gate, and approved queue.
- No irreversible action without approval.
- No real prospect data in agent prompts, fixtures committed to git, or handoffs until Cam reviews access, retention, disclosures, vendor agreements, and the backup/incident plan.
- Keep Engy's weekday reply alerts and morning health checks as the operational fallback while engineering changes land.
- Cam approves production release, monitors the change, and reviews outcomes.

### Phase D — Measure and productize
Track send-gate refusals, reply-stop latency, bounce rate, hold-queue age, warmup progress, and cron run-log errors. Record baseline and after-change outcomes. No guaranteed savings.

Reusable pieces are the campaign-matched send engine, sender gate, hold queue, reply-stop, suppression, and MCP confirm phrases. Client lists, mailbox credentials, and campaign copy stay client-specific.

## 6. Shared project protocol

Use one canonical Git repository controlled by Automate305: https://github.com/automate305/a305-sep. The GitHub repository is currently public; treat prospect data, reply bodies, and credentials as private even so. Do not commit lead lists (`contacts.json`, `*.contacts.json` are gitignored).

Shared files:
- `README.md` — project overview and local startup
- `AGENTS.md` — shared guardrails, ownership, Definition of Done
- `CLAUDE.md` — Claude Code-specific guidance referencing AGENTS.md
- `Automate305-Outbox-Agent-Playbook.md` — this playbook
- `RECOVERY.md` — production source recovery and remaining Vercel dashboard items
- `docs/PRODUCT-SPEC.md` — approved product requirements (not in the repo yet)
- `docs/ARCHITECTURE.md` — approved architecture, data boundaries, interfaces (not in the repo yet)
- `docs/DECISIONS.md` — decisions and rationale (not in the repo yet)
- `docs/WORKFLOWS.md` — automation contracts and failure behavior (not in the repo yet)
- `docs/RESEARCH.md` — dated, linked research and open questions (not in the repo yet)
- `docs/TEST-PLAN.md` — test gates and synthetic fixtures (not in the repo yet)
- `handoffs/` — one Markdown report per task, named `YYYY-MM-DD-<agent>-<task-id>.md`; the newest one is the latest work, branch, blockers and next owner

GrokBot may deliver research to a human-reviewed file if it cannot safely access the repo directly. Do not expose production records or credentials in prompts, repo docs or handoffs.

### Collaboration and Git
1. Cam or approved lead creates one issue per deliverable with owner, scope, dependencies and acceptance tests. One task ID per deliverable.
2. Owner reads the latest shared specification, decision log and newest `handoffs/` report before working.
3. Agents use separate branches/worktrees (`claude/...`, `codex/...`, `grokbuild/...`); never edit the same files concurrently without a coordinated handoff.
4. Claude Code owns the core app/schema; Codex owns agreed adapter/test files. Any shared interface change needs an explicit decision and migration plan.
5. Every implementation creates a focused PR with tests, risks, screenshots/logs where relevant, and a handoff.
6. Independent review occurs before merging. Agent that authored substantive code cannot be sole reviewer; no self-approval.
7. Cam approves architectural, cost, data-access and production decisions. Merge/deploy only with authorized permissions and verified acceptance.
8. Avoid copying enormous codebases across chats. Share issue ID, commit/branch, precise files, tests and decision references.

### Handoff template
- Task ID and owner:
- Objective, scope and acceptance criteria:
- Branch/commit or document path:
- Files changed:
- Changes and decisions:
- Tests / verification performed / actual results:
- Remaining risks, blockers, unknowns or required approvals:
- Next owner and exact next action:

### Definition of Done
- Acceptance criteria pass in the agreed environment, with actual test output.
- No sensitive data, API keys or credentials in commits/logs.
- Role and data boundaries tested.
- Failure and retry behavior tested, with no duplicate external effects.
- Docs and schema/API contracts updated.
- Independent review completed and unresolved issues recorded.
- Handoff report saved in `handoffs/`.
- Owner approves release if production, payment, or customer communications are affected.

## 7. Agent launch prompts

### Claude Code — first assignment
> You are the lead software engineer for Automate305 Outbox. Read `AGENTS.md`, this playbook (`Automate305-Outbox-Agent-Playbook.md`), the newest report in `handoffs/`, `README.md`, and `RECOVERY.md`. Evaluate the current Next.js, Supabase, SMTP/IMAP, Vercel Cron, and MCP tree locally using synthetic data. Do not deploy, expose services publicly, or modify unrelated repositories. Draft a local bootstrap plan, capability matrix, architecture decision record, data schema notes, integration boundaries, limitations, and go/no-go recommendation. Identify unresolved assumptions, including Azure ACS IMAP, FusionAuth sender readiness, README drift, and Engy's weekday reply alerts and morning health checks. Once Cam approves, continue the work in its own `claude/...` branch and write a handoff to `handoffs/`. Scope any isolated one-file tickets for GrokBuild as self-contained prompts. Codex independently reviews.

### Codex — first assignment
> You are the integration and reliability engineer for Automate305 Outbox. Read `AGENTS.md`, this playbook and the newest report in `handoffs/`, then independently review documented vs actual capabilities, security, data access, deployment and backup. Build a synthetic test plan and integration contract proposal for enroll, hold approval, weekday send, reply-stop, suppression, warmup, cron auth, and MCP confirm phrases, including unique IDs, duplicate prevention, retries, and notifications. Use an isolated `codex/...` branch/worktree and do not alter Claude Code's core files. Report evidence, unverified assumptions, severity-ranked risks and a go/no-go recommendation in `handoffs/`. No live client data or production connections.

### GrokBot — first assignment
> You are the research and operations analyst for Automate305 Outbox. Map the end-to-end journey from contact enrollment through hold, approval, weekday send, reply, bounce, unsubscribe, warmup, and LinkedIn review. Draft discovery questions, task inventory, required fields, exception cases, draft SOPs for Engy's weekday reply alerts and morning health checks, and a prioritized backlog. Use dated authoritative sources; distinguish verified facts, hypotheses and items for qualified review. Recommend a small reliability scope and measurable KPIs. Do not request private customer information, prospect lists, reply bodies, or mailbox credentials. Do not claim that a campaign is safe to scale. Return findings in Markdown with source links and dates, ready to save in `handoffs/`.

### GrokBuild — ticket prompt format
> You are an optional engineering contributor for Automate305 Outbox. Task ID: edit only `FILE`. Context: only the code needed. Change: exact change. Do not touch other files. Check: command or expected result. Report what changed and the check result.

## 8. Immediate next steps
1. Cam confirms roles, Engy's weekday reply alerts and morning health checks, and the first reliability or documentation ticket.
2. Send the first-assignment prompts and this playbook to the respective agents.
3. Claude Code and Codex conduct independent technical spikes against the current tree; GrokBot prepares the journey map, SOPs, and requirements.
4. Consolidate findings in one planning review; decide architecture before creating production resources or changing cron, SMTP, or automation flags.
5. Confirm https://github.com/automate305/a305-sep as the canonical repository. Create `claude/...`, `codex/...`, and `grokbuild/...` worktree branches only after Cam agrees ownership and the first ticket.

This playbook, `AGENTS.md`, `CLAUDE.md`, and `handoffs/README.md` are the files added by this protocol change. Application code, secrets, Vercel Cron, and existing GitHub workflows are unchanged. The `docs/` specification files listed in section 6 are not created yet. No production deploy is part of this change.
