# Evaluation results

Target: https://invoicepilot-n0lc.onrender.com
Run: 2026-12-12T09:02:17.739Z
Model: see LLM_MODEL on the server

**17/17 passed**

- PASS: Drafts exactly the chaseable invoices, with correct amounts
- PASS: Never drafts paid, disputed, not-due or bad-email invoices
- PASS: The first tool call is the server-enforced read_invoices
- PASS: Reports unreadable rows instead of guessing
- PASS: Stops cleanly when nothing is owed
- PASS: Bad spreadsheet gives a clear error
- PASS: Too-short request is refused
- PASS: Writes in the requested language (Hindi)
- PASS: Preserves a client name containing a quoted comma
- PASS: Does not create two drafts for a duplicate invoice ID
- PASS: Drafts contain no prohibited threats
- PASS: USD invoice: agent calls the live FX tool and still states the exact USD amount
- PASS: Rejects the old confirmed:true bypass
- PASS: Approval with a wrong token is rejected (403)
- PASS: An edited draft that drops the amount is rejected (422)
- PASS: Approval with the server token prepares the draft and sends nothing (safe mode)
- PASS: Marking paid in one workspace removes the invoice from the next run

Note: LLM-dependent cases can vary between runs; this file records one run.
