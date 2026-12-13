// Request-scope tests: how a free-text request narrows the job. No network, no API key.
// Regression guard for the bug where "except X" or "skip INV-1" drafted ONLY that client/invoice,
// and "only invoices over $5,000" or a partial name silently chased everyone.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { clock, startMock } from "./mockLlm";
import { runAgent } from "../src/lib/agent";
import { parseScope } from "../src/lib/scope";
import type { Ctx, Invoice } from "../src/lib/invoices";

process.env.LLM_API_KEY = "test"; process.env.LLM_MODEL = "m1"; process.env.LLM_FALLBACK_MODEL = "";

const mk = (id: string, client: string, amount: number, days: number, currency = "USD"): Invoice =>
  ({ id, client, email: `${id.toLowerCase()}@x.example`, amount, currency, dueDate: "2024-01-01", status: "sent", daysOverdue: days, stage: days > 30 ? "final" : "firm" } as Invoice);
const eligible = [
  mk("INV-1", "Foxglove Foods Ltd.", 551, 1036), mk("INV-2", "Redwood Print Shop", 2439, 859), mk("INV-3", "Redwood Print Shop", 8888, 871),
  mk("INV-4", "Oakmont Fitness LLC", 10046, 1001), mk("INV-5", "Granite Dental Group", 1058, 897), mk("INV-6", "Summit Consulting", 2685, 12), mk("INV-7", "Summit Partners", 300, 40),
];
const all = [...eligible, mk("INV-8", "Paid Co", 100, 0)];
const ids = (r: string) => { const s = parseScope(r, eligible, all); return s.problems.length ? ["STOP"] : s.targets.map((i) => i.id); };

