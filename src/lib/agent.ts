import { chat, sleeper, RateLimited, Msg } from "./llm";
import { toolDefs, runTool, TOOL_WHY, lateFee, upiLink } from "./tools";
import { convertCurrencyTool } from "./external";
import { Ctx, Draft, Invoice, whyExcluded, overdueByCurrency as sumOverdue } from "./invoices";
import { buildSummary, unknownIds } from "./summary";
import { parseScope } from "./scope";

export type Ev = { type: "plan" | "step" | "progress" | "result" | "error"; data: any };

/** Tunables. Small batches keep every model call small, so a 500-invoice sheet costs the same per call as 5 invoices. */
export const BATCH_SIZE = Math.max(1, Number(process.env.BATCH_SIZE) || 4);
export const MAX_ATTEMPTS = 3;            // per invoice, across all runs of one job
const ROUNDS_PER_BATCH = 3;                // draft -> fix -> fix
const defaultBudget = () => Number(process.env.RUN_BUDGET_MS) || 40_000;

const DEFAULT_PLAN = [
  "Read the invoice sheet and apply the chase rules in code",
  "Work out fees, payment links and currency in code for each eligible invoice",
  "Draft the reminders in small batches and validate each one against the facts",
  "Hand the drafts to you; nothing is sent until you approve",
];

export function parsePlan(raw: string | null): string[] {
  try {
    const clean = String(raw ?? "").replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    const steps = JSON.parse(clean || "{}").steps;
    const list = Array.isArray(steps) ? steps.map((x) => String(x)).filter(Boolean).slice(0, 6) : [];
    // The language setting applies to the emails only. A plan containing non-Latin script is discarded for the English default.
    if (list.some((x) => /[^\p{Script=Latin}\P{L}]/u.test(x))) return DEFAULT_PLAN;
    return list.length ? list : DEFAULT_PLAN;
  } catch { return DEFAULT_PLAN; }
}

// Only echo the fields the API expects back; some providers reject extra fields (e.g. reasoning).
const clean = (m: Msg): Msg => ({
  role: "assistant",
  content: m.content ?? null,
  ...(m.tool_calls?.length ? { tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.function.name, arguments: c.function.arguments } })) } : {}),
});

/** Kept for callers/tests: the invoices a request targets (see scope.ts for the full parser). */
export function targetsFromRequest(request: string, eligible: Invoice[]): Invoice[] {
  const s = parseScope(request, eligible, eligible);
  return s.problems.length ? [] : s.targets;
}

export type RunOpts = {
  batchSize?: number;
  /** Wall-clock budget for this request. When it runs out the run stops cleanly and the caller resumes it. */
  budgetMs?: number;
  /** Drafts already saved by earlier requests of the same job. */
  resumeDrafts?: Draft[];
  /** Failed attempts per invoice so far in this job. */
  priorAttempts?: Record<string, number>;
  onCheckpoint?: (d: Draft) => void;
  onFailure?: (invoiceId: string, error: string, attempts: number) => void;
  onBatchDone?: () => void;
  /** True when this request continues a saved job (skips the planning call). */
  resuming?: boolean;
  now?: () => number;
};

type Turn = { reply: Msg } | { deferMs: number } | { error: string };

/** One model call. A rate limit waits out the provider's own "try again in Ns" if it fits the budget, else defers. */
async function* modelTurn(messages: Msg[], tools: unknown[], deadline: number, now: () => number, tag: string): AsyncGenerator<Ev, Turn> {
  let transient = 0;
  for (;;) {
    try { return { reply: await chat(messages, { tools }) }; }
    catch (e: any) {
      if (e instanceof RateLimited) {
        const wait = e.retryAfterMs + 400 + Math.floor(Math.random() * 500);
        if (now() + wait > deadline) return { deferMs: wait };
        yield { type: "progress", data: { waitMs: wait, reason: "rate limit" } };
        yield { type: "step", data: { id: `${tag}-wait-${Math.floor(now())}`, tool: "rate_limit_wait", why: "the free model allows a limited number of tokens per minute", detail: `${Math.round(wait / 1000)}s`, status: "retry", summary: "Waiting for the rate limit to reset, then continuing" } };
        await sleeper.sleep(wait);
        continue;
      }
      if (++transient > 2) return { error: String(e?.message ?? e) };
      await sleeper.sleep(700 * 2 ** transient);
    }
  }
}

