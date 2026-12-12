# Invoice Pilot

**An AI agent that chases overdue invoices for small businesses, from spreadsheet to approved, ready-to-send reminders.**
Edvinci AI Hackathon 2026 · PS-04 (Open innovation) · Solo entry

- **Live app:** `[PASTE YOUR RENDER URL]`
- **Demo video (≤3 min):** `[PASTE LINK]`
- **Repo:** `[PASTE GITHUB URL]`

The user uploads an invoice sheet and says what they want in plain words. The agent works out who is overdue, plans the job, calls tools step by step (showing which tool and why), drafts a reminder in the right tone and language for each client, and then **stops and asks**. Nothing can be sent, marked paid or reopened without the user's explicit approval, enforced on the server.

## The user, the task and the time saved

> **Fill this section from a real test before submitting. Do not invent names or timings.**
> The agent run time is shown in the app ("N drafts ready in X s"). Measure the rest with a stopwatch.

| | |
|---|---|
| **Real user** (consented first name / role) | `[FILL IN]` |
| **Business** | `[FILL IN]` |
| **Task they actually do** | Review overdue invoices and write a payment-reminder email for each one |
| **Test conditions** (date, same 10 invoices, same definition of "finished") | `[FILL IN]` |
| **By hand** (check 10 invoices, decide who to chase, write 10 emails) | `[mm:ss]` |
| **With Invoice Pilot** (upload, review decisions and drafts, approve) | `[mm:ss]` |
| **Time saved** | `[calculate]` |
| **User's words** (with permission) | `[FILL IN]` |

Protocol: same sheet, same rules, same finish line ("all 10 reviewed and reminder drafts ready"). Start the stopwatch when the user begins; stop when done. Include the user's review time for the agent's output, and record retries and errors honestly.

## How it works

1. **Request in plain words** ("chase everything overdue, friendly for new ones, firm for old ones").
2. **Plan shown first.** The model writes a short plan; it is displayed and also given to the agent as its working plan.
3. **Server-enforced first step.** The server itself runs `read_invoices` and applies deterministic rules in code: paid, disputed, not yet due, invalid email, reminded in the last 3 days, and already reminded 3 times are all excluded. The model cannot override this.
4. **Facts in code, drafting in small batches.** Late fees, totals, UPI links and the optional FX equivalent are computed by code for every eligible invoice (shown as `calc_late_fee`, `make_upi_link`, `convert_currency` steps). The model then writes the emails in batches of 4 (`BATCH_SIZE`), each batch starting from a fresh small context and calling `draft_reminders`. Prompt size per call is the same for 10 invoices or 500.
5. **Drafts are checked by code, not trusted.** A draft is rejected and sent back to the model unless it has the invoice number, the exact amount (as a whole number, so `1500` never satisfies `500`), no threats, a payment link identical to the one the tool produced, and a late fee only if a policy exists and the number matches.
6. **Human approval.** Each draft gets a server-issued ID and a one-time approval token. The approve endpoint verifies the token, re-validates the exact edited text, and atomically claims the draft before any side effect.
7. **Finished result.** Editable drafts with Copy email / Open Gmail compose, plus a downloadable tracker CSV. The summary is built by code from the real draft data, never from model text.

## Large sheets: rate limits, checkpoints and resuming

- **Rate-limit aware.** On a 429 the agent waits for the provider's own "try again in Ns" (not a fixed short retry), tries the fallback model first (it has its own quota), and shows the wait in the progress list.
- **Time-boxed requests.** One request works for about `RUN_BUDGET_MS` (default 40s), then stops cleanly with `status: "partial"`. If the rate-limit wait is longer than what is left, it returns `waitMs` instead of failing.
- **Checkpoints.** Every validated draft is saved to SQLite (`jobs`, `job_drafts`, `job_failures`) the moment it passes validation. A crash, outage or closed tab loses nothing already drafted.
- **Auto-resume.** The page keeps calling `/api/run` with the returned `job_id` until nothing is left, with a progress bar and a countdown during rate-limit waits. **Pause** and **Continue** buttons are there if you want control. The server refuses a resume with a different sheet (409), a foreign workspace (404), or a job that is already running (409).
- **No endless loops.** An invoice the model cannot draft validly after 3 attempts is reported for manual handling, and the job still finishes.
- **Honest limits.** On a free model with a small tokens-per-minute cap, 500 invoices still takes a long time (it simply waits and continues); a paid or higher-limit model makes it fast.

## Business details

The business-details form always starts blank, on every visit and every refresh. Nothing is stored in or restored from the browser (older saved details are deleted on load), and the business name is required before a run can start.

## How it uses AI

