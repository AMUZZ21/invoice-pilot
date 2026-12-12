import { summariseOverdue } from "./external";
import { chat, retry, Msg } from "./llm";
import { toolDefs, runTool, runToolAsync, TOOL_WHY } from "./tools";
import { Ctx, Draft, whyExcluded } from "./invoices";

export type Ev = { type: "plan" | "step" | "result" | "error"; data: any };
const MAX_ITER = 14;
const DEFAULT_PLAN = [
  "Read the invoice sheet and apply the chase rules in code",
  "For each eligible invoice, check fees, payment link and currency",
  "Draft each reminder and validate it against the facts",
  "Hand the drafts to you; nothing is sent until you approve",
];

function parsePlan(raw: string | null): string[] {
  try {
    const clean = String(raw ?? "").replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    const steps = JSON.parse(clean || "{}").steps;
    const list = Array.isArray(steps) ? steps.map((x) => String(x)).filter(Boolean).slice(0, 6) : [];
    return list.length ? list : DEFAULT_PLAN;
  } catch { return DEFAULT_PLAN; }
}

// Only echo the fields the API expects back; some providers reject extra fields (e.g. reasoning).
const clean = (m: Msg): Msg => ({
  role: "assistant",
  content: m.content ?? null,
  ...(m.tool_calls?.length ? { tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.function.name, arguments: c.function.arguments } })) } : {}),
});