export async function* runAgent(request: string, ctx: Ctx, language: string, opts: RunOpts = {}): AsyncGenerator<Ev> {
  const now = opts.now ?? Date.now;
  const started = now();
  const deadline = started + (opts.budgetMs ?? defaultBudget());
  const batchSize = Math.max(1, opts.batchSize ?? BATCH_SIZE);
  const tag = Math.random().toString(36).slice(2, 6);
  const resuming = opts.resuming ?? (!!opts.resumeDrafts?.length || Object.keys(opts.priorAttempts ?? {}).length > 0);
  const attempts: Record<string, number> = { ...(opts.priorAttempts ?? {}) };
  const failures = new Map<string, string>();
  // `language` applies ONLY to the subject and body of the emails. Plan, progress, summary and errors are always English.
  const lang = `Write the email subject and body in ${language}.`;
  ctx.language = language;
  const english = language.trim().toLowerCase() === "english";
  const langRule = english ? "" : `LANGUAGE (mandatory): the subject AND body of every email must be written entirely in ${language}. Do NOT write them in English, even though the user's request is in English. Keep invoice numbers, amounts, dates, currency codes and payment links exactly as given, using ordinary digits 0-9. Any draft not in ${language} is rejected by the server and you must rewrite it.\n\n`;
  const p = ctx.profile;
  const eq = (p.equivalentCurrency || "").toUpperCase();

  // Plan is cosmetic, so a model hiccup never blocks the job. It is skipped when resuming (saves a model call).
  let plan = DEFAULT_PLAN;
  if (!resuming) {
    try {
      const r = await chat([
        { role: "system", content: `You plan an invoice-chasing job. Return JSON {"steps": [3-5 short strings]}. Write the steps in English only, whatever language the emails will be in.` },
        { role: "user", content: `Request: ${request}` },
      ], { json: true });
      plan = parsePlan(r.content);
    } catch { plan = DEFAULT_PLAN; }
  }
  yield { type: "plan", data: plan };

  // Enforce the first tool in server code, not merely through a prompt instruction.
  runTool("read_invoices", {}, ctx);
  yield { type: "step", data: { id: `${tag}-read`, tool: "read_invoices", why: TOOL_WHY.read_invoices, status: "ok", summary: resuming ? "Server-enforced first step (resuming a saved job)" : "Server-enforced first step" } };

  const eligible = ctx.invoices.filter((i) => !whyExcluded(i, ctx));
  // Apply what the user asked for (names, exclusions, amounts, age, top-N) in code. It can only narrow the
  // server's eligible set; anything it cannot match stops the job with a clear message instead of guessing.
  const scope = parseScope(request, eligible, ctx.invoices);
  const targets = scope.targets;
  if (scope.applied.length || scope.problems.length) {
    yield { type: "step", data: { id: `${tag}-scope`, tool: "scope_request", why: "to apply what you asked for (names, exclusions, amounts, age) in code before any drafting", status: scope.problems.length ? "retry" : "ok", summary: scope.problems.length ? scope.problems[0] : `Applied: ${scope.applied.join("; ")} → ${targets.length} invoice(s)` } };
  }
  const targetIds = new Set(targets.map((i) => i.id));

  // Checkpointed drafts from earlier requests: keep only those still allowed (e.g. not marked paid in the meantime).
  ctx.drafts = (opts.resumeDrafts ?? []).filter((d) => targetIds.has(d.invoice_id));
  const drafted = () => new Set(ctx.drafts.map((d) => d.invoice_id));
  const retryable = () => targets.filter((i) => !drafted().has(i.id) && (attempts[i.id] ?? 0) < MAX_ATTEMPTS);
  const total = targets.length;
  yield { type: "progress", data: { done: drafted().size, total } };

  // ---- Facts computed in code: fee, total, payment link, optional FX. The model only writes the words. ----
  const todo = retryable();
  const facts = new Map<string, Record<string, unknown>>();
  for (const inv of todo) {
    const f: Record<string, unknown> = {
      invoice_id: inv.id, client: inv.client, amount: inv.amount, currency: inv.currency, due_date: inv.dueDate,
      days_overdue: inv.daysOverdue, tone: inv.stage, previous_reminders: ctx.history[inv.id]?.count ?? 0,
    };
    if (p.lateFeePercent > 0) {
      const fee = lateFee(inv, p.lateFeePercent);
      if (fee > 0) { f.late_fee = fee; f.total_due = Math.round((inv.amount + fee) * 100) / 100; f.late_fee_policy = `${p.lateFeePercent}% per month, pro-rated`; }
    }
    const link = upiLink(inv, p); if (link) f.payment_link = link;
    facts.set(inv.id, f);
  }
  if (todo.length && p.lateFeePercent > 0) yield { type: "step", data: { id: `${tag}-fee`, tool: "calc_late_fee", why: TOOL_WHY.calc_late_fee, detail: `${todo.length} invoice(s)`, status: "ok", summary: "Computed in code for every invoice" } };
  if (todo.length && p.upiId && todo.some((i) => i.currency === "INR")) yield { type: "step", data: { id: `${tag}-upi`, tool: "make_upi_link", why: TOOL_WHY.make_upi_link, detail: `${todo.filter((i) => i.currency === "INR").length} invoice(s)`, status: "ok", summary: "Payment links built in code" } };
  if (eq && todo.some((i) => i.currency !== eq)) {
    let down = 0;
    for (const inv of todo.filter((i) => i.currency !== eq)) {
      const out = await convertCurrencyTool(inv, eq);
      try { const j = JSON.parse(out); if (j?.home_equivalent) facts.get(inv.id)!.approx_equivalent = { currency: eq, amount: j.home_equivalent, rate_date: j.rate_date, note: "approximate; keep the invoice amount in its own currency" }; else down++; }
      catch { down++; }
    }
    yield { type: "step", data: { id: `${tag}-fx`, tool: "convert_currency", why: TOOL_WHY.convert_currency, detail: `${todo.filter((i) => i.currency !== eq).length} invoice(s)`, status: down ? "retry" : "ok", summary: down ? "Rate service unavailable for some invoices; continuing without a conversion for those" : "" } };
  }

  const system = `${langRule}You are Invoice Pilot, an agent that writes overdue-payment reminders for ${p.business || "a small business"}.
You receive a small batch of invoices as JSON. Every number in it was computed by the server: never invent or recalculate amounts, dates or invoice numbers.
Call draft_reminders ONCE with exactly one draft (invoice_id, subject, body) for every invoice in the batch.
Rules:
- Tone by "tone": friendly = warm nudge; firm = clear and direct, state the due date and ask for a payment date; final = formal last notice, still polite, no threats of legal action.
- Always state the invoice "amount" exactly as given, with its currency.
- Mention a late fee only if "late_fee" is present, and state it exactly. If it is absent, never mention fees or penalties.
- Include "payment_link" only if present, copied exactly. ${eq ? `Mention "approx_equivalent" only if present, as approximate with its rate_date, and always keep the invoice amount in its own currency.` : "Never convert amounts or mention another currency."}
- Mention the invoice_id in the subject or body.
- Sign off with: ${p.signature || p.business || "Accounts team"}.
- You cannot send anything; the user approves each draft afterwards.
If draft_reminders reports failures, fix those drafts and call it again with only the failed ones. ${lang}`;
  const draftTool = toolDefs.filter((t: any) => t.function.name === "draft_reminders");

  // ---- Batch loop: every batch starts from a fresh, small context. ----
  const batches: Invoice[][] = [];
  for (let i = 0; i < todo.length; i += batchSize) batches.push(todo.slice(i, i + batchSize));
  let deferMs = 0;
  let outOfTime = false;
  let modelDown = "";

  for (let b = 0; b < batches.length; b++) {
    // Always do at least one batch per request, so a tiny budget can never starve a job of progress.
    if (b > 0 && now() >= deadline) { outOfTime = true; break; }
    const batch = batches[b];
    const ids = batch.map((i) => i.id);
    const stepId = `${tag}-batch-${b + 1}`;
    yield { type: "step", data: { id: stepId, tool: "draft_reminders", why: TOOL_WHY.draft_reminders, detail: `batch ${b + 1}/${batches.length} · ${ids.join(", ")}`, status: "running" } };

    const want = new Set(ids);
    const lastErrors = new Map<string, string>();
    const messages: Msg[] = [
      { role: "system", content: system },
      { role: "user", content: `User request: ${request.slice(0, 400)}\n\nInvoices in this batch:\n${JSON.stringify(batch.map((i) => facts.get(i.id)))}` },
    ];
    let turnError = "";
    for (let round = 0; round < ROUNDS_PER_BATCH && want.size; round++) {
      const turn: Turn = yield* modelTurn(messages, draftTool, deadline, now, tag);
      if ("deferMs" in turn) { deferMs = turn.deferMs; break; }
      if ("error" in turn) { turnError = turn.error; break; }
      const reply = turn.reply;
      messages.push(clean(reply));
      if (!reply.tool_calls?.length) { messages.push({ role: "user", content: `Call draft_reminders now with one draft for each of: ${[...want].join(", ")}.` }); continue; }
      for (const call of reply.tool_calls) {
        let out: string;
        try {
          if (call.function.name !== "draft_reminders") throw new Error(`Only draft_reminders is available here.`);
          const args = JSON.parse(call.function.arguments || "{}");
          out = runTool("draft_reminders", args, ctx);
          for (const r of JSON.parse(out) as { invoice_id: string; saved: boolean; errors?: string[] }[]) {
            if (r.saved) { want.delete(r.invoice_id); lastErrors.delete(r.invoice_id); const d = ctx.drafts.find((x) => x.invoice_id === r.invoice_id); if (d) opts.onCheckpoint?.(d); }
            else lastErrors.set(r.invoice_id, (r.errors ?? []).join("; "));
          }
        } catch (e: any) { out = `TOOL_ERROR: ${e.message}. Fix the input and call draft_reminders again.`; }
        messages.push({ role: "tool", tool_call_id: call.id, content: out });
      }
    }

    if (deferMs) { yield { type: "step", data: { id: stepId, status: "retry", summary: "Rate limit: pausing; this batch will be retried first on resume" } }; break; }
    if (turnError) {
      modelDown = turnError;
      yield { type: "step", data: { id: stepId, status: "failed", summary: `Model unavailable: ${turnError.slice(0, 140)}` } };
      break;
    }
    for (const id of want) {
      attempts[id] = (attempts[id] ?? 0) + 1;
      const err = lastErrors.get(id) || "the model did not return a valid draft";
      failures.set(id, err); opts.onFailure?.(id, err, attempts[id]);
    }
    yield { type: "step", data: { id: stepId, status: want.size ? "retry" : "ok", summary: want.size ? `${want.size} draft(s) failed validation; will retry (${[...want].join(", ")})` : `${ids.length} draft(s) saved` } };
    opts.onBatchDone?.();
    yield { type: "progress", data: { done: drafted().size, total } };
  }

  // ---- Result, assembled by code from real state (never from model text). ----
  const remainingList = retryable();
  const failed = targets.filter((i) => !drafted().has(i.id) && (attempts[i.id] ?? 0) >= MAX_ATTEMPTS).map((i) => ({ id: i.id, error: failures.get(i.id) || "validation kept failing" }));
  const undrafted = targets.filter((i) => !drafted().has(i.id)).map((i) => i.id);
  const status = remainingList.length === 0 ? "complete" : "partial";
  const excluded = ctx.invoices.flatMap((i) => { const r = whyExcluded(i, ctx); return r ? [{ id: i.id, client: i.client, amount: i.amount, reason: r }] : []; });
  let summary = buildSummary({
    drafted: ctx.drafts.length, undrafted, excluded: excluded.length, badRows: ctx.skipped.length, unknown: unknownIds(request, ctx.invoices.map((i) => i.id)),
    total, remaining: remainingList.length, failed: failed.length ? failed : undefined, waitMs: deferMs || undefined,
  });
  if (scope.problems.length) summary = `${scope.problems.join("\n")}\nNothing was drafted. Nothing has been sent.\n${summary}`;
  else if (scope.applied.length) summary = `Applied your request: ${scope.applied.join("; ")}.\n${summary}`;
  if (modelDown && status === "partial") summary += `\nThe AI model is unavailable right now (${modelDown.slice(0, 120)}). Drafts so far are saved; continue in a minute.`;
  if (outOfTime && !deferMs && status === "partial") summary += `\nThis request reached its time budget and stopped cleanly.`;
  yield { type: "result", data: { drafts: ctx.drafts, excluded, skipped: ctx.skipped, summary, overdueByCurrency: sumOverdue(ctx.invoices), undrafted, status, total, drafted: ctx.drafts.length, remaining: remainingList.length, failed, waitMs: deferMs || 0, modelDown: !!modelDown } };
}
