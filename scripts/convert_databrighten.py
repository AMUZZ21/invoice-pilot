#!/usr/bin/env python3
"""
Convert a DataBrighten "Sample invoice data" file into Invoice Pilot's sheet format.

Source : https://databrighten.com/datasets/invoices/  (synthetic, fictional U.S. businesses, licence CC0)
Output : invoice_id, client, email, amount, due_date, currency, status

Mapping (every rule is deterministic, so the output can be reproduced exactly):
  invoice_id  <- invoice_id
  client      <- client
  email       <- datasets/contacts.csv (fictional contact per client; the source data has no emails)
  amount      <- total            (subtotal + sales tax, i.e. what the client actually owes), written with 2 decimals
  due_date    <- due_date         (optionally shifted, see --shift-to)
  currency    <- USD              (all source amounts are USD)
  status      <- Paid -> paid | Paid late -> paid | Overdue -> sent | Open -> sent
                 ("Paid late" was paid, so it must never be chased. "sent" is Invoice Pilot's word for unpaid.)

Usage
  python scripts/convert_databrighten.py                       # full 100-row file
  python scripts/convert_databrighten.py --sample 10           # 4 paid + 6 overdue (first ones in file order)
  python scripts/convert_databrighten.py --shift-to 2026-12-12 # make the data "current", see below

--shift-to: the dataset's statuses are "as of 2025-01-31", so today every unpaid invoice is 300-1000+ days overdue.
Passing today's date moves every due_date by the same number of days (2025-01-31 -> that date), which keeps each
invoice's original days_late, e.g. a 24-day-overdue invoice stays 24 days overdue, so tones and late fees look realistic.
"""
import argparse, csv, datetime as dt, pathlib, sys
from decimal import Decimal

ROOT = pathlib.Path(__file__).resolve().parent.parent
AS_OF = dt.date(2025, 1, 31)  # the date DataBrighten computes status / days_late at
STATUS = {"paid": "paid", "paid late": "paid", "overdue": "sent", "open": "sent"}
COLUMNS = ["invoice_id", "client", "email", "amount", "due_date", "currency", "status"]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", default=ROOT / "datasets/source/invoices-100.csv")
    ap.add_argument("--contacts", default=ROOT / "datasets/contacts.csv")
    ap.add_argument("--out", help="output path (default: stdout)")
    ap.add_argument("--sample", type=int, help="keep N rows: 40%% paid and 60%% overdue, in source order")
    ap.add_argument("--shift-to", metavar="YYYY-MM-DD", help="shift all due dates so 2025-01-31 becomes this date")
    a = ap.parse_args()

    emails = {r["client"]: r["email"] for r in csv.DictReader(open(a.contacts, encoding="utf-8"))}
    shift = (dt.date.fromisoformat(a.shift_to) - AS_OF).days if a.shift_to else 0
    rows = []
    for r in csv.DictReader(open(a.source, encoding="utf-8-sig")):
        status = STATUS.get(r["status"].strip().lower())
        if status is None:
            sys.exit(f"Unknown status {r['status']!r} on {r['invoice_id']}")
        if r["client"] not in emails:
            sys.exit(f"No contact for client {r['client']!r}; add it to {a.contacts}")
        due = (dt.date.fromisoformat(r["due_date"]) + dt.timedelta(days=shift)).isoformat()
        rows.append({"invoice_id": r["invoice_id"], "client": r["client"], "email": emails[r["client"]],
                     "amount": f"{Decimal(r['total']):.2f}", "due_date": due, "currency": "USD", "status": status})
    if a.sample:
        want_paid = round(a.sample * 0.4)
        paid = [r for r in rows if r["status"] == "paid"][:want_paid]
        unpaid = [r for r in rows if r["status"] == "sent"][: a.sample - want_paid]
        rows = paid + unpaid

    out = open(a.out, "w", newline="", encoding="utf-8-sig") if a.out else sys.stdout  # BOM keeps Excel happy
    w = csv.DictWriter(out, fieldnames=COLUMNS, lineterminator="\n"); w.writeheader(); w.writerows(rows)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
