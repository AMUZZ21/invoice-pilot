// A tiny OpenAI-compatible server for tests. It enforces a per-minute call limit on a FAKE clock (so a 500-invoice
// rate-limited run takes milliseconds), and can be told to write bad drafts, never fix them, or go down entirely.
import http from "node:http";
import type { AddressInfo } from "node:net";

export const clock = { t: 0 };
export type MockOpts = { alwaysLimit?: boolean; callsPerMinute?: number; flaky?: Set<string>; neverFix?: Set<string>; down?: boolean; latencyMs?: number; limitedModels?: Set<string> };
export type MockStats = { planSystem: string; calls: number; plans: number; rateLimited: number; maxPromptChars: number; draftsWritten: Record<string, number>; modelsSeen: string[] };

export async function startMock(o: MockOpts = {}) {
  const stats: MockStats = { planSystem: "", calls: 0, plans: 0, rateLimited: 0, maxPromptChars: 0, draftsWritten: {}, modelsSeen: [] };
  const window: number[] = [];
  const seen: Record<string, number> = {};
  const opts = { ...o };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const model: string = body.model;
      stats.modelsSeen.push(model);
      const send = (status: number, payload: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(payload)); };
      if (opts.alwaysLimit) return send(429, { error: { message: "Rate limit reached. Please try again in 7s." } }, { "retry-after": "7" });
      if (opts.down) return send(500, { error: { message: "upstream exploded" } });
      if (body.response_format) { stats.plans++; stats.planSystem = String(body.messages?.[0]?.content ?? ""); return send(200, { choices: [{ message: { role: "assistant", content: JSON.stringify({ steps: ["Read sheet", "Compute", "Draft", "Hand over"] }) } }] }); }
      // Rate limit: at most N draft calls per rolling 60s of the fake clock, per model.
      const limit = opts.callsPerMinute; const limitedHere = !opts.limitedModels || opts.limitedModels.has(model);
      if (limit && limitedHere) {
        while (window.length && clock.t - window[0] >= 60_000) window.shift();
        if (window.length >= limit) { stats.rateLimited++; const wait = Math.ceil((60_000 - (clock.t - window[0])) / 1000); return send(429, { error: { message: `Rate limit reached. Please try again in ${wait}s.` } }, { "retry-after": String(wait) }); }
        window.push(clock.t);
      }
      stats.calls++; clock.t += opts.latencyMs ?? 800;
      const messages: any[] = body.messages;
      stats.maxPromptChars = Math.max(stats.maxPromptChars, JSON.stringify(messages).length);
      const first = messages.find((m) => m.role === "user" && String(m.content).includes("Invoices in this batch:"));
      const facts: any[] = JSON.parse(String(first.content).split("Invoices in this batch:\n")[1]);
      // After a validation failure the model is only asked to redo the failed ones.
      const lastTool = [...messages].reverse().find((m) => m.role === "tool");
      let ids = facts.map((f) => f.invoice_id);
      if (lastTool) { try { const failed = (JSON.parse(lastTool.content) as any[]).filter((r) => !r.saved).map((r) => r.invoice_id); if (failed.length) ids = failed; } catch {} }
      const drafts = facts.filter((f) => ids.includes(f.invoice_id)).map((f) => {
        const n = (seen[f.invoice_id] = (seen[f.invoice_id] ?? 0) + 1);
        const bad = opts.neverFix?.has(f.invoice_id) || (opts.flaky?.has(f.invoice_id) && n === 1);
        stats.draftsWritten[f.invoice_id] = (stats.draftsWritten[f.invoice_id] ?? 0) + 1;
        const amountLine = bad ? "This invoice is overdue, please pay as soon as you can." : `Your invoice for ${f.currency} ${f.amount} is overdue.`;
        const fee = f.late_fee ? ` A late fee of ${f.late_fee} applies.` : "";
        return { invoice_id: f.invoice_id, subject: `Reminder: invoice ${f.invoice_id}`, body: `Dear ${f.client},\n\nInvoice ${f.invoice_id}. ${amountLine}${bad ? "" : fee}\n\nRegards,\nAccounts Team` };
      });
      send(200, { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: `call_${stats.calls}`, type: "function", function: { name: "draft_reminders", arguments: JSON.stringify({ drafts }) } }] } }] });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, stats, opts, close: () => new Promise<void>((r) => server.close(() => r())) };
}
