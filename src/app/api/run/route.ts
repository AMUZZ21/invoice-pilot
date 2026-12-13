import { createHash } from "node:crypto";
import { runAgent } from "@/lib/agent";
import { parseInvoices, parseSpreadsheet, Ctx, Profile, Draft } from "@/lib/invoices";
import { loadHistory, saveRun, audit, applyStoredInvoiceStatuses, createJob, getJob, lockJob, touchJob, finishJob, checkpointDraft, loadJobDrafts, recordJobFailure, loadJobAttempts } from "@/lib/db";
import { workspaceOf } from "@/lib/ws";
import { allow } from "@/lib/ratelimit";
import { BodyTooLarge, base64Bytes, isBase64, readJsonLimited } from "@/lib/body";

export const runtime = "nodejs";
export const maxDuration = 60;
const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const cleanProfile = (p: Partial<Profile>): Profile => ({
  business: String(p.business ?? "").slice(0, 80), upiId: String(p.upiId ?? "").slice(0, 80),
  lateFeePercent: Math.max(0, Math.min(Number(p.lateFeePercent) || 0, 10)), signature: String(p.signature ?? "").slice(0, 120),
  equivalentCurrency: /^[A-Za-z]{3}$/.test(String(p.equivalentCurrency ?? "")) ? String(p.equivalentCurrency).toUpperCase() : "",
});

/**
 * One request processes as many batches as fit in its time budget, saves a checkpoint after every batch, and returns
 * status "partial" if work remains. The client then calls again with the returned `jobId`; finished drafts are never redone.
 */
export async function POST(req: Request) {
  const ws = workspaceOf(req);
  let b: { request?: string; csv?: string; fileBase64?: string; filename?: string; profile?: Profile; language?: string; today?: string; job_id?: string };
  // The size cap is enforced while the body streams in, before JSON parsing (a 9 MB file is ~12 MB as Base64; CSV text is capped at 2 MB).
  try { b = (await readJsonLimited(req, 13_000_000)) as typeof b; }
  catch (e) { return e instanceof BodyTooLarge ? Response.json({ error: "Request is too large (spreadsheets are limited to 9 MB)." }, { status: 413 }) : Response.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!b || typeof b !== "object") return Response.json({ error: "Invalid JSON" }, { status: 400 });
  const resumeId = typeof b.job_id === "string" ? b.job_id.trim() : "";
  // Only brand-new jobs count against the per-IP limit; continuing a job is how a big sheet finishes.
  if (!resumeId && !allow(req)) return Response.json({ error: "Too many runs from this network in the last few minutes. Please wait a bit and try again." }, { status: 429 });
  const request = String(b.request ?? "").trim().slice(0, 800);
  if (!resumeId && request.length < 5) return Response.json({ error: "Tell the agent what to do." }, { status: 400 });

  if (b.fileBase64 && (typeof b.fileBase64 !== "string" || !isBase64(b.fileBase64))) return Response.json({ error: "The file data is not valid Base64." }, { status: 400 });
  if (b.fileBase64 && base64Bytes(b.fileBase64) > 9 * 1024 * 1024) return Response.json({ error: "Spreadsheet is too large (maximum 9 MB)." }, { status: 413 });
  let today = isDate(b.today) ? b.today! : new Date().toISOString().slice(0, 10);
  let parsed;
  try { parsed = b.fileBase64 ? parseSpreadsheet(Buffer.from(b.fileBase64, "base64"), String(b.filename ?? "upload.xlsx"), today) : parseInvoices(String(b.csv ?? "").slice(0, 2_000_000), today); }
  catch (e: any) { return Response.json({ error: e.message }, { status: 400 }); }
  if (!parsed.invoices.length) return Response.json({ error: `No usable invoices. ${parsed.skipped.slice(0, 3).join("; ")}` }, { status: 400 });

  // Fingerprint of the sheet itself (not statuses, which can legitimately change mid-job).
  const sheetHash = createHash("sha256").update(JSON.stringify(parsed.invoices.map((i) => [i.id, i.amount, i.dueDate, i.email]))).digest("hex");

  let jobId: string; let jobRequest = request; let language = b.language || "English"; let profile = cleanProfile(b.profile ?? {});
  if (resumeId) {
    const job = getJob(ws, resumeId);
    if (!job) return Response.json({ error: "That job was not found (it may have been reset). Start a new run." }, { status: 404 });
    if (job.sheet_hash !== sheetHash) return Response.json({ error: "This is a different sheet from the one the job started with. Start a new run." }, { status: 409 });
    if (!lockJob(job.id)) return Response.json({ error: "This job is already running. Wait for it to finish." }, { status: 409 });
    jobId = job.id; jobRequest = job.request; language = job.language; profile = job.profile as Profile;
    // Re-parse with the job's original date so days-overdue and tones stay stable across requests.
    if (job.today !== today) { today = job.today; parsed = b.fileBase64 ? parseSpreadsheet(Buffer.from(b.fileBase64, "base64"), String(b.filename ?? "upload.xlsx"), today) : parseInvoices(String(b.csv ?? "").slice(0, 2_000_000), today); }
  } else {
    jobId = createJob(ws, { request, language, today, profile, sheetHash, total: parsed.invoices.length });
  }

  parsed.invoices = applyStoredInvoiceStatuses(ws, parsed.invoices);
  const ctx: Ctx = { today, ...parsed, drafts: [], history: loadHistory(ws), profile };

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(c) {
      const send = (e: unknown) => c.enqueue(enc.encode(JSON.stringify(e) + "\n"));
      let finished = false;
      try {
        send({ type: "job", data: { jobId } });
        audit(resumeId ? "agent_run_resumed" : "agent_run_started", undefined, { requestLength: jobRequest.length, invoiceCount: ctx.invoices.length, jobId });
        const resumeDrafts = loadJobDrafts(jobId) as Draft[];
        const opts = {
          resuming: !!resumeId, resumeDrafts, priorAttempts: loadJobAttempts(jobId),
          onCheckpoint: (d: Draft) => checkpointDraft(jobId, d),
          onFailure: (id: string, err: string, n: number) => recordJobFailure(jobId, id, err, n),
          onBatchDone: () => touchJob(jobId),
        };
        for await (const e of runAgent(jobRequest, ctx, language, opts)) {
          if (e.type === "step") audit("agent_tool_step", undefined, e.data);
          if (e.type === "result") {
            const ids = saveRun(ws, ctx.invoices, e.data.drafts, ctx.skipped);
            e.data.drafts = e.data.drafts.map((d: any) => ({ ...d, draft_id: ids[d.invoice_id].id, approval_token: ids[d.invoice_id].token }));
            e.data.history = loadHistory(ws);
            e.data.jobId = jobId;
            finishJob(jobId, e.data.status === "complete" ? "complete" : "partial"); finished = true;
          }
          send(e);
        }
        audit("agent_run_stream_completed", undefined, { jobId });
      }
      catch (err: any) {
        audit("agent_run_failed", undefined, { message: String(err?.message ?? err), jobId });
        try { send({ type: "error", data: `Unexpected failure: ${err.message}. Finished drafts are saved; use Continue to resume. Nothing was sent.`, jobId }); } catch {}
      }
      finally { if (!finished) finishJob(jobId, "partial"); }
      try { c.close(); } catch {}
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}
