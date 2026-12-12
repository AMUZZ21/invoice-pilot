export type Msg = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
};

// Groq retired llama-3.3-70b-versatile for free accounts on 16 Aug 2026, so the default is gpt-oss.
// Models are tried in order if one is retired/unavailable. Any OpenAI-compatible provider works.
const models = (): string[] => {
  const primary = process.env.LLM_MODEL || "openai/gpt-oss-120b";
  const fallbacks = (process.env.LLM_FALLBACK_MODEL ?? "openai/gpt-oss-20b").split(",").map((s) => s.trim()).filter(Boolean);
  return Array.from(new Set([primary, ...fallbacks]));
};

// Thrown when every configured model is rate-limited. retry() waits retryAfterMs before trying again.
export class RateLimited extends Error {
  constructor(message: string, public retryAfterMs: number) { super(message); }
}
const scrub = (s: string) => s.replace(/org_\w+/g, "org_...");
// Providers say how long to wait, either in a header or in the message ("try again in 13.065s", "1m2.5s", "420ms").
function waitFrom(res: Response, text: string): number {
  const h = Number(res.headers.get("retry-after"));
  if (h > 0) return h * 1000;
  const m = text.match(/try again in (?:(\d+)m)?([\d.]+)(ms|s)/i);
  if (m) return Math.ceil((Number(m[1] ?? 0) * 60_000) + Number(m[2]) * (m[3].toLowerCase() === "ms" ? 1 : 1000));
  return 5000;
}

async function call(model: string, messages: Msg[], opts: { tools?: unknown[]; json?: boolean }) {
  const base = process.env.LLM_BASE_URL ?? "https://api.groq.com/openai/v1";
  // gpt-oss on Groq is a reasoning model; "low" effort spends far fewer tokens, which matters on the free per-minute limit.
  const effort = process.env.LLM_REASONING_EFFORT ?? (base.includes("groq.com") && /gpt-oss/i.test(model) ? "low" : "");
  return fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.LLM_API_KEY}` },
    body: JSON.stringify({
      model, messages, temperature: 0.2,
      ...(opts.tools ? { tools: opts.tools, tool_choice: "auto" } : {}),
      ...(opts.json ? { response_format: { type: "json_object" } } : {}),
      ...(effort ? { reasoning_effort: effort } : {}),
    }),
    signal: AbortSignal.timeout(45_000),
  });
}

export async function chat(messages: Msg[], opts: { tools?: unknown[]; json?: boolean } = {}): Promise<Msg> {
  if (!process.env.LLM_API_KEY) throw new Error("LLM_API_KEY is not set on the server.");
  let lastErr = "";
  let limitedFor = Infinity; // soonest time any rate-limited model becomes available again
  for (const model of models()) {
    let res = await call(model, messages, opts);
    if (!res.ok && opts.json && res.status === 400) res = await call(model, messages, { ...opts, json: false }); // model without JSON mode
    if (res.ok) return (await res.json()).choices[0].message as Msg;
    const text = (await res.text()).slice(0, 300);
    lastErr = scrub(`Model error ${res.status} (${model}): ${text}`);
    // Rate limit on this model: try the next model (it has its own quota) instead of giving up.
    if (res.status === 429) { limitedFor = Math.min(limitedFor, waitFrom(res, text)); continue; }
    const modelGone = (res.status === 400 || res.status === 404) && /model|decommission|not found|does not exist|deprecat/i.test(text);
    if (!modelGone) throw new Error(lastErr); // rate limit / server error: let retry() handle it
  }
  if (limitedFor !== Infinity) throw new RateLimited("The free AI model is rate-limited right now (per-minute token limit).", limitedFor);
  throw new Error(lastErr || "No model available");
}

/** Injectable so tests can run instantly. */
export const sleeper = { sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };

/**
 * Retry with rate-limit awareness. A 429 waits for the provider's own "try again in Ns" (plus jitter) instead of a
 * fixed short backoff, up to `maxWaitMs` per wait. Other errors use exponential backoff. `onWait` lets the caller
 * show "waiting 14s for the rate limit" in the progress list instead of looking frozen.
 */
export async function retry<T>(fn: () => Promise<T>, opts: { times?: number; maxWaitMs?: number; onWait?: (ms: number, why: string) => void } | number = {}): Promise<T> {
  const o = typeof opts === "number" ? { times: opts } : opts;
  const times = o.times ?? 5; const maxWait = o.maxWaitMs ?? 65_000;
  let last: unknown;
  for (let i = 0; i <= times; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      if (i === times) break;
      const limited = e instanceof RateLimited;
      const ms = limited ? Math.min(e.retryAfterMs + 400 + Math.floor(Math.random() * 600), maxWait) : Math.min(700 * 2 ** i, 8_000);
      o.onWait?.(ms, limited ? "rate limit" : "temporary error");
      await sleeper.sleep(ms);
    }
  }
  throw last;
}
