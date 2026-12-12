import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { amountMentioned, basicErrors } from "../src/lib/validate";
import { runTool, runToolAsync } from "../src/lib/tools";
import { _clearFxCache } from "../src/lib/external";

const today = "2026-12-11";
const inv = (o: any = {}) => ({ id: "A1", client: "Alpha", email: "a@example.com", amount: 500, currency: "INR", dueDate: "2026-12-01", status: "sent", daysOverdue: 10, stage: "firm", ...o });
const ctxOf = (invoices: any[], profile: any = {}): any => ({ today, invoices, skipped: [], history: {}, profile: { business: "Shop", upiId: "", lateFeePercent: 0, signature: "Priya", ...profile }, drafts: [] });
const body = (extra = "") => `Dear Alpha, invoice A1 for INR 500 is overdue. Please share a payment date. ${extra} Regards, Priya`;
const draft = (ctx: any, b: string) => JSON.parse(runTool("draft_reminders", { drafts: [{ invoice_id: "A1", subject: "Reminder: A1", body: b }] }, ctx))[0];

test("amount must match as a whole number, not as a substring", () => {
  assert.equal(amountMentioned("pay 1500 now", 500), false);
  assert.equal(amountMentioned("pay 5000 now", 500), false);
  assert.equal(amountMentioned("pay 500 now", 500), true);
  assert.equal(amountMentioned("pay 45,000 now", 45000), true);
  assert.equal(amountMentioned("pay Rs.45000.", 45000), true);
  assert.equal(amountMentioned("pay 45000.00 now", 45000), true);
  assert.equal(amountMentioned("pay 45000.50 now", 45000), false);
  assert.equal(amountMentioned("pay 1234.50 now", 1234.5), true);
});
test("basic validation rejects missing id, wrong amount and threats", () => {
  assert.deepEqual(basicErrors({ id: "A1", amount: 500 }, "Reminder A1", body()), []);
  assert.ok(basicErrors({ id: "A1", amount: 500 }, "Reminder", "Please pay 1500 for invoice A1, thank you very much indeed.").some((e) => /exact amount/.test(e)));
  assert.ok(basicErrors({ id: "A1", amount: 500 }, "Reminder A1", body("We will take legal action.")).some((e) => /threat/.test(e)));
});
test("draft with substring-only amount is rejected by the tool", () => {
  const r = draft(ctxOf([inv()]), "Dear Alpha, invoice A1 for INR 1500 is overdue. Please share a payment date soon. Regards, Priya");
  assert.equal(r.saved, false);
});
test("a payment link that differs from make_upi_link is rejected, the exact one is accepted", () => {
  const ctx = ctxOf([inv()], { upiId: "shop@upi" });
  const link = runTool("make_upi_link", { invoice_id: "A1" }, ctx);
  assert.match(link, /^upi:\/\/pay\?/);
  assert.equal(draft(ctx, body("Pay: upi://pay?pa=evil@upi&am=500")).saved, false);
  assert.equal(draft(ctxOf([inv()], { upiId: "shop@upi" }), body(`Pay: ${link}`)).saved, true);
});
test("late fee may only be mentioned when policy exists and the number matches", () => {
  assert.equal(draft(ctxOf([inv()]), body("A late fee of 99 applies.")).saved, false);
  const ctx = ctxOf([inv({ amount: 3000 })], { lateFeePercent: 2 });
  const fee = JSON.parse(runTool("calc_late_fee", { invoice_id: "A1" }, ctx)).late_fee; // 3000*2%*(10/30)=20
  assert.equal(fee, 20);
  const b = (f: string) => `Dear Alpha, invoice A1 for INR 3000 is overdue. A late fee of ${f} applies. Please share a payment date. Regards, Priya`;
  assert.equal(JSON.parse(runTool("draft_reminders", { drafts: [{ invoice_id: "A1", subject: "A1", body: b("55") }] }, ctx))[0].saved, false);
  assert.equal(JSON.parse(runTool("draft_reminders", { drafts: [{ invoice_id: "A1", subject: "A1", body: b("20") }] }, ctx))[0].saved, true);
});

test("convert_currency uses the live rate API and caches it", async () => {
  const real = globalThis.fetch; let calls = 0;
  globalThis.fetch = (async (url: any) => { calls++; assert.match(String(url), /api\.frankfurter\.dev\/v1\/latest\?base=USD&symbols=INR/); return new Response(JSON.stringify({ amount: 1, base: "USD", date: "2026-12-11", rates: { INR: 85 } }), { status: 200 }); }) as any;
  try {
    _clearFxCache();
    const ctx = ctxOf([inv({ id: "U1", amount: 1200, currency: "USD" })]);
    const out = JSON.parse(await runToolAsync("convert_currency", { invoice_id: "U1" }, ctx));
    assert.equal(out.inr_equivalent, 102000); assert.equal(out.rate_date, "2026-12-11");
    await runToolAsync("convert_currency", { invoice_id: "U1" }, ctx);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = real; }
});
test("convert_currency fails safe when the rate service is down", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error("network down"); }) as any;
  try {
    _clearFxCache();
    const out = await runToolAsync("convert_currency", { invoice_id: "U1" }, ctxOf([inv({ id: "U1", amount: 1200, currency: "USD" })]));
    assert.match(out, /^FX_RATE_UNAVAILABLE/); assert.match(out, /Do not mention an equivalent in INR/);
  } finally { globalThis.fetch = real; }
});
test("convert_currency does not call the API for INR invoices", async () => {
  const real = globalThis.fetch; let called = false;
  globalThis.fetch = (async () => { called = true; return new Response("{}"); }) as any;
  try { const out = await runToolAsync("convert_currency", { invoice_id: "A1" }, ctxOf([inv()])); assert.match(out, /already in INR/); assert.equal(called, false); }
  finally { globalThis.fetch = real; }
});

