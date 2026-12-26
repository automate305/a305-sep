# Handoffs

One Markdown report per task. The newest file is the latest work, branch, blockers, and next owner.

## Naming

```
YYYY-MM-DD-<agent>-<task-id>.md
```

- `YYYY-MM-DD` — the date the handoff is written, in UTC.
- `<agent>` — lowercase agent id: `claude`, `codex`, `grokbot`, `grokbuild`, or `cam`.
- `<task-id>` — the deliverable id from the playbook or issue, lowercase, with hyphens instead of spaces. Example: `p05`.

Examples:

- `2026-12-22-claude-p05.md`
- `2026-12-22-codex-p04.md`
- `2026-12-22-grokbot-p02.md`

Do not reuse a filename. If a task needs a follow-up the same day, add a short suffix: `2026-12-22-claude-p05-review.md`.

## Format

Use the template in `AGENTS.md`:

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

## Rules

- Write the report after the work, with actual test output or a clear statement that no tests applied.
- Name the branch, commit, and files. Do not paste large codebases.
- Record blockers, unverified assumptions, and any approval Cam still owes.
- Name the next owner and the exact next action.
- Keep secrets, mailbox passwords, webhook values, prospect lists, and reply bodies out of the file.
- GrokBot may draft a report for a human to save here if it cannot write to the repository directly.

## Read order

Before starting a task, read `AGENTS.md`, `Automate305-Outbox-Agent-Playbook.md`, and the newest file in this folder.
