import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chat, retry, RateLimited, sleeper } from "../src/lib/llm";
import { clock, startMock } from "./mockLlm";

process.env.LLM_API_KEY = "test"; process.env.LLM_MODEL = "m1"; process.env.LLM_FALLBACK_MODEL = "";
const waits: number[] = [];
sleeper.sleep = async (ms: number) => { waits.push(ms); };
let mock: Awaited<ReturnType<typeof startMock>> | undefined;
after(async () => { await mock?.close(); });

test("retry waits as long as the provider asks (no 20 second cap) and then succeeds", async () => {
  waits.length = 0; let n = 0;
  const out = await retry(async () => { if (n++ < 2) throw new RateLimited("limited", 30_000); return "ok"; });
  assert.equal(out, "ok"); assert.equal(waits.length, 2);
  for (const w of waits) assert.ok(w >= 30_400 && w <= 31_100, `waited ${w}ms`);
});

test("retry reports each wait to the caller so the UI can show it", async () => {
  waits.length = 0; const seen: string[] = []; let n = 0;
  await retry(async () => { if (n++ < 1) throw new RateLimited("limited", 2_000); return 1; }, { onWait: (ms, why) => seen.push(why) });
  assert.deepEqual(seen, ["rate limit"]);
});

test("other errors back off exponentially, then give up after the configured tries", async () => {
  waits.length = 0;
  await assert.rejects(retry(async () => { throw new Error("boom"); }, { times: 3 }), /boom/);
  assert.deepEqual(waits, [700, 1400, 2800]);
});

test("chat turns a 429 into RateLimited using the retry-after header", async () => {
  clock.t = 0; mock = await startMock({ alwaysLimit: true }); process.env.LLM_BASE_URL = mock.url;
  await assert.rejects(chat([{ role: "user", content: "hi" }]), (e: any) => e instanceof RateLimited && e.retryAfterMs === 7000);
});