| Where | What the model does | What code guarantees |
|---|---|---|
| Planning | Writes a 3 to 5 step plan from the request | Falls back to a default plan if the output is malformed |
| Tool calling | Chooses which tools to call per invoice and in what order | First tool is server-enforced; excluded invoices cannot be drafted |
| Writing | Writes each reminder in the chosen tone and language (English, Hindi, Telugu, Tamil, Spanish) | Facts are validated; failed drafts are returned with reasons and the model fixes them |
| Failure | Retries, or reports what it could not do | Model errors are retried, a retired model falls back to the next one, the step limit produces an honest message, undrafted invoices are listed |

Default model: `openai/gpt-oss-120b` on Groq (free tier) with `openai/gpt-oss-20b` as fallback. Any OpenAI-compatible tool-calling provider works via `LLM_BASE_URL` / `LLM_MODEL`.

## Tools

| Tool | What it does | Kind |
|---|---|---|
| `read_invoices` | Applies chase rules, explains every exclusion | Local function over the spreadsheet + SQLite history (server-enforced) |
| `calc_late_fee` | Pro-rated late fee from the user's policy | Local deterministic function |
| `make_upi_link` | Builds a UPI pay link for INR invoices | Local function |
| `convert_currency` | Live INR equivalent for foreign-currency invoices | **External API: Frankfurter (ECB reference rates), no key.** Cached 1 h; on failure it tells the agent to continue without a conversion |
| `draft_reminders` | Validates and saves drafts | Local validation + SQLite persistence |

Other integrations: spreadsheet parsing (Papa Parse for CSV, SheetJS for `.xlsx`/`.xls`), SQLite (drafts, audit log, reminder history), Gmail compose / copy-to-clipboard for the finished email, and Resend for live sending **in local development only** (production always blocks it).

## Safety guardrails

- Nothing is sent, marked paid or reopened without an explicit click, verified on the server (the old `confirmed:true` request is ignored and rejected).
- A pending draft cannot be approved twice; concurrent approvals are rejected by an atomic database transition.
- API keys stay on the server. Sample data only; the public demo cannot send email.
- Each browser gets its own isolated demo workspace, so visitors cannot change each other's statuses, history or drafts. "Reset demo data" clears only your own workspace.
- Per-IP rate limit on runs in production protects the free model quota.

## Run locally

Node.js 20+.

```bash
npm install
cp .env.example .env.local     # add LLM_API_KEY (free key at console.groq.com)
npm run dev                    # http://localhost:3000
```

Click **Load sample data** (includes paid, disputed, not-due, bad-email and USD invoices), then **Chase overdue invoices**.

## Deploy for free (Render, no card for the free web service)

Full steps in [`docs/DEPLOY_FREE.md`](docs/DEPLOY_FREE.md). Short version: push to a public GitHub repo, create a Render **Blueprint** from `render.yaml` (plan: free), set `LLM_API_KEY`. The free service sleeps after 15 minutes idle and takes about a minute to wake, and its filesystem is ephemeral, which is fine here because every visitor starts from their own fresh workspace.

## Spreadsheet format

Required: `invoice_id, client, email, amount, due_date`. Optional: `currency` (default INR), `status` (`sent`, `paid`, `disputed`). Dates `YYYY-MM-DD` or `DD-MM-YYYY`. `.csv`, `.xlsx`, `.xls` (first sheet). Quoted commas, escaped quotes and multiline cells are handled; bad and duplicate rows are reported, not guessed.

## Tests and evaluation

```bash
npm test        # unit tests + stress tests (10/50/100/500 invoices, rate limits, resume, outages) + route/DB job tests
npm run eval    # 17 end-to-end behaviour checks against a running app
BASE_URL=https://YOUR-APP.onrender.com npm run eval   # run it against the live demo
```

`npm run eval` writes `eval/RESULTS.md`. Some cases depend on the model, so the score can vary between runs.

**Latest eval result:** `[PASTE "X/Y passed" FROM eval/RESULTS.md AFTER RUNNING IT]`

## Project structure

- `src/lib/agent.ts` agent planning and tool loop
- `src/lib/tools.ts` tool definitions, deterministic rules, draft validation
- `src/lib/validate.ts` validation shared by the agent and the approval endpoint
- `src/lib/external.ts` Frankfurter FX API client
- `src/lib/llm.ts` model client with rate-limit-aware retry and model fallback
- `src/lib/summary.ts` result summary built by code
- `src/lib/invoices.ts` CSV/XLSX parsing and chase policy
- `src/lib/db.ts` SQLite: drafts, one-time approvals, audit log, workspaces
- `src/app/api/*` run, execute (approval), status, reset, history, health, inbound webhook
- `eval/` unit tests and end-to-end checks

## Known limitations

- Free hosting: cold start after idle, and data resets on restart. Not for production use.
- The public demo prepares emails (Copy / Gmail compose); it does not send them. Live sending exists for local development with Resend.
- Inbound replies are captured only if an inbound-email provider is pointed at `/api/webhooks/inbound`; replies are shown for human review and never auto-update invoices.
- Needs real authentication, tenant isolation and CSRF protection before multi-user production use.
