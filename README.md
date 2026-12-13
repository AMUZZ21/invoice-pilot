# Invoice Pilot

**An AI agent that chases overdue invoices for a small business: from a spreadsheet and one plain-language request to reviewed, ready-to-send reminder emails. Nothing leaves without the user's explicit approval.**


| | |
|---|---|
| **Live app** | https://invoicepilot-n0lc.onrender.com (the free host sleeps when idle; allow about a minute for the first load) |
| **Demo** | https://amuzz21.github.io/invoicepilot-presentation/ |
| **Repository** | https://github.com/AMUZZ21/invoice-pilot |
| **Test dataset** | [`datasets/invoice_pilot_databrighten_100_ready.csv`](datasets/invoice_pilot_databrighten_100_ready.csv) (100 invoices) and a 10-invoice subset, both reproducible from the original with [`scripts/convert_databrighten.py`](scripts/convert_databrighten.py); see [Dataset](#dataset) |

---

## Contents

1. [What it does](#what-it-does)
2. [Objectives and how this project meets them](#objectives-and-how-this-project-meets-them)
3. [The user, the task and the time saved](#the-user-the-task-and-the-time-saved)
4. [Dataset](#dataset)
5. [How it works](#how-it-works)
6. [Tools and integrations](#tools-and-integrations)
7. [How it uses AI](#how-it-uses-ai)
8. [Failure handling](#failure-handling)
9. [Safety and approval gate](#safety-and-approval-gate)
10. [Large sheets, rate limits and resuming](#large-sheets-rate-limits-and-resuming)
11. [Spreadsheet format and limits](#spreadsheet-format-and-limits)
12. [Run it yourself](#run-it-yourself)
13. [Configuration](#configuration)
14. [Walkthrough](#walkthrough)
15. [Tests and evaluation](#tests-and-evaluation)
16. [API reference](#api-reference)
17. [Project structure](#project-structure)
18. [Limitations](#limitations)
19. [Credits and licensing](#credits-and-licensing)

---

## What it does

A small business owner checks a list of invoices every week, works out which ones are late, and writes a polite but appropriate reminder to each client. That is repetitive, but it needs judgment: tone, language, what must not be chased, and what must not be said.

With Invoice Pilot the user:

1. Enters their business details for the session (name, optional UPI ID, late-fee policy, sign-off).
2. Uploads or pastes an invoice sheet (`.csv`, `.xlsx`, `.xls`).
3. Types what they want in plain words, for example "Chase everything overdue. Friendly for new ones, firm for old ones."
4. Picks the language of the emails (English, Hindi, Telugu, Tamil or Spanish).
5. Watches the agent plan, call tools and draft, one visible step at a time.
6. Reviews, edits and approves each draft. Approval opens the finished email in Gmail compose (or `mailto:`); the public demo never sends it for them.
7. Downloads a tracker CSV that lists every invoice as drafted or skipped, with the reason.

## Objectives and how this project meets them

Each row below is an objective this entry is built to satisfy, with where to see it and an honest status.

### Core requirements

| # | Objective | How Invoice Pilot meets it | Status |
|---|---|---|---|
| 1 | A plain-language request starts the agent | A free-text request box starts every run. Requests shorter than 5 characters are refused. The request can narrow the job in code: by invoice or client ("only Foxglove"), by exclusion ("everything except Redwood Print Shop", "skip INV-24012"), by amount ("over $5,000"), by age ("more than 60 days overdue") or "the top 3 largest". A name it cannot match stops the job with a question instead of guessing. | Met |
| 2 | Visible plan and step-by-step progress, naming the tool and why | The model writes a 3 to 5 step plan that is shown first. Every tool step appears in a progress list with its status and a one-line "why" (for example `read_invoices: to see what is overdue and what must not be chased`). | Met |
| 3 | At least two real tools or APIs | One LLM tool-calling API (Groq, OpenAI-compatible), plus a live ECB exchange-rate API (Frankfurter), SQLite, spreadsheet parsers and Gmail compose. See the caveat below about the DataBrighten dataset. | Met, with a dataset caveat |
| 4 | Confirmation before any action that sends, pays, books, deletes or publishes | Every draft needs a separate approve click. The server issues a one-time approval token per draft, re-validates the exact edited text, and claims the draft atomically before any side effect. The public deployment cannot send email at all. | Met |
| 5 | Safe failure: report, retry, ask or stop cleanly | Bad rows are listed, not guessed. Model errors are retried, rate limits are waited out, a retired model falls back to the next one, an invoice that fails validation three times is reported for manual handling, and an interrupted job resumes from checkpoints. See [Failure handling](#failure-handling). | Met |
| 6 | A finished result the user can use immediately | Editable drafts with Copy email and Open Gmail compose, plus a downloadable tracker CSV and a summary built by code from the real draft data. | Met |
| 7 | README stating the user, the task and time by hand versus with the agent | See [the next section](#the-user-the-task-and-the-time-saved). It names the target user and the task and gives by-hand and with-agent times. Only the agent run time is measured; the rest are labelled estimates, and there is no outside-user test. | Partly met (estimates) |

**Caveat on objective 3 with the DataBrighten dataset.** That dataset is entirely USD. The UPI link tool only applies to INR invoices, and the exchange-rate API is only called when the user picks an "approximate equivalent" currency in the form. With the currency box left on "None", a run on this dataset uses the LLM API, `read_invoices`, `calc_late_fee` (when a late-fee percentage is set) and `draft_reminders`. To exercise the external exchange-rate API on this dataset, choose an equivalent currency such as INR before running.

### Bonus objectives

| Objective | Status | Detail |
|---|---|---|
| Memory across sessions | Partial | Reminder history (last reminder date and count per invoice) is stored in SQLite and used by the chase rules, and each browser keeps its own workspace id. But history is only recorded when an email is actually sent through live sending (local development), not when the public demo opens a draft; and business details are deliberately never stored. On the free host the database also resets on restart. |
| Self-checking output | Met | Every draft is checked by code against the invoice facts (see [How it uses AI](#how-it-uses-ai)). A failing draft is sent back to the model with the reasons. |
| Multilingual | Met | English, Hindi, Telugu, Tamil, Spanish. The language is verified by code (script share for Hindi, Telugu and Tamil; a word heuristic for Spanish). |
| Small evaluation on 5 to 10 test tasks | Met and exceeded | 20 end-to-end behaviour checks (`npm run eval`) plus the unit, stress, request-scope, upload-safety and route tests run by `npm test` (counts in [Tests and evaluation](#tests-and-evaluation)). |

### Guardrails

| Guardrail | How it is enforced |
|---|---|
| No sending, paying, deleting or publishing without explicit approval | Server-side approval token, text re-validation and atomic claim. The old `confirmed: true` request is ignored and rejected. Production always blocks live sending. |
| API keys stay on the server | The model key and the email key are read from environment variables in server routes only. They are never sent to the browser. |
| Test accounts and sample data only | The bundled sample and the DataBrighten dataset use fictional companies and reserved `.example` email addresses that cannot receive mail. |

### Submission checklist

- [ ] Public GitHub repository with this README and a real commit history
- [ ] Live link opened from a private window shortly before submitting
- [ ] User and time section updated with measured numbers (optional but stronger)
- [ ] `npm run eval` run against the live URL and the score pasted below
- [ ] Demo video of 3 minutes or less linked at the top
- [ ] Track selected: Open innovation, with a short description

---

## The user, the task and the time saved

> **Transparency note.** This entry was not tested with a named outside user. The user below is a **representative target user**, and the by-hand and with-agent times are **estimates** with the assumptions shown, not stopwatch measurements. Only the agent's run time (5.1 s) was actually measured. The numbers are meant to be replaced with measured ones; see "How to replace the estimates with measured numbers".

### Who it is for

| | |
|---|---|
| **User** | The owner-manager or accounts person of a small B2B business (roughly 5 to 50 staff) that invoices other businesses on 30-day terms and has no dedicated collections team |
| **Business used in testing** | A fictional company, "Aster Technologies Pvt. Ltd.", signing emails as "Accounts Team". The invoice data is the synthetic DataBrighten set (20 fictional clients). |
| **Why this person** | Late payment is a daily cash-flow problem for small businesses, but chasing it is awkward, repetitive and easy to put off. They have no software that writes the reminder for them. |

### The task they do by hand today

Once a week (or whenever cash is tight), they:

1. Open the invoice sheet and filter for unpaid invoices.
2. Work out how late each one is.
3. Skip anything that should not be chased: already paid, disputed with the client, not yet due, or no valid email address.
4. Decide the tone for each: a friendly nudge for a few days late, firm for a few weeks, a formal last notice for months.
5. Look up the client's email and write a separate reminder that states the invoice number, the exact amount, the due date and (if their policy allows) the late fee.
6. Re-read each email for mistakes and for anything that sounds like a threat.
7. Send each one, and note in a tracker which invoices were chased.

This is repetitive, but it takes judgment (who to skip, what tone, what not to say), which is why a plain template or mail merge does not do the job.

### What Invoice Pilot does for them

They upload the sheet, type one sentence ("Chase everything overdue; friendly for new ones, firm for old ones"), and review. The agent applies the skip rules in code, picks the tone, computes fees, writes each email in the language they choose, checks every email against the invoice facts, and hands back drafts and a tracker. The user stays in control: nothing is sent until they approve each draft.

### The test scenario

The same scenario is used for the by-hand and agent attempts: the DataBrighten file ([Dataset](#dataset)), which contains 100 invoices, of which **16 are unpaid and overdue** (USD 55,320.32 in total) and 84 are paid and must be skipped. Finished means: "every overdue invoice is identified and a correct reminder is ready for each".

### Time: by hand versus with the agent

| | |
|---|---|
| **By hand (estimate)** | About 3 to 4 minutes per overdue invoice (check status and age, decide tone, find the email, write and proof-read the message) x 16 invoices, **about 50 to 65 minutes**, plus time to filter out the 84 paid rows and update a tracker |
| **With Invoice Pilot (estimate)** | About 2 minutes to upload and set up, **5.1 s of agent run time (measured)**, about 30 seconds to read and approve each of 16 drafts, so **about 10 minutes** |
| **Estimated time saved** | **About 40 to 55 minutes per run, roughly 80%** |
| **Measured vs estimated** | Measured: agent run time of 5.1 s for 16 drafts from a 100-invoice sheet (one observed run on the live deployment; the app displays "16 drafts ready in 5.1s"). Estimated: everything else in this table. |
| **Scale** | The by-hand time grows with every invoice. The agent's own time stays small (drafts are produced in batches of 4), so the saving grows with the size of the sheet. |

### How to replace the estimates with measured numbers

1. Take the 16 overdue invoices listed in [Dataset](#dataset).
2. Start a stopwatch and do the task by hand (steps 1 to 7 above) until all 16 reminders are written. Record the time.
3. Reset, start the stopwatch, and do the same with Invoice Pilot: upload, run, read and approve all 16 drafts. Record the time.
4. Ideally have a real small-business owner or accountant do both attempts and ask their permission to quote them. Then update the table with their first name or role, both times, and a one-line comment in their own words.


---

## Dataset

### Source

The test data comes from **DataBrighten's sample invoice dataset**: https://databrighten.com/datasets/invoices/

- Each row is one invoice issued in 2024 to a fictional U.S. client. The businesses and people are synthetic, generated with a fixed seed (seed 42).
- The page lists the license as CC0 ("synthetic, free for any use"). It is intended for practising with Excel, SQL, Power BI and Python.
- The original 100-row file (`invoices-100.csv`) has 11 columns: `invoice_id, client, issue_date, due_date, paid_date, subtotal, tax_rate, tax, total, status, days_late`. Its statuses are as of **2025-01-31**: 64 Paid, 20 Paid late, 16 Overdue. Due date is issue date plus 30 days.

### The adapted file used here

Invoice Pilot expects a different layout, so the project uses an adapted copy: [`datasets/invoice_pilot_databrighten_100_ready.csv`](datasets/invoice_pilot_databrighten_100_ready.csv).

| Column in this file | Taken from the original | Note |
|---|---|---|
| `invoice_id` | `invoice_id` | Unchanged (`INV-24001` to `INV-24100`) |
| `client` | `client` | Unchanged (20 distinct clients) |
| `email` | not in the original | **Added.** One fictional address per client on a reserved `.example` domain, so no real person is contacted |
| `amount` | `total` | Subtotal plus tax, in USD |
| `due_date` | `due_date` | Unchanged |
| `currency` | not in the original | **Added.** `USD` on every row, because the source amounts are in USD |
| `status` | `status` | `Paid` and `Paid late` became `paid` (84 rows); `Overdue` became `sent` (16 rows) |

`issue_date`, `paid_date`, `subtotal`, `tax_rate`, `tax` and `days_late` are not used by the agent and were dropped.

The mapping is not a one-off manual edit: it is a script. The original file is kept unmodified in [`datasets/source/invoices-100.csv`](datasets/source/invoices-100.csv), the fictional contact per client is in [`datasets/contacts.csv`](datasets/contacts.csv), and [`scripts/convert_databrighten.py`](scripts/convert_databrighten.py) turns them into the files above. Running it reproduces both adapted files **byte for byte**. Amounts are written with two decimals (`216.80`), and `Open` (not present in the 100-row file, but used in the larger DataBrighten files) maps to `sent`.

**Cross-check against the dataset itself.** DataBrighten publishes `days_late` for each overdue invoice, measured at 2025-01-31. For all 16 `Overdue` rows, the number of days between `due_date` and 2025-01-31 equals the published `days_late`, so the dates are read correctly.

### Reproduce or regenerate the files

```bash
python scripts/convert_databrighten.py --out datasets/invoice_pilot_databrighten_100_ready.csv
python scripts/convert_databrighten.py --sample 10 --out datasets/invoice_pilot_databrighten_10_ready.csv
python scripts/convert_databrighten.py --shift-to 2026-12-12 --out datasets/demo_current.csv   # optional, see Limits below
```

| File | What it is |
|---|---|
| `invoice_pilot_databrighten_100_ready.csv` | All 100 invoices: 84 `paid`, 16 `sent` |
| `invoice_pilot_databrighten_10_ready.csv` | A quick test file: the first 4 `paid` and the first 6 overdue invoices, in source order (6 drafts expected, 4 skipped as already paid) |
| `source/invoices-100.csv` | Unmodified DataBrighten original (CC0) |
| `contacts.csv` | Fictional contact and `.example` email per client |

The script uses only the Python standard library.

### What is in it (verified)

| Property | Value |
|---|---|
| Rows | 100, all parsed, none rejected |
| Distinct clients and emails | 20 and 20 (each client has exactly one email) |
| Currency | USD on all 100 rows |
| Due dates | 2024-02-03 to 2025-01-30 |
| Amounts | USD 160.21 to USD 10,512.51; sum USD 388,916.71 |
| Status | 84 `paid`, 16 `sent` |
| Disputed, not-yet-due, missing or invalid email rows | none |

### What Invoice Pilot does with it

Run on 12 December 2026 (this is the result shown by the app):

| Outcome | Result |
|---|---|
| Drafts ready | **16 of 16** to chase |
| Skipped on purpose | **84**, every one for the reason "Already paid" |
| Overdue total | **USD 55,320.32** (one figure per currency; currencies are never added together) |
| Tone | All 16 are `final` (31 or more days overdue) |
| Days overdue | 691 to 1,036 |
| Emails sent | None. "Review and approve each draft. Nothing has been sent." |

The 16 invoices that get a reminder, with days overdue as of 12 December 2026 (this number grows by one every day):

| Invoice | Client | Amount (USD) | Due date | Days overdue |
|---|---|---:|---|---:|
| INV-24012 | Foxglove Foods Ltd. | 551.03 | 2024-02-10 | 1,036 |
| INV-24084 | Tidewater Builders Inc. | 173.78 | 2024-03-05 | 1,012 |
| INV-24038 | Oakmont Fitness LLC | 10,046.01 | 2024-03-16 | 1,001 |
| INV-24097 | Granite Dental Group | 1,058.26 | 2024-06-28 | 897 |
| INV-24081 | Foxglove Foods Ltd. | 840.35 | 2024-07-18 | 877 |
| INV-24078 | Redwood Print Shop | 8,888.41 | 2024-07-24 | 871 |
| INV-24061 | Redwood Print Shop | 2,439.41 | 2024-08-05 | 859 |
| INV-24082 | Acme Supply Co. | 1,721.30 | 2024-09-22 | 811 |
| INV-24100 | Foxglove Foods Ltd. | 3,722.37 | 2024-10-09 | 794 |
| INV-24072 | Tidewater Builders Inc. | 5,326.02 | 2024-11-12 | 760 |
| INV-24076 | Summit Consulting | 2,685.78 | 2024-11-25 | 747 |
| INV-24092 | Summit Consulting | 10,269.99 | 2024-12-20 | 722 |
| INV-24071 | Redwood Print Shop | 2,464.97 | 2024-12-28 | 714 |
| INV-24094 | Delta Logistics LLC | 686.99 | 2025-01-07 | 704 |
| INV-24035 | Redwood Print Shop | 2,569.22 | 2025-01-12 | 699 |
| INV-24034 | Granite Dental Group | 1,876.43 | 2025-01-20 | 691 |

### Limits of this dataset (read before judging results)

1. **It is a 2024 snapshot, but the app measures lateness against today.** The source status is as of 31 January 2025, when the 16 overdue invoices were 11 to 356 days late (13 would be `final`, 3 `firm`). The web app always uses the date of the user's browser, so today every one of them is nearly two years late and gets the `final` tone. The tone ladder (friendly, firm, final) therefore cannot be demonstrated with the plain file. Two ways around it: generate a shifted copy with `--shift-to` (today's date), which moves every due date by the same amount so each invoice keeps its original `days_late` (11 to 356 days: 3 `firm` and 13 `final`, none `friendly`, same USD 55,320.32 total); or use the built-in sample, which sets due dates relative to today and shows all three tones. The `/api/run` endpoint also accepts a `today` field (`YYYY-MM-DD`) to replay the data as of its snapshot date; the page does not expose it.
2. **Late fees look extreme at this age.** The fee is pro-rated per 30 days, so with a 2% per month policy, INV-24012 (USD 551.03, 1,036 days overdue) accrues USD 380.58, about 69% of the invoice. That is the policy arithmetic working correctly on very old data, not a bug. Set the late fee to 0 for realistic-looking emails with this file, or use the `--shift-to` copy, where the same invoice (356 days late) accrues about USD 130.78, roughly 24%.
3. **No INR, no UPI link.** All rows are USD, so the UPI ID has no effect on this dataset (UPI is only valid for INR) and no payment link appears in these emails.
4. **No disputed, not-due or bad-email rows.** The file exercises only two of the chase rules (paid, and eligible). The bundled sample data and the eval suite cover the others.
5. **Only one status mapping.** `Paid late` is treated the same as `Paid`. Late-payment history is not used by the agent.
6. **Synthetic and adapted.** Clients, amounts and the added email addresses are fictional. Results say nothing about real payment behaviour.
7. **Statuses are static.** Marking an invoice paid inside the app is stored per browser workspace; it does not change the file.

---

## How it works

1. **Request in plain words.** For example: "Chase everything that is overdue. Keep it friendly for new ones and firm for the old ones."
2. **Plan shown first.** The model writes a short plan; it is displayed and kept as the working plan. If the output is malformed or not in English, a safe default plan is used.
3. **Server-enforced first step.** The server itself runs `read_invoices` and applies deterministic rules in code. The model cannot override it. An invoice is excluded when it is:
   - paid ("Already paid");
   - disputed ("resolve with the client first");
   - not in an eligible status (eligible: `sent`, `open`, `overdue`, `unpaid`);
   - not yet due;
   - missing a valid client email;
   - already reminded 3 times ("needs a phone call");
   - reminded fewer than 3 days ago.
4. **Narrowing by request, in code.** `src/lib/scope.ts` turns the request into a restriction of the eligible set. It can only narrow, never widen, and it never guesses:
   - invoices and clients by ID, full name or a distinctive first word (`INV-24012`, `Foxglove Foods Ltd.`, `Foxglove`);
   - exclusions (`except`, `skip`, `don't chase`, `but not`), including negated filters ("everything except those over 5k" keeps the small ones);
   - amount filters (`over $5,000`, `under 1k`, `between 500 and 3000`) and age filters (`more than 60 days overdue`, `at least 2 weeks late`), strict for "over" and inclusive for "at least";
   - `the top 3 largest` and `the 3 oldest`;
   - phrases that are requests to the client ("ask them to pay within 7 days"), tone or language are never read as filters.
   A name that matches nothing ("Foxglov"), an ambiguous first word ("Summit" when two clients start with it), an invoice ID that is not in the sheet, or a filter that matches nothing stops the job before any model call and says why ("Did you mean Foxglove Foods Ltd.?"). The progress list shows an `Applied:` line so the user can see how the request was read.
5. **Tone by age.** 1 to 7 days overdue is `friendly`, 8 to 30 is `firm`, 31 or more is `final` (formal and polite, no threats).
6. **Facts in code, wording by the model.** For every eligible invoice the code computes the late fee and total due, the UPI link (INR only) and the optional approximate currency equivalent. The model only writes the words.
7. **Drafting in small batches.** Invoices are drafted 4 at a time (`BATCH_SIZE`), each batch from a fresh small context, so the prompt size is the same for 10 invoices or 500. Each batch gets up to 3 rounds (draft, fix, fix).
8. **Drafts are checked by code, not trusted.** See [How it uses AI](#how-it-uses-ai).
9. **Human approval.** Each saved draft gets a server-issued ID and a one-time approval token. The approve endpoint verifies the token, re-validates the exact edited text, and atomically claims the draft before any side effect.
10. **Finished result.** Editable drafts, Copy email, Open Gmail compose, a tracker CSV, and a summary built by code. The model's text is never used for the summary.

## Tools and integrations

| Tool / integration | What it does | Kind |
|---|---|---|
| `read_invoices` | Applies the chase rules and explains every exclusion | Local function over the sheet and SQLite history; server-enforced first step |
| `calc_late_fee` | Pro-rated late fee from the user's policy (0 to 10% per month) | Local deterministic function |
| `make_upi_link` | Builds a UPI pay link for INR invoices when a UPI ID is given | Local function |
| `convert_currency` | Approximate equivalent in the currency the user chose, using the live ECB reference rate | **External API: Frankfurter (api.frankfurter.dev), no key.** Cached for 1 hour. On failure it tells the agent to continue without a conversion. The invoice amount always stays in its own currency. |
| `scope_request` | Applies the request (names, exclusions, amount, age, top-N) to the eligible set | Local deterministic function (`src/lib/scope.ts`) |
| `draft_reminders` | Validates and saves drafts | Local validation plus SQLite persistence |
| LLM provider | Planning and writing | Groq (OpenAI-compatible tool calling), default `openai/gpt-oss-120b`, fallback `openai/gpt-oss-20b` |
| Spreadsheet parsing | CSV and Excel input | Papa Parse (CSV), SheetJS (`.xlsx`, `.xls`) |
| SQLite (better-sqlite3) | Drafts, one-time approvals, audit log, reminder history, jobs and checkpoints | Local database |
| Gmail compose / `mailto:` / clipboard | Delivering the approved email to the user | Browser links |
| Resend | Live sending, **local development only** (production always blocks it) | External API, optional |

## How it uses AI

| Where | What the model does | What code guarantees |
|---|---|---|
| Planning | Writes a 3 to 5 step plan from the request | Falls back to a default plan if the output is malformed or not English |
| Tool calling | Receives a small batch of invoices and calls `draft_reminders` | The first tool is server-enforced; excluded invoices cannot be drafted; all numbers are computed by the server |
| Writing | Writes each reminder in the chosen tone and language | Facts are validated; failed drafts are returned with reasons and the model fixes them |
| Failure | Retries or reports what it could not do | See below |

**What a draft must pass** (also applied again when the user edits a draft and approves it):

- the invoice number appears;
- the exact amount appears as a whole number (so `1500` never satisfies `500`; `45,000`, `45000` and `45000.00` all count as 45000);
- no threats (words such as legal action, lawyer, police, court, blacklist, sue, criminal are rejected);
- a payment link is identical to the one the tool built, or absent;
- a late fee is mentioned only if a policy exists and the stated figure matches the computed one;
- the subject is present and no longer than 150 characters, and the body is at least 40 characters;
- the language matches the user's choice. For Hindi, Telugu and Tamil the subject and body are each checked for a healthy share of that script. For Spanish a word-frequency check is used. English is the default and is not checked.

The plan, progress messages, summary and errors are always shown in English. The language setting applies only to the email subject and body.

Any OpenAI-compatible provider with tool calling works through `LLM_BASE_URL` and `LLM_MODEL`.

## Failure handling

| Situation | What the agent does |
|---|---|
| Unreadable, duplicate or invalid rows (bad date, non-positive amount, missing ID) | Lists them as "could not be read" and continues with the rest; nothing is guessed |
| Missing required column or empty sheet | Clear error before any model call; for Excel the warning appears right after upload |
| Corrupted, password-protected, oversized or ZIP-bomb workbook; invalid Base64 | Refused with a clear message (400 or 413) before any spreadsheet parsing; nothing reaches the model |
| Request too short, or no usable invoices | Clear error |
| Nothing is owed | Stops cleanly and says so |
| Request names a client or invoice that does not match, is ambiguous, or filters everything out | Stops before any model call, says why and suggests the closest client; never falls back to chasing everyone |
| Model returns an invalid draft | Sends the failures back with reasons; after 3 failed attempts for that invoice it is reported for manual handling and the job still finishes |
| Model rate limit (HTTP 429) | Tries the fallback model first, then waits for the provider's own "try again in N s" and shows the wait in the progress list |
| Model retired or unavailable | Falls back to the next configured model; otherwise saves finished drafts and reports that the model is unavailable |
| Exchange-rate API down or no rate | Continues without a conversion and says so |
| Browser closed or server crash mid-job | Every validated draft was already checkpointed to SQLite; **Continue** resumes without redoing finished work |
| Approval with wrong token | Rejected (403) |
| Edited draft drops the invoice number or amount, or adds a threat | Rejected (422) |
| Draft already sent, or approved twice at once | Rejected (409) by an atomic database transition |
| Live send refused by the provider | Draft returns to pending for a safe retry; nothing is marked sent |

## Safety and approval gate

- Nothing is sent, marked paid or reopened without an explicit click, verified on the server.
- Approval requires the exact server-issued draft ID and one-time token. The old `confirmed: true` request is ignored and rejected.
- An already-sent draft cannot be sent again, and two simultaneous approvals cannot both succeed.
- The server re-checks the invoice before approval (still unpaid, same email and amount, past due, reminder limits).
- In the public demo, approval only opens the finished email in Gmail compose or `mailto:`. The app never sends it. Live sending exists only in local development (`SEND_LIVE=true` plus a Resend key); production always blocks it.
- API keys stay on the server. Only sample data is used.
- Every browser gets its own isolated demo workspace, so visitors cannot change each other's statuses, history or drafts. "Reset demo data" clears only your own workspace.
- A per-IP limit on new runs (30 per 10 minutes by default) protects the free model quota in production.
- The business-details form always starts blank on every visit and refresh. Nothing is stored in or restored from the browser (older saved details are deleted on load), and the business name is required to start a run.
- Uploads are bounded and checked before they are parsed (body-size cap while streaming, strict Base64, ZIP-bomb guard); see [Uploading an Excel file](#uploading-an-excel-file).
- An audit log records run starts, tool steps, drafts and approvals.

## Large sheets, rate limits and resuming

- **Rate-limit aware.** On a 429 the agent waits for the provider's own "try again in N s" and tries the fallback model first.
- **Time-boxed requests.** One request works for about `RUN_BUDGET_MS` (default 40 seconds), then stops cleanly with `status: "partial"`. If the wait is longer than the time left, it returns `waitMs` instead of failing.
- **Checkpoints.** Each validated draft is saved the moment it passes validation (`jobs`, `job_drafts`, `job_failures`).
- **Auto-resume.** The page keeps calling `/api/run` with the returned `job_id` until nothing is left, with a progress bar and a countdown during waits. **Pause** and **Continue** buttons give manual control. The server refuses a resume with a different sheet (409), another workspace's job (404), or a job that is already running (409).
- **Honest limit.** On a free model with a small per-minute token cap, a very large sheet takes a long time (it waits and continues). A higher-limit model makes it fast.

## Spreadsheet format and limits

| | |
|---|---|
| Required columns | `invoice_id`, `client`, `email`, `amount`, `due_date` |
| Optional columns | `currency` (defaults to INR if the column or value is empty), `status` (defaults to `sent`) |
| Header matching | Case-insensitive; spaces become underscores |
| Statuses | `sent`, `open`, `overdue`, `unpaid` are chased; `paid` and `disputed` are skipped; anything else is skipped with a reason |
| Dates | `YYYY-MM-DD`, `DD-MM-YYYY` or `DD/MM/YYYY`; impossible dates are rejected |
| Amounts | Must be a positive number; `₹ $ € £`, commas and spaces are stripped |
| Currency | Any 3-letter code; each invoice is shown in its own currency and currencies are never added together |
| File types | `.csv` (pasted or uploaded), `.xlsx`, `.xls` (**first worksheet only**; the page says which one was imported) |
| Size | First **500** data rows are processed (the rest are reported as ignored); upload up to about 9 MB; pasted CSV up to 2,000,000 characters |
| CSV details | Quoted commas, escaped quotes and multiline cells are handled; duplicate invoice IDs are reported, and the first occurrence wins |
| Email | Basic format check only; an invalid email excludes the invoice from chasing |

### Uploading an Excel file

- **You see what will be processed.** An Excel upload is converted by the server, with the same code the run uses, and its rows appear in the sheet box like a pasted CSV. They can be edited before running. A line under the box shows the row count and, for Excel, the worksheet that was imported (for example "Imported worksheet “Invoices” (the first of 3; the other worksheets are ignored)").
- **Accurate row count.** Rows are counted as CSV records, not text lines, so a client name or note with a line break inside quotes still counts as one row. More than 500 rows shows "Only the first 500 rows are processed".
- **Early warning.** If a required column is missing, the rows are still shown and a warning names the missing columns immediately, instead of only after pressing Chase.
- **Protected before parsing.** The request body is capped while it streams in (before any JSON parsing; over-limit requests get HTTP 413) on both `/api/preview` and `/api/run`. The file must be valid Base64 and at most about 9 MB. Workbooks are checked for ZIP-bomb sizes before the spreadsheet library opens them: at most 400 internal files, 40 MB per file, 60 MB in total and a 200x expansion ratio; encrypted and ZIP64 archives are refused. At most 5,000 rows and 100 columns of the first sheet are read, and CSV text above 2 MB is refused.
- **Errors are shown, not swallowed.** Empty files, corrupted or password-protected workbooks, oversized files and unreadable CSVs each produce a message in the page. A slower, older upload can never overwrite a newer one.

## Run it yourself

Requires Node.js 20 or newer.

```bash
npm install
cp .env.example .env.local     # add LLM_API_KEY (a free key from console.groq.com works)
npm run dev                    # http://localhost:3000
```

Then either click **Load sample data** (paid, disputed, not-due, bad-email and USD invoices) or upload `datasets/invoice_pilot_databrighten_100_ready.csv`, fill in the business name, and click **Chase overdue invoices**.

### Deploy for free (Render)

Full steps are in [`docs/DEPLOY_FREE.md`](docs/DEPLOY_FREE.md). In short: push to a public GitHub repository, create a Render Blueprint from `render.yaml` (plan: free), and set `LLM_API_KEY`. The free service sleeps after 15 minutes idle and takes about a minute to wake, and its filesystem is ephemeral, which is fine here because each visitor starts with their own fresh workspace.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `LLM_API_KEY` | none (required) | Key for the model provider |
| `LLM_BASE_URL` | `https://api.groq.com/openai/v1` | Any OpenAI-compatible endpoint with tool calling |
| `LLM_MODEL` | `openai/gpt-oss-120b` | Primary model |
| `LLM_FALLBACK_MODEL` | `openai/gpt-oss-20b` | Comma-separated models to try if the primary is rate-limited or retired |
| `LLM_REASONING_EFFORT` | `low` for gpt-oss on Groq | Lower effort uses fewer tokens on the free per-minute limit |
| `BATCH_SIZE` | `4` | Invoices per model call |
| `RUN_BUDGET_MS` | `40000` | Time one `/api/run` request may work before checkpointing |
| `RATE_LIMIT_RUNS` | `30` | New runs per IP per 10 minutes (production only) |
| `DATABASE_PATH` | `./data/invoicepilot.sqlite` | SQLite file (use `/tmp/invoicepilot.sqlite` on free hosts) |
| `DEMO_MODE` | `true` | Enables the per-visitor "Reset demo data" button |
| `SEND_LIVE`, `RESEND_API_KEY`, `RESEND_FROM` | off | Optional live sending, local development only |
| `INBOUND_WEBHOOK_SECRET` | none | Bearer token for the inbound reply webhook |

## Walkthrough

1. **Main task.** Open the live app, click **Load sample data** (or upload the DataBrighten file), enter a business name, and click **Chase overdue invoices**. With the DataBrighten file expect: a plan, a progress list with tool names and reasons, **16 drafts**, **84 skipped (Already paid)**, overdue **USD 55,320.32**, and "Nothing has been sent".
2. **A variation.** Change the request to "Only chase Foxglove" (or "Chase everything except Redwood Print Shop", or "Only invoices over $5,000") and pick **Spanish** in the language box (the language is a setting, not part of the request text). Expect 3 drafts (INV-24012, INV-24081, INV-24100) written in Spanish. To exercise the exchange-rate API, choose an equivalent currency before running.
3. **Forced failure.** Paste a CSV with one impossible date and one duplicate invoice ID. The app lists the unreadable rows instead of guessing and continues with the rest. Also try a CSV missing a required column to see the clear error.
4. **Approval gate.** Edit one draft, then delete the invoice number or amount and click Approve: it is rejected. Restore it and approve: the app opens Gmail compose and reports "Draft ready, not sent". Nothing is ever sent from the public app.
5. **Reset.** Use **Reset demo data** to clear your workspace.

## Tests and evaluation

```bash
npm test        # unit, stress, request-scope, upload-safety and route/database tests (10, 50, 100 and 500 invoices, rate limits, resume, outages, Excel upload)
npm run eval    # 20 end-to-end behaviour checks against a running app
BASE_URL=https://invoicepilot-n0lc.onrender.com npm run eval   # run it against the live app
```

- `npm test`: the last full recorded run was **72 of 72 passed** (13 December 2026, Next.js 14.2.35). The upload work then added 31 tests: 19 in `eval/upload-guards.test.ts` (CSV-aware counting, body limit, Base64, ZIP-bomb guard; dependency-free) and 12 in `eval/preview.test.ts` (100, 250, 500 and 600-row workbooks, empty, corrupted, missing columns, several worksheets, quoted commas and line breaks, invalid Base64, oversized body, and preview equal to the processed data). Run `npm test` for the current count.
- `npm run eval` writes [`eval/RESULTS.md`](eval/RESULTS.md). **Last recorded run: 17 of 17 passed** on 12 December 2026 against https://invoicepilot-n0lc.onrender.com. Three request-variation checks were added afterwards (20 in total); the file is overwritten each time you run `npm run eval`. Some cases depend on the model, so the score can vary between runs.

What the end-to-end checks cover: drafting exactly the chaseable invoices with correct amounts; never drafting paid, disputed, not-due or bad-email invoices; the server-enforced first tool call; reporting unreadable rows; stopping cleanly when nothing is owed; bad spreadsheet and too-short request errors; writing in Hindi; client names containing quoted commas; duplicate invoice IDs; no threats; the exchange-rate tool on a USD invoice; rejecting the old `confirmed: true` bypass; wrong-token approval; edited drafts that drop the amount; approval preparing a draft without sending; and per-workspace status changes.

The DataBrighten file was also run through the app's own parser and rules to confirm the numbers in [Dataset](#dataset): 100 rows parsed, 0 skipped, 16 eligible, 84 excluded as paid, USD 55,320.32 overdue.

## API reference

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/run` | POST | Start or resume an agent job; streams newline-delimited JSON events (`job`, `plan`, `step`, `progress`, `result`, `error`). Body: `request`, `csv` or `fileBase64` + `filename`, `profile`, `language`, `today` (optional, `YYYY-MM-DD`), `job_id` (to resume). Bodies over about 13 MB are refused with 413 |
| `/api/preview` | POST | Convert an uploaded Excel file (`fileBase64` + `filename`) to the CSV text the run will read; returns `csv`, `rows`, `sheet`, `sheetCount`, `truncated` and an optional `warning`. Stores nothing |
| `/api/execute` | GET / POST | GET reports whether live sending is on. POST approves a draft: `draft_id`, `approval_token`, edited `subject` and `body` |
| `/api/status` | POST | Mark an invoice `paid`, `disputed`, `sent` or `open` in your workspace |
| `/api/history` | GET | Activity, replies and reminder history for your workspace |
| `/api/reset` | POST | Clear your demo workspace (only when `DEMO_MODE=true`) |
| `/api/health` | GET | Health check |
| `/api/webhooks/inbound` | POST | Optional inbound-reply capture (bearer-token protected); replies are shown for human review only |

## Project structure

- `src/lib/agent.ts`: planning, batching and the tool loop
- `src/lib/scope.ts`: request parsing (names, exclusions, amount, age, top-N); narrows the job, never widens it
- `src/lib/tools.ts`: tool definitions, deterministic rules, draft validation
- `src/lib/validate.ts`: validation shared by the agent and the approval endpoint
- `src/lib/external.ts`: Frankfurter exchange-rate client
- `src/lib/llm.ts`: model client with rate-limit-aware retry and model fallback
- `src/lib/summary.ts`: result summary built by code
- `src/lib/invoices.ts`: CSV/XLSX parsing, tone stages and chase policy
- `src/lib/csvcount.ts`, `src/lib/body.ts`, `src/lib/zipguard.ts`: CSV-aware row counting, streaming body limit and Base64 checks, ZIP-bomb guard (all dependency-free)
- `src/lib/db.ts`: SQLite (drafts, one-time approvals, audit log, jobs, workspaces)
- `src/app/api/*`: run, preview (Excel to CSV), execute (approval), status, reset, history, health, inbound webhook
- `src/app/page.tsx`: the single-page interface
- `datasets/`: the adapted DataBrighten invoice files, the unmodified source, and the contact list
- `scripts/convert_databrighten.py`: reproducible conversion of the DataBrighten source
- `eval/`: unit, stress and end-to-end checks and the latest results
- `docs/`: free deployment guide, demo script, submission notes

## Limitations

**Product**

- **Free hosting.** Cold start after idle, and data resets on restart. Not for production use.
- **The public demo does not send email.** It prepares the email for Gmail compose, `mailto:` or copy and paste. Live sending exists only for local development with Resend.
- **Reminder memory only counts real sends.** The "reminded in the last 3 days" and "already reminded 3 times" rules read the reminder history, and that history is written only when an email is actually sent (live sending). In the public demo, approving a draft opens it but does not count as a reminder, so these two rules do not trigger there.
- **No scheduling or follow-ups.** The agent runs when the user asks. It does not run on a timer or send a second reminder by itself.
- **Inbound replies** are captured only if an inbound-email provider is pointed at `/api/webhooks/inbound`. Replies are shown for human review and never update invoices automatically.
- **No real authentication.** Workspaces are separated by a random browser-stored ID. It needs real sign-in, tenant isolation and CSRF protection before any multi-user production use.
- **Not legal or collections advice.** Tone rules avoid threats, but the user is responsible for what they send and for their jurisdiction's rules on late fees and collections.

**Data and input**

- **500 rows per sheet**, first worksheet only for Excel (the page says which one was read), about 9 MB per upload.
- **Excel formulas** are read from the values Excel saved with the file. A workbook written by a script that never calculated its formulas has empty cells there, and a `TOTAL` row with formulas appears as one unreadable row.
- **ZIP guard limits.** It checks the sizes an archive declares. A deliberately dishonest archive that lies about its sizes would not be caught by it; the 9 MB cap, the body limit and the host's memory limit are the remaining protection. Legacy `.xls` files are accepted by size only. Password-protected workbooks are not supported.
- **Excel preview needs the server** (the conversion runs there); CSV is read in the browser.
- **Dates and "today".** Days overdue are measured from the date in the user's browser; there is no time-zone handling beyond that.
- **Currency.** Invoices are never converted or totalled across currencies. The approximate equivalent works only for currencies the ECB publishes (about 30) and is indicative only. UPI links are INR only.
- **Request understanding is rule-based, not free-form.** Names (full or a unique first word), IDs, exclusions, amount, age and top-N are understood. Criteria it does not recognise (for example "only clients in Mumbai") are not applied, so check the `Applied:` line in the progress list. Amount filters compare each invoice in its own currency.
- **Email check** is format-only; it does not confirm that the mailbox exists.
- **Dataset limits** are listed in [Dataset](#dataset), notably that the 2024 data is read against today's date.

**AI**

- **Free-model limits.** The free Groq tier has per-minute token caps, so large sheets pause and resume, and run time varies.
- **Language checks are heuristics.** Script share (Hindi, Telugu, Tamil) and a word-frequency test (Spanish) catch wrong-language drafts but cannot judge fluency or tone. Native-speaker review is advised before sending.
- **Wording quality** is the model's. Code guarantees the facts (invoice number, amount, fee, link, no threats), not the style, so the user reviews every draft.
- **Evaluation limits.** The end-to-end checks depend on the live model and record one run; the unit and stress tests use a mocked model.

## Credits and licensing

- Test data: [DataBrighten sample invoice dataset](https://databrighten.com/datasets/invoices/) (synthetic, seed 42; the source page states CC0, free for any use). `datasets/source/invoices-100.csv` is an unmodified copy; the other files in `datasets/` are adapted from it by `scripts/convert_databrighten.py` as described above. Credit to DataBrighten is appropriate even though the page states no attribution requirement.
- Exchange rates: [Frankfurter](https://frankfurter.dev) (European Central Bank reference rates).
- Built with Next.js, React, better-sqlite3, Papa Parse and SheetJS.
- Build assistance: Claude and ChatGPT 
