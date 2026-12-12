#!/usr/bin/env bash
# Creates the six batch-processing commits on top of the existing history. Run from the repo root.
# Files are grouped as closely as the code allows (agent.ts, for example, already contains the resume hooks).
# Intermediate commits are not independently built; the final tree is the one that is tested (npm test).
set -e
c() { msg="$1"; shift; git add -- "$@"; git commit -q -m "$msg" && echo "committed: $msg"; }
c "fix: add reliable invoice batch processing" src/lib/agent.ts src/lib/summary.ts
c "fix: implement rate-limit-aware retries and model fallback" src/lib/llm.ts eval/mockLlm.ts eval/llm.test.ts
c "feat: add resumable invoice processing" src/app/api/run/route.ts
c "feat: persist drafts and processing checkpoints" src/lib/db.ts eval/jobs.test.ts
c "feat: improve batch progress and failure reporting" src/app/page.tsx eval/fresh-page.test.ts .env.example README.md
c "test: add 10, 50, 100 and 500 invoice stress tests" eval/stress.test.ts package.json
git log --oneline | head -8
