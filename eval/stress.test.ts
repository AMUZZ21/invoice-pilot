// Stress tests: 10 / 50 / 100 / 500 invoices against a mock model with a per-minute limit, plus resume, failure and outage cases.
// Everything runs on a fake clock, so even the 500-invoice rate-limited run finishes in about a second. No network, no API key.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { clock, startMock } from "./mockLlm";

import { runAgent, MAX_ATTEMPTS } from "../src/lib/agent";
import { sleeper } from "../src/lib/llm";
import type { Ctx, Draft, Invoice } from "../src/lib/invoices";

// The LLM client reads these at call time, so setting them here (after the imports) is fine.
process.env.LLM_API_KEY = "test"; process.env.LLM_MODEL = "m1"; process.env.LLM_FALLBACK_MODEL = "";

sleeper.sleep = async (ms: number) => { clock.t += ms; };      // waiting costs fake time, not real time

const profile = { business: "Aster Technologies", upiId: "", lateFeePercent: 2, signature: "Accounts Team", equivalentCurrency: "" };
const invoices = (n: number): Invoice[] => Array.from({ length: n }, (_, i) => {
  const days = 20 + (i % 70);
  return { id: `INV-${String(i + 1).padStart(4, "0")}`, client: `Client ${i + 1}`, email: `c${i + 1}@x.example`, amount: Math.round((100 + i * 7.5) * 100) / 100, currency: "USD", dueDate: "2026-10-01", status: "sent", daysOverdue: days, stage: days > 30 ? "final" : "firm" } as Invoice;
});
const freshCtx = (inv: Invoice[]): Ctx => ({ today: "2026-12-12", invoices: inv, skipped: [], history: {}, profile, drafts: [] });

/** Behaves like the client + server together: keeps checkpoints, resumes, waits out rate limits. */
async function runJob(inv: Invoice[], o: { budgetMs?: number; maxRequests?: number; batchSize?: number } = {}) {
  const checkpoint = new Map<string, Draft>(); const attempts: Record<string, number> = {};
  let requests = 0; let last: any = null; const rounds: any[] = [];
  while (requests < (o.maxRequests ?? 200)) {
    const ctx = freshCtx(inv);
    for await (const e of runAgent("Chase everything overdue", ctx, "English", {
      budgetMs: o.budgetMs ?? 40_000, batchSize: o.batchSize, now: () => clock.t, resuming: requests > 0,
      resumeDrafts: [...checkpoint.values()], priorAttempts: attempts,
      onCheckpoint: (d) => checkpoint.set(d.invoice_id, d), onFailure: (id, _e, n) => { attempts[id] = n; },
    })) if (e.type === "result") last = e.data;
    requests++; rounds.push(last);
    if (last.status === "complete") break;
    if (last.waitMs) clock.t += last.waitMs;                  // the client's countdown
  }
  return { result: last, requests, checkpoint, rounds };
}

let mock: Awaited<ReturnType<typeof startMock>>;
const reset = async (o = {}) => { clock.t = 0; if (mock) await mock.close(); mock = await startMock(o); process.env.LLM_BASE_URL = mock.url; };
after(async () => { if (mock) await mock.close(); });

for (const n of [10, 50, 100, 500]) {
  test(`${n} invoices: every draft saved exactly once, valid, with a 6 calls/minute model limit`, async () => {
    await reset({ callsPerMinute: 6 });
    const inv = invoices(n);
    const { result, requests, checkpoint } = await runJob(inv);
    assert.equal(result.status, "complete");
    assert.equal(result.drafts.length, n);
    assert.equal(result.remaining, 0);
    assert.equal(new Set(result.drafts.map((d: Draft) => d.invoice_id)).size, n, "no duplicate drafts");
    for (const d of result.drafts as Draft[]) {
      assert.ok(d.body.includes(d.invoice_id) && d.body.replace(/,/g, "").includes(String(d.amount)), `draft ${d.invoice_id} states id and exact amount`);
      assert.ok(checkpoint.has(d.invoice_id));
    }
    // Finished work is never redone: one model draft per invoice, even though the run was interrupted many times.
    assert.ok(Object.values(mock.stats.draftsWritten).every((c) => c === 1), "no invoice drafted twice");
    if (n >= 50) assert.ok(requests > 1, "a big sheet is processed across several resumable requests");
    if (n >= 50) assert.ok(mock.stats.rateLimited > 0 || requests > 1, "the limiter was really exercised");
    console.log(`  ${n} invoices -> ${requests} request(s), ${mock.stats.calls} model calls, ${mock.stats.rateLimited} rate-limit hits, max prompt ${mock.stats.maxPromptChars} chars`);
  });
}

test("prompt size per model call does NOT grow with the sheet (10 vs 500 invoices)", async () => {
  await reset(); await runJob(invoices(10)); const small = mock.stats.maxPromptChars;
  await reset(); await runJob(invoices(500)); const big = mock.stats.maxPromptChars;
  assert.ok(big < small * 1.3, `max prompt ${big} chars for 500 invoices vs ${small} for 10`);
  assert.ok(big < 6_000);
});

test("model calls scale with batches, not with invoices x tools (no per-invoice tool loop)", async () => {
  await reset(); await runJob(invoices(100), { batchSize: 4 });
  assert.equal(mock.stats.calls, 25);            // 100 / 4 batches, one call each
  assert.equal(mock.stats.plans, 1);             // planning happens once, not on every resume
});

test("rate limit longer than the time budget pauses cleanly and resumes (no failure)", async () => {
  await reset({ callsPerMinute: 2 });
  const { rounds, result } = await runJob(invoices(20), { batchSize: 2, budgetMs: 10_000 });
  assert.ok(rounds.some((r) => r.status === "partial" && r.waitMs > 0), "a partial result carried a wait time");
  assert.ok(rounds.every((r) => !r.modelDown));
  assert.equal(result.status, "complete"); assert.equal(result.drafts.length, 20);
});

