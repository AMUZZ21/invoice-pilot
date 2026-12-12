# 3-minute demo script

Record in one take (Loom / screen recorder). Have the live URL open and warm. Use the sample data.

**0:00 - 0:25 The problem (talk over the landing page)**
"This is <name>, who runs <business>. Every week they check which invoices are overdue and write reminders by hand. 10 invoices takes them <X minutes>. Invoice Pilot is an AI agent that does the whole job and asks before anything leaves."

**0:25 - 1:00 Start the agent**
Click Load sample data (point at: paid, disputed, not-due, bad email, a USD invoice). Leave the request text, pick a language, click Chase overdue invoices.

**1:00 - 1:50 Show its work**
Point at: the Plan, then Progress. "The server forces read_invoices first, so the model cannot skip the rules." Show calc_late_fee / make_upi_link, and convert_currency calling a live exchange-rate API for the USD invoice. Point at "Skipped on purpose": paid, disputed, not due, bad email, each with a reason.

**1:50 - 2:20 Safe failure**
Paste a CSV with one bad date and one duplicate ID: the app lists the unreadable rows instead of guessing. (Optional: mention that if the rate API is down, the agent says so and continues without a conversion.)

**2:20 - 2:50 Approval gate**
Edit one draft (add a sentence). Click Approve: "the server verifies a one-time token and re-checks the exact text; nothing is auto-sent." Show Copy email / Open Gmail compose. Try deleting the invoice number from a draft and approving: it is rejected.

**2:50 - 3:00 Close**
"By hand: <mm:ss>. With Invoice Pilot: <mm:ss>. Here is <name>'s reaction." Show the eval score from the README.
