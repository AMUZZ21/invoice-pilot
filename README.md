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
4. **Tool loop with visible progress.** For each eligible invoice the model may call `calc_late_fee`, `make_upi_link` and `convert_currency`, then `draft_reminders`. Every step shows the tool name, the reason, and its status.
5. **Drafts are checked by code, not trusted.** A draft is rejected and sent back to the model unless it has the invoice number, the exact amount (as a whole number, so `1500` never satisfies `500`), no threats, a payment link identical to the one the tool produced, and a late fee only if a policy exists and the number matches.
6. **Human approval.** Each draft gets a server-issued ID and a one-time approval token. The approve endpoint verifies the token, re-validates the exact edited text, and atomically claims the draft before any side effect.
7. **Finished result.** Editable drafts with Copy email / Open Gmail compose, plus a downloadable tracker CSV.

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
npm test        # deterministic unit tests (parsing, validation, FX tool, workspace isolation)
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
- `src/lib/llm.ts` model client with retry and model fallback
- `src/lib/invoices.ts` CSV/XLSX parsing and chase policy
- `src/lib/db.ts` SQLite: drafts, one-time approvals, audit log, workspaces
- `src/app/api/*` run, execute (approval), status, reset, history, health, inbound webhook
- `eval/` unit tests and end-to-end checks

## Known limitations

- Free hosting: cold start after idle, and data resets on restart. Not for production use.
- The public demo prepares emails (Copy / Gmail compose); it does not send them. Live sending exists for local development with Resend.
- Inbound replies are captured only if an inbound-email provider is pointed at `/api/webhooks/inbound`; replies are shown for human review and never auto-update invoices.
- Needs real authentication, tenant isolation and CSRF protection before multi-user production use.