test("workspaces are isolated: paid status, history and reset do not leak between visitors", async () => {
  process.env.DATABASE_PATH = path.join(os.tmpdir(), `ip-test-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
  const db = await import("../src/lib/db");
  const A = "wsA-12345678", B = "wsB-12345678";
  const rows = [{ id: "X1", client: "C", email: "c@example.com", amount: 1000, currency: "INR", dueDate: "2020-01-01", status: "sent" }];
  const dr = [{ invoice_id: "X1", client: "C", email: "c@example.com", amount: 1000, currency: "INR", daysOverdue: 10, stage: "firm", subject: "X1", body: "Invoice X1 for 1000 is overdue, please pay soon. Thanks." }];
  const a = db.saveRun(A, rows, dr, []); db.saveRun(B, rows, [], []);

  db.updateInvoiceStatus(A, "X1", "paid");
  assert.equal(db.applyStoredInvoiceStatuses(A, [{ id: "X1", status: "sent" }])[0].status, "paid");
  assert.equal(db.applyStoredInvoiceStatuses(B, [{ id: "X1", status: "sent" }])[0].status, "sent");
  db.updateInvoiceStatus(A, "X1", "sent");

  assert.equal(db.getDraft(a.X1.id)!.invoice_id, "X1"); // prefix is stripped for callers
  assert.equal(db.validApproval(a.X1.id, "wrong"), false);
  assert.equal(db.validApproval(a.X1.id, a.X1.token), true);
  assert.equal(db.claimDraft(a.X1.id), true);
  assert.equal(db.claimDraft(a.X1.id), false); // second claim is rejected
  db.finishDraft(a.X1.id, "sent", "prov1");
  assert.equal(db.loadHistory(A).X1.count, 1);
  assert.deepEqual(db.loadHistory(B), {});

  db.resetDemoData(A);
  assert.deepEqual(db.loadHistory(A), {});
  assert.equal(db.invoiceExists(B, "X1"), true); // B untouched by A's reset
  assert.equal(db.invoiceExists(A, "X1"), false);
  assert.equal(db.invoiceExistsAny("X1"), true);
});

// ---- any-currency support: home currency, conversion in both directions, converted totals ----
import { summariseOverdue, _clearFxCache as clearFx2 } from "../src/lib/external";
const rateReply = (rates: Record<string, number>) => (async (url: any) => {
  const u = new URL(String(url)); const to = u.searchParams.get("symbols")!; const base = u.searchParams.get("base")!;
  const r = rates[`${base}>${to}`];
  if (!r) return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
  return new Response(JSON.stringify({ base, date: "2026-12-11", rates: { [to]: r } }));
}) as any;

test("convert_currency converts into the profile's home currency, not just INR", async () => {
  const real = globalThis.fetch; clearFx2();
  globalThis.fetch = rateReply({ "INR>USD": 0.012 });
  try {
    const ctx = ctxOf([inv({ id: "R1", amount: 100000, currency: "INR" })], { homeCurrency: "USD" });
    const out = JSON.parse(await runToolAsync("convert_currency", { invoice_id: "R1" }, ctx));
    assert.equal(out.to, "USD"); assert.equal(out.home_equivalent, 1200); assert.equal(out.usd_equivalent, 1200);
    const same = await runToolAsync("convert_currency", { invoice_id: "R1" }, ctxOf([inv({ id: "R1", currency: "USD" })], { homeCurrency: "USD" }));
    assert.match(same, /already in USD/);
  } finally { globalThis.fetch = real; clearFx2(); }
});
test("overdue totals stay per currency and are also converted into the home currency", async () => {
  const real = globalThis.fetch; clearFx2();
  globalThis.fetch = rateReply({ "USD>INR": 85, "EUR>INR": 90 });
  try {
    const s = await summariseOverdue([
      inv({ id: "a", amount: 1000, currency: "USD" }), inv({ id: "b", amount: 500, currency: "EUR" }),
      inv({ id: "c", amount: 10000, currency: "INR" }), inv({ id: "d", amount: 777, currency: "USD", status: "paid" }),
      inv({ id: "e", amount: 999, currency: "USD", daysOverdue: 0 }),
    ] as any, "INR");
    assert.deepEqual(s.byCurrency, { USD: 1000, EUR: 500, INR: 10000 });
    assert.equal(s.total, 85000 + 45000 + 10000); assert.deepEqual(s.missing, []);
  } finally { globalThis.fetch = real; clearFx2(); }
});
test("a currency with no ECB rate is reported and left out of the total, never guessed", async () => {
  const real = globalThis.fetch; clearFx2();
  globalThis.fetch = rateReply({ "USD>INR": 85 });
  try {
    const s = await summariseOverdue([inv({ id: "a", amount: 100, currency: "USD" }), inv({ id: "b", amount: 5000, currency: "AED" })] as any, "INR");
    assert.deepEqual(s.missing, ["AED"]); assert.equal(s.total, 8500); assert.equal(s.byCurrency.AED, 5000);
  } finally { globalThis.fetch = real; clearFx2(); }
});
test("a sheet already in the home currency needs no rate lookup", async () => {
  const real = globalThis.fetch; let called = false; globalThis.fetch = (async () => { called = true; return new Response("{}"); }) as any;
  try { const s = await summariseOverdue([inv({ amount: 250, currency: "USD" })] as any, "USD"); assert.equal(s.total, 250); assert.equal(called, false); }
  finally { globalThis.fetch = real; }
});
