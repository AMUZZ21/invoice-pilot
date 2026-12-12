#!/usr/bin/env bash
# Creates a clean, logical commit history from the finished project.
# Commits get TODAY's real timestamps. Do not backdate them.
set -e
[ -d .git ] || git init -b main
c() { msg="$1"; shift; git add -- "$@"; git commit -q -m "$msg" && echo "committed: $msg"; }

c "chore: scaffold Next.js 14 + TypeScript app" package.json package-lock.json tsconfig.json next.config.mjs .gitignore src/app/layout.tsx src/app/globals.css
c "feat: spreadsheet parsing (CSV/XLSX) and chase-eligibility rules" src/lib/invoices.ts
c "feat: SQLite persistence, per-visitor workspaces, audit log, one-time approval tokens" src/lib/db.ts src/lib/ws.ts
c "feat: agent tools, draft validation and Frankfurter FX API client" src/lib/tools.ts src/lib/validate.ts src/lib/external.ts
c "feat: LLM client with retry/model fallback and planning + tool-calling agent loop" src/lib/llm.ts src/lib/agent.ts
c "feat: API routes for run (streamed), approval, status, history, reset, health, inbound webhook" src/app/api src/lib/ratelimit.ts
c "feat: UI with plan, live tool steps, editable drafts and approval flow" src/app/page.tsx
c "test: unit tests and 17-check end-to-end eval harness" eval
c "chore: Dockerfile, Render blueprint and env template" Dockerfile .dockerignore render.yaml .env.example
c "docs: README, free-deploy guide, demo script and submission notes" README.md docs commit_history.sh
git status --short
git log --oneline