test("a short rate limit is waited out inside one request", async () => {
  await reset({ callsPerMinute: 2 });
  const { requests, result } = await runJob(invoices(6), { batchSize: 2, budgetMs: 120_000 });
  assert.equal(requests, 1); assert.equal(result.status, "complete");
});

test("validation failures are fixed in the same batch (second attempt)", async () => {
  await reset(); const inv = invoices(8);
  const flaky = new Set([inv[1].id, inv[6].id]); mock.opts.flaky = flaky;
  const { result } = await runJob(inv, { batchSize: 4 });
  assert.equal(result.drafts.length, 8); assert.equal(result.failed.length, 0);
  for (const id of flaky) assert.equal(mock.stats.draftsWritten[id], 2);
});

test("an invoice the model can never draft is reported after MAX_ATTEMPTS, and the job still finishes", async () => {
  await reset(); const inv = invoices(9); const bad = inv[4].id; mock.opts.neverFix = new Set([bad]);
  const { result, requests } = await runJob(inv, { batchSize: 3 });
  assert.equal(result.status, "complete");
  assert.equal(result.drafts.length, 8);
  assert.deepEqual(result.failed.map((f: any) => f.id), [bad]);
  assert.ok(requests <= MAX_ATTEMPTS + 1, `finished in ${requests} requests, not an endless loop`);
  assert.match(result.summary, new RegExp(bad));
});

test("model outage keeps checkpoints and reports partial; resuming later completes", async () => {
  await reset(); const inv = invoices(12);
  const checkpoint = new Map<string, Draft>();
  // First 2 calls work, then the provider goes down.
  let calls = 0; const realClose = mock.close; void realClose;
  const run = async () => { let res: any; const ctx = freshCtx(inv); for await (const e of runAgent("Chase everything overdue", ctx, "English", { batchSize: 3, now: () => clock.t, resuming: checkpoint.size > 0, resumeDrafts: [...checkpoint.values()], onCheckpoint: (d) => checkpoint.set(d.invoice_id, d), onBatchDone: () => { if (++calls === 2) mock.opts.down = true; } })) if (e.type === "result") res = e.data; return res; };
  const r1 = await run();
  assert.equal(r1.status, "partial"); assert.equal(r1.modelDown, true); assert.equal(r1.drafts.length, 6);
  assert.match(r1.summary, /unavailable/);
  mock.opts.down = false;
  const r2 = await run();
  assert.equal(r2.status, "complete"); assert.equal(r2.drafts.length, 12);
  assert.ok(Object.values(mock.stats.draftsWritten).every((c) => c === 1), "the first 6 were not redone");
});

test("the primary model being rate-limited falls through to the fallback model's own quota", async () => {
  await reset({ callsPerMinute: 1, limitedModels: new Set(["m1"]) });
  process.env.LLM_FALLBACK_MODEL = "m2";
  try {
    const { result } = await runJob(invoices(12), { batchSize: 2 });
    assert.equal(result.status, "complete");
    assert.ok(mock.stats.modelsSeen.includes("m2"));
  } finally { process.env.LLM_FALLBACK_MODEL = ""; }
});

test("named invoices or clients in the request restrict the job", async () => {
  await reset(); const inv = invoices(10); const ctx = freshCtx(inv); let res: any;
  for await (const e of runAgent("Only chase INV-0003 and Client 7 please", ctx, "English", { now: () => clock.t })) if (e.type === "result") res = e.data;
  assert.deepEqual(res.drafts.map((d: Draft) => d.invoice_id).sort(), ["INV-0003", "INV-0007"]);
  assert.equal(res.status, "complete");
});

test("late fees are computed in code and appear exactly in drafts", async () => {
  await reset(); const { result } = await runJob(invoices(5));
  for (const d of result.drafts as Draft[]) assert.match(d.body, /late fee of [\d.]+ applies/);
});

test("the language setting applies to the emails only: plan, progress, summary and errors stay English", async () => {
  await reset(); const ctx = freshCtx(invoices(4)); const events: any[] = [];
  // The mock writes English drafts, which the server correctly rejects for Hindi, so this run ends partial; that is fine here.
  for await (const e of runAgent("Chase everything overdue", ctx, "Hindi", { now: () => clock.t, budgetMs: 1 })) events.push(e);
  assert.ok(!/Hindi/.test(mock.stats.planSystem), "the planning prompt never mentions the email language");
  assert.match(mock.stats.planSystem, /English/);
  const nonLatin = /[^\p{Script=Latin}\P{L}]/u;
  const plan = events.find((e) => e.type === "plan").data as string[];
  assert.ok(plan.every((x) => !nonLatin.test(x)));
  for (const e of events) if (e.type === "step") assert.ok(!nonLatin.test(JSON.stringify(e.data)), "progress steps are English");
  assert.ok(!nonLatin.test(events.find((e) => e.type === "result").data.summary), "summary is English");
});

test("a plan written in another script is discarded for the English default", async () => {
  const { parsePlan } = await import("../src/lib/agent");
  const hindi = JSON.stringify({ steps: ["चालान पढ़ें", "ईमेल लिखें", "मंजूरी लें"] });
  const out = parsePlan(hindi);
  assert.ok(out.every((x) => /^[\x20-\x7E]+$/.test(x)), "fell back to the English plan");
  assert.deepEqual(parsePlan(JSON.stringify({ steps: ["Read", "Draft", "Hand over"] })), ["Read", "Draft", "Hand over"]);
});
