// Integration test of the real /api/run route + SQLite checkpoints, with a mock model.
// RUN_BUDGET_MS=1 forces every request to stop after ONE batch, so a 30-invoice sheet needs many resumed requests.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { clock, startMock } from "./mockLlm";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-"));
process.env.DATABASE_PATH = path.join(dir, "t.sqlite");
process.env.LLM_API_KEY = "test"; process.env.LLM_MODEL = "m1"; process.env.LLM_FALLBACK_MODEL = "";
process.env.RUN_BUDGET_MS = "1"; process.env.BATCH_SIZE = "4";

import { POST } from "../src/app/api/run/route";
import { createJob, lockJob, finishJob, getJob, validApproval, resetDemoData } from "../src/lib/db";

let mock: Awaited<ReturnType<typeof startMock>>;
after(async () => { await mock?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const TODAY = "2026-12-12";
const csv = (n: number) => "invoice_id,client,email,amount,currency,due_date,status\n" + Array.from({ length: n }, (_, i) => `INV-${i + 1},Client ${i + 1},c${i + 1}@x.example,${100 + i * 5},USD,2026-11-${String((i % 20) + 1).padStart(2, "0")},sent`).join("\n");
const profile = { business: "Aster", upiId: "", lateFeePercent: 0, signature: "Accounts Team", equivalentCurrency: "" };

async function call(ws: string, body: object) {
  const res = await POST(new Request("http://x/api/run", { method: "POST", headers: { "x-workspace-id": ws, "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  if (!res.ok) return { status: res.status, error: (await res.json()).error as string };
  const events = (await res.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { status: 200, events, result: events.find((e: any) => e.type === "result")?.data, jobId: events.find((e: any) => e.type === "job")?.data.jobId as string };
}

test("a 30-invoice sheet finishes across resumed requests, each saving a checkpoint, with no redone work", async () => {
  clock.t = 0; mock = await startMock(); process.env.LLM_BASE_URL = mock.url;
  const ws = "ws-resume-0001"; const sheet = csv(30);
  const first: any = await call(ws, { request: "Chase everything overdue", csv: sheet, profile, today: TODAY });
  assert.equal(first.result.status, "partial"); assert.equal(first.result.drafted, 4); assert.equal(first.result.remaining, 26);
  const firstTokens = first.result.drafts.map((d: any) => [d.draft_id, d.approval_token]);

  let last = first.result; let requests = 1;
  while (last.status === "partial" && requests < 30) {
    const r: any = await call(ws, { csv: sheet, job_id: first.jobId });
    assert.equal(r.status, 200); assert.equal(r.jobId, first.jobId); last = r.result; requests++;
    assert.ok(last.drafted > 0 && last.drafts.length === last.drafted);
  }
  assert.equal(last.status, "complete"); assert.equal(last.drafts.length, 30); assert.equal(requests, 8);
  assert.ok(Object.values(mock.stats.draftsWritten).every((c) => c === 1), "each invoice was drafted by the model exactly once");
  assert.equal(mock.stats.plans, 1, "the plan was not regenerated on resume");
  assert.equal(getJob(ws, first.jobId)!.status, "complete");
  // Only the latest approval tokens are valid; earlier pending ones were superseded (no duplicate cards).
  assert.ok(last.drafts.every((d: any) => validApproval(d.draft_id, d.approval_token)));
  assert.equal(firstTokens.every(([id, tok]: string[]) => validApproval(id, tok)), false);
});

test("resuming with a different sheet, an unknown job, or another workspace is refused", async () => {
  const ws = "ws-guard-00001";
  const a: any = await call(ws, { request: "Chase everything overdue", csv: csv(10), profile, today: TODAY });
  assert.equal(a.status, 200);
  assert.equal((await call(ws, { csv: csv(11), job_id: a.jobId })).status, 409);
  assert.equal((await call(ws, { csv: csv(10), job_id: "00000000-0000-0000-0000-000000000000" })).status, 404);
  assert.equal((await call("ws-someone-else", { csv: csv(10), job_id: a.jobId })).status, 404);
});

test("a job that is already running cannot be resumed twice at once, and the lock expires after finish", () => {
  const id = createJob("ws-lock-000001", { request: "x", language: "English", today: TODAY, profile, sheetHash: "h", total: 1 });
  assert.equal(lockJob(id), false);
  finishJob(id, "partial");
  assert.equal(lockJob(id), true);
  assert.equal(lockJob(id), false);
});

test("a model outage mid-job returns partial with the saved drafts, and the job is resumable", async () => {
  clock.t = 0; mock.opts.down = false; Object.keys(mock.stats.draftsWritten).forEach((k) => delete mock.stats.draftsWritten[k]);
  const ws = "ws-outage-0001"; const sheet = csv(12);
  const a: any = await call(ws, { request: "Chase everything overdue", csv: sheet, profile, today: TODAY });
  assert.equal(a.result.drafted, 4);
  mock.opts.down = true;
  const b: any = await call(ws, { csv: sheet, job_id: a.jobId });
  assert.equal(b.result.modelDown, true); assert.equal(b.result.drafted, 4); assert.equal(b.result.status, "partial");
  mock.opts.down = false;
  let last = b.result; let n = 0;
  while (last.status === "partial" && n++ < 10) last = ((await call(ws, { csv: sheet, job_id: a.jobId })) as any).result;
  assert.equal(last.status, "complete"); assert.equal(last.drafts.length, 12);
});

test("reset clears jobs and checkpoints for that workspace only", async () => {
  const ws = "ws-reset-00001";
  const a: any = await call(ws, { request: "Chase everything overdue", csv: csv(5), profile, today: TODAY });
  const keep: any = await call("ws-keep-000001", { request: "Chase everything overdue", csv: csv(5), profile, today: TODAY });
  resetDemoData(ws);
  assert.equal(getJob(ws, a.jobId), undefined);
  assert.ok(getJob("ws-keep-000001", keep.jobId));
});