export async function* runAgent(request: string, ctx: Ctx, language: string): AsyncGenerator<Ev> {
  const lang = `Write the emails and your summary in ${language}.`;
  ctx.language = language;
  const english = language.trim().toLowerCase() === "english";
  // Stated first and strongly: a buried one-line instruction was being ignored for the email text.
  const langRule = english ? "" : `LANGUAGE (mandatory): the subject AND body of every email, and your final summary, must be written entirely in ${language}. Do NOT write them in English, even though the user's request is in English. Keep invoice numbers, amounts, dates, currency codes and payment links exactly as the tools give them, using ordinary digits 0-9. Any draft not in ${language} is rejected by the server and you must rewrite it.\n\n`;
  const p = ctx.profile;
  const home = p.homeCurrency || "INR";

  let plan: string[];
  try {
    const r = await retry(() => chat([
      { role: "system", content: `You plan an invoice-chasing job. Return JSON {"steps": [3-5 short strings]}. ${lang}` },
      { role: "user", content: `Request: ${request}` },
    ], { json: true }));
    plan = parsePlan(r.content);
  } catch (e: any) {
    yield { type: "error", data: `Could not start: ${e.message}. Nothing was drafted or sent.` };
    return;
  }
  yield { type: "plan", data: plan };

  // Enforce the first tool in server code, not merely through a prompt instruction.
  const initialRead = runTool("read_invoices", {}, ctx);
  yield { type: "step", data: { id: "server-read-invoices", tool: "read_invoices", why: TOOL_WHY.read_invoices, status: "ok", summary: "Server-enforced first step" } };
  const messages: Msg[] = [
    { role: "system", content: `Authoritative read_invoices result (already executed by server and always first): ${initialRead}` },
    {
      role: "system",
      content: `${langRule}You are Invoice Pilot, an agent that chases overdue invoices for ${p.business || "a small business"}.
The server has already executed read_invoices and supplied its authoritative output above. Follow this plan: ${plan.map((s, i) => `${i + 1}) ${s}`).join(" ")}
For every eligible invoice (or only those the user's request names), optionally call calc_late_fee / make_upi_link, call convert_currency for any invoice not in ${home}, then submit drafts with draft_reminders. Fix and resubmit any draft that fails validation.
Rules:
- Never draft for excluded invoices, and never invent amounts, dates or invoice numbers. All numbers come from tools. If the request names an invoice that is not in the data or is excluded, say so in your summary.
- Tone by stage: friendly = warm nudge; firm = clear and direct, state the due date and ask for a payment date; final = formal last notice, still polite, no threats of legal action.
- Mention a late fee only if calc_late_fee returns one. Include the UPI link only if make_upi_link returns one, copied exactly. Mention a ${home} equivalent only if convert_currency returned one, as approximate with its rate date.
- Always state the invoice's own amount exactly as listed (e.g. 1200 for a 1200 USD invoice).
- Sign off with: ${p.signature || p.business || "Accounts team"}.
- You cannot send anything; the user approves each draft afterwards.
When finished, reply with a short plain-text summary: how many drafted, which were skipped and why, and anything the user must do by hand (e.g. disputed invoices, bad rows). ${lang}`,
    },
    { role: "user", content: `Request: ${request}` },
  ];

  let summary = "";
  let finished = false;
  for (let i = 0; i < MAX_ITER; i++) {
    let reply: Msg;
    try { reply = await retry(() => chat(messages, { tools: toolDefs.filter((t: any) => t.function.name !== "read_invoices") })); }
    catch (e: any) {
      const pending = ctx.invoices.filter((i) => !whyExcluded(i, ctx) && !ctx.drafts.some((d: Draft) => d.invoice_id === i.id)).length;
      summary = pending === 0 && ctx.drafts.length
        ? `All ${ctx.drafts.length} reminder draft(s) are ready. The AI's closing note was skipped because the model was unavailable (${e.message}). Nothing was sent.`
        : `Stopped early because the model failed after retries (${e.message}). ${pending} invoice(s) still need a draft; run again in a minute. Drafts so far are kept and nothing was sent.`;
      finished = true; break;
    }
    messages.push(clean(reply));
    if (!reply.tool_calls?.length) { summary = reply.content ?? ""; finished = true; break; }
    for (const call of reply.tool_calls) {
      let out: string; let args: any = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
        yield { type: "step", data: { id: call.id, tool: call.function.name, why: TOOL_WHY[call.function.name], detail: args.invoice_id ?? (args.drafts ? `${args.drafts.length} draft(s)` : ""), status: "running" } };
        out = await runToolAsync(call.function.name, args, ctx);
        const bad = call.function.name === "draft_reminders" ? (JSON.parse(out) as any[]).filter((r) => !r.saved).length : 0;
        const fxDown = out.startsWith("FX_RATE_UNAVAILABLE");
        yield { type: "step", data: { id: call.id, status: bad || fxDown ? "retry" : "ok", summary: bad ? `${bad} draft(s) failed validation, agent is fixing them` : fxDown ? "Rate service unavailable; continuing without a currency conversion" : "" } };
      } catch (e: any) {
        out = `TOOL_ERROR: ${e.message}. Fix the input or skip this item and say so in your summary.`;
        yield { type: "step", data: { id: call.id, status: "failed", summary: e.message } };
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: out });
    }
  }
  const stillPending = ctx.invoices.filter((i) => !whyExcluded(i, ctx) && !ctx.drafts.some((d: Draft) => d.invoice_id === i.id)).length;
  if (!finished) summary = stillPending === 0 && ctx.drafts.length
    // Every eligible invoice already has a draft: the work is done, only the model's closing note is missing.
    ? `All ${ctx.drafts.length} reminder draft(s) are ready. The agent used its full step budget before writing a closing note, but nothing is missing. Review and approve each draft. Nothing has been sent.`
    : `The agent reached its step limit with ${stillPending} invoice(s) still without a draft. Drafts completed so far are kept and the missing ones are listed below; run it again to retry. Nothing was sent.`;
  else if (!summary.trim()) summary = "The agent finished without writing a summary. Check the drafts and the skipped list below.";

  const excluded = ctx.invoices.flatMap((i) => { const r = whyExcluded(i, ctx); return r ? [{ id: i.id, client: i.client, amount: i.amount, reason: r }] : []; });
  // Money is never added across currencies: per-currency totals are exact, and one approximate total is converted into the home currency with live ECB rates.
  const overdue = await summariseOverdue(ctx.invoices, home);
  const undrafted = ctx.invoices.filter((i) => !whyExcluded(i, ctx) && !ctx.drafts.some((d: Draft) => d.invoice_id === i.id)).map((i) => i.id);
  yield { type: "result", data: { drafts: ctx.drafts, excluded, skipped: ctx.skipped, summary, overdueTotal: overdue.total, overdueByCurrency: overdue.byCurrency, overdueHome: { currency: home, total: overdue.total, missing: overdue.missing, rates: overdue.rates }, undrafted } };
}
