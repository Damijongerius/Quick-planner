# Quick Planner ↔ Obsidian Sync CLI

A zero-dependency Node.js 20+ CLI for two-way Markdown + YAML frontmatter sync between a Quick Planner project and a local Obsidian vault folder.

## Prerequisites

- **Node.js 20+** (uses built-in `fetch`, `node:fs`, `node:path`, and `node:crypto`)
- A **Quick Planner Personal API Token** (create one on your Quick Planner Account page; starts with `qp_`)

## Quick Start

1. Set your API token in your shell (recommended over storing it on disk):

```bash
export QP_API_TOKEN="qp_your_personal_token"
```

2. Initialize sync in a folder inside your Obsidian vault:

```bash
node tools/obsidian-sync/sync.mjs init \
  --url "https://planner.example.com" \
  --project "<project-id>" \
  --dir "/path/to/MyVault/QuickPlanner"
```

> **Security note:** You may pass `--token <qp_token>` to `init` to save it in `.qp-sync.json`, but always add `.qp-sync.json` to `.gitignore` or prefer the `QP_API_TOKEN` environment variable.

3. Run a two-way sync:

```bash
node tools/obsidian-sync/sync.mjs sync --dir "/path/to/MyVault/QuickPlanner"
```

4. Keep syncing automatically every 15 seconds:

```bash
node tools/obsidian-sync/sync.mjs sync --dir "/path/to/MyVault/QuickPlanner" --watch
```

## Commands

| Command | Description |
| --- | --- |
| `init --url <url> --project <id> [--token <token>] --dir <folder>` | Writes `.qp-sync.json` inside `<folder>`. |
| `pull [--dir <folder>] [--dry-run]` | Downloads remote Quick Planner items as `.md` files with YAML frontmatter and updates `.qp-sync-state.json`. |
| `push [--dir <folder>] [--dry-run]` | Scans local `.md` notes, creates new Quick Planner items for notes without `qp_id` (writing `qp_id` back to frontmatter), and patches modified notes. |
| `sync [--dir <folder>] [--dry-run] [--watch]` | Runs safe two-way sync: pulls remote-only changes, pushes local-only changes, and flags conflicts without silent overwrite. |

## Flags

- `--dir <folder>` — Target Obsidian folder (defaults to `.`).
- `--dry-run` — Preview every `PULL`, `PUSH`, `CREATE`, and `CONFLICT` action without modifying local files or calling write endpoints.
- `--watch` — (`sync` only) Polls Quick Planner every 15 seconds using `?updatedSince=` and syncs local file changes continuously.

## Conflict Handling

Sync tracks the last synced SHA-256 hash and remote `updatedAt` timestamp per item in `.qp-sync-state.json`.

If the same item was modified **both** locally in Obsidian and remotely in Quick Planner since the last sync, `sync` skips that note and logs:

```text
CONFLICT: Items/Fix login.md (<id>) modified both locally and remotely; skipped.
```

To resolve a conflict:
- Run `pull` to accept the remote version, or
- Run `push` to overwrite the remote item with your local Markdown note.

## Note Format

Notes use standard YAML frontmatter compatible with Obsidian Properties:

```markdown
---
qp_id: "item-uuid"
qp_project: "My Project"
type: Task
status: IN_PROGRESS
sprint: "Sprint 4"
assignee: "alex@example.com"
start_date: 2026-05-01
end_date: 2026-05-10
archived: false
qp_url: "https://planner.example.com/project/<id>/backlog?nodeId=item-uuid"
tags: [quick-planner, task]
fields:
  Story points: 5
---

# Implement OAuth login

Markdown description goes here.
```