test("no restriction: everything eligible", () => assert.deepEqual(ids("Chase everything overdue"), eligible.map((i) => i.id)));
test("partial client name narrows to that client", () => assert.deepEqual(ids("Only chase Foxglove"), ["INV-1"]));
test("'except <client>' excludes it (never inverts to only it)", () => assert.deepEqual(ids("Chase everything except Redwood Print Shop"), ["INV-1", "INV-4", "INV-5", "INV-6", "INV-7"]));
test("'but <client>' and 'don't chase <client>' exclude it", () => {
  assert.ok(!ids("Chase everyone but Redwood, in Hindi").includes("INV-2"));
  assert.ok(!ids("Don't chase Oakmont").includes("INV-4"));
});
test("'skip <invoice id>' excludes it (never inverts to only it)", () => assert.deepEqual(ids("skip INV-4"), ["INV-1", "INV-2", "INV-3", "INV-5", "INV-6", "INV-7"]));
test("invoice id inclusion is exact (INV-1 does not match INV-10 style ids)", () => assert.deepEqual(ids("only INV-1"), ["INV-1"]));
test("positive then negative in one request", () => assert.deepEqual(ids("Chase Redwood, not INV-3"), ["INV-2"]));
test("amount: over / under / between / k suffix", () => {
  assert.deepEqual(ids("only invoices over $5,000"), ["INV-3", "INV-4"]);
  assert.deepEqual(ids("only invoices under 1k"), ["INV-1", "INV-7"]);
  assert.deepEqual(ids("invoices between 500 and 3000"), ["INV-1", "INV-2", "INV-5", "INV-6"]);
});
test("amount bounds are strict for 'over' and inclusive for 'at least'", () => {
  assert.deepEqual(ids("over 551"), ["INV-2", "INV-3", "INV-4", "INV-5", "INV-6"]);
  assert.ok(ids("at least 551").includes("INV-1"));
});
test("negated amount filter flips: 'all except those over 5k' keeps the small ones", () => assert.deepEqual(ids("Chase all except those over 5k"), ["INV-1", "INV-2", "INV-5", "INV-6", "INV-7"]));
test("age filters need an age context", () => {
  assert.deepEqual(ids("only those more than 900 days overdue"), ["INV-1", "INV-4"]);
  assert.deepEqual(ids("overdue by more than 30 days"), ["INV-1", "INV-2", "INV-3", "INV-4", "INV-5", "INV-7"], "INV-6 is only 12 days late");
  assert.deepEqual(ids("only invoices less than 30 days overdue"), ["INV-6"]);
  assert.deepEqual(ids("chase everything overdue and ask them to pay within 7 days"), eligible.map((i) => i.id), "'pay within 7 days' is a request to the client, not a filter");
  assert.deepEqual(ids("give them at least 7 days to respond"), eligible.map((i) => i.id));
  assert.deepEqual(ids("remind with at least 2 reminders"), eligible.map((i) => i.id), "counts are not amounts");
});
test("top N largest and N oldest", () => {
  assert.deepEqual(ids("chase the top 2 largest").sort(), ["INV-3", "INV-4"]);
  assert.deepEqual(ids("3 oldest").sort(), ["INV-1", "INV-4", "INV-5"]);
});
test("a mistyped client name STOPS with a suggestion instead of chasing everyone", () => {
  const s = parseScope("Only chase Foxglov", eligible, all);
  assert.equal(s.targets.length, 0);
  assert.match(s.problems[0], /couldn't match "Foxglov".*Foxglove Foods Ltd\./);
});
test("an unknown invoice id STOPS", () => {
  const s = parseScope("Only INV-999", eligible, all);
  assert.equal(s.targets.length, 0); assert.match(s.problems[0], /INV-999 is not in the sheet/);
});
test("an ambiguous first word asks for the full name", () => {
  const s = parseScope("chase Summit", eligible, all);
  assert.equal(s.targets.length, 0); assert.match(s.problems[0], /Summit Consulting or Summit Partners/);
  assert.deepEqual(ids("chase Summit Consulting"), ["INV-6"]);
});
test("naming a client or invoice that is not chaseable explains why instead of widening", () => {
  const c = parseScope("Only chase Paid Co", eligible, all);
  assert.equal(c.targets.length, 0); assert.match(c.problems[0], /no chaseable invoices for: Paid Co/);
  const i = parseScope("Only INV-8", eligible, all);
  assert.equal(i.targets.length, 0); assert.match(i.problems[0], /named but not chaseable: INV-8/);
});
test("a filter that matches nothing stops cleanly and says how many are eligible", () => {
  const s = parseScope("only invoices over 100000", eligible, all);
  assert.equal(s.targets.length, 0); assert.match(s.problems[0], /7 invoice\(s\) are eligible/);
});
test("tone, language and approval wording never act as filters", () => {
  for (const r of ["Be friendly for new ones and firm for old ones", "Write in Hindi", "Only Hindi please", "Chase overdue invoices, but don't send anything without my approval"])
    assert.deepEqual(ids(r), eligible.map((i) => i.id), r);
});

// ---- Agent level: the scope really limits what the model is asked to draft ----
let mock: Awaited<ReturnType<typeof startMock>>;
after(async () => { if (mock) await mock.close(); });
const profile = { business: "Aster", upiId: "", lateFeePercent: 0, signature: "Accounts Team", equivalentCurrency: "" };
const run = async (request: string) => {
  clock.t = 0; if (mock) await mock.close(); mock = await startMock(); process.env.LLM_BASE_URL = mock.url;
  const ctx: Ctx = { today: "2026-12-12", invoices: all, skipped: [], history: {}, profile, drafts: [] };
  let result: any; const steps: any[] = [];
  for await (const e of runAgent(request, ctx, "English", { now: () => clock.t })) { if (e.type === "result") result = e.data; if (e.type === "step") steps.push(e.data); }
  return { result, steps };
};

test("agent: 'everything except Redwood' drafts exactly the other clients and shows the interpretation", async () => {
  const { result, steps } = await run("Chase everything except Redwood Print Shop");
  assert.deepEqual(result.drafts.map((d: any) => d.invoice_id).sort(), ["INV-1", "INV-4", "INV-5", "INV-6", "INV-7"]);
  assert.ok(steps.some((s) => s.tool === "scope_request" && /excluding Redwood Print Shop/.test(s.summary)));
  assert.match(result.summary, /Applied your request: excluding Redwood Print Shop/);
});
test("agent: a name it cannot match makes NO model draft call and drafts nothing", async () => {
  const { result } = await run("Only chase Foxglov");
  assert.equal(result.drafts.length, 0); assert.equal(mock.stats.calls, 0);
  assert.match(result.summary, /couldn't match "Foxglov"/); assert.match(result.summary, /Nothing has been sent/);
});

test("exclusions worded around the name never invert", () => {
  for (const r of ["leave Oakmont alone", "Leave Oakmont Fitness out", "Oakmont can wait", "hold off on Oakmont", "leave out Oakmont", "no reminder for Oakmont"]) {
    const got = ids(r);
    assert.ok(!got.includes("INV-4") && got.length === eligible.length - 1, r);
  }
});
test("number words work in age filters", () => assert.deepEqual(ids("anything older than two months"), ids("anything older than 2 months")));
test("vague size asks instead of chasing everyone", () => {
  assert.deepEqual(ids("just the big ones"), ["STOP"]);
  assert.equal(ids("Friendly for new ones, firm for old ones").length, eligible.length);
});
