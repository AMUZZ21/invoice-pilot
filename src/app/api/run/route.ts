import { runAgent } from "@/lib/agent";
import { parseInvoices, parseSpreadsheet, Ctx, Profile } from "@/lib/invoices";
import { loadHistory, saveRun, audit, applyStoredInvoiceStatuses } from "@/lib/db";
import { workspaceOf } from "@/lib/ws";
import { allow } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;
const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

export async function POST(req: Request) {
  if (!allow(req)) return Response.json({ error: "Too many runs from this network in the last few minutes. Please wait a bit and try again." }, { status: 429 });
  const ws = workspaceOf(req);
  let b: { request?: string; csv?: string; fileBase64?: string; filename?: string; profile?: Profile; language?: string; today?: string };
  try { b = await req.json(); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
  const request = String(b.request ?? "").trim().slice(0, 800);
  if (request.length < 5) return Response.json({ error: "Tell the agent what to do." }, { status: 400 });

  const today = isDate(b.today) ? b.today! : new Date().toISOString().slice(0, 10);
  if (b.fileBase64 && b.fileBase64.length > 12_000_000) return Response.json({ error: "Spreadsheet is too large (maximum 9 MB)." }, { status: 413 });
  let parsed;
  try { parsed = b.fileBase64 ? parseSpreadsheet(Buffer.from(b.fileBase64, "base64"), String(b.filename ?? "upload.xlsx"), today) : parseInvoices(String(b.csv ?? "").slice(0, 2_000_000), today); }
  catch (e: any) { return Response.json({ error: e.message }, { status: 400 }); }
  if (!parsed.invoices.length) return Response.json({ error: `No usable invoices. ${parsed.skipped.slice(0, 3).join("; ")}` }, { status: 400 });

  parsed.invoices = applyStoredInvoiceStatuses(ws, parsed.invoices);
  const p = b.profile ?? ({} as Profile);
  const ctx: Ctx = {
    today, ...parsed, drafts: [], history: loadHistory(ws),
    profile: { business: String(p.business ?? "").slice(0, 80), upiId: String(p.upiId ?? "").slice(0, 80), lateFeePercent: Math.max(0, Math.min(Number(p.lateFeePercent) || 0, 10)), signature: String(p.signature ?? "").slice(0, 120), equivalentCurrency: /^[A-Za-z]{3}$/.test(String(p.equivalentCurrency ?? "")) ? String(p.equivalentCurrency).toUpperCase() : "" },
  };

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(c) {
      const send = (e: unknown) => c.enqueue(enc.encode(JSON.stringify(e) + "\n"));
      try {
        audit("agent_run_started", undefined, { requestLength: request.length, invoiceCount: ctx.invoices.length });
        for await (const e of runAgent(request, ctx, b.language || "English")) {
          if (e.type === "step") audit("agent_tool_step", undefined, e.data);
          if (e.type === "result") {
            const ids = saveRun(ws, ctx.invoices, e.data.drafts, ctx.skipped);
            e.data.drafts = e.data.drafts.map((d: any) => ({ ...d, draft_id: ids[d.invoice_id].id, approval_token: ids[d.invoice_id].token }));
            e.data.history = loadHistory(ws);
          }
          send(e);
        }
        audit("agent_run_stream_completed", undefined, { requestLength: request.length });
      }
      catch (err: any) { audit("agent_run_failed", undefined, { message: String(err?.message ?? err) }); send({ type: "error", data: `Unexpected failure: ${err.message}. Nothing was sent.` }); }
      c.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}
