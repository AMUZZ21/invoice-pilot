import { chat, retry, Msg } from "./llm";
import { toolDefs, runTool, runToolAsync, TOOL_WHY } from "./tools";
import { Ctx, Draft, whyExcluded } from "./invoices";
import { buildSummary, unknownIds } from "./summary";

export type Ev = { type: "plan" | "step" | "result" | "error"; data: any };
const MAX_ITER = 10;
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
  // The chosen language applies to the emails only; the plan, progress and summary are always English.
  const lang = `Write the emails in ${language}. Everything else must be in English.`;
  ctx.language = language;
  const english = language.trim().toLowerCase() === "english";
  // Stated first and strongly: a buried one-line instruction was being ignored for the email text.
  const langRule = english ? "" : `LANGUAGE (mandatory): the subject AND body of every email, must be written entirely in ${language}. Do NOT write them in English, even though the user's request is in English. Keep invoice numbers, amounts, dates, currency codes and payment links exactly as the tools give them, using ordinary digits 0-9. Any draft not in ${language} is rejected by the server and you must rewrite it.\n\n`;
  const p = ctx.profile;

  let plan: string[];
  try {
    const r = await retry(() => chat([
      { role: "system", content: `You plan an invoice-chasing job. Return JSON {"steps": [3-5 short strings]}. Write the steps in English.` },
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
For every eligible invoice (or only those the user's request names), optionally call calc_late_fee / make_upi_link, call convert_currency for any non-INR invoice, then submit drafts with draft_reminders. Fix and resubmit any draft that fails validation.
Rules:
- Never draft for excluded invoices, and never invent amounts, dates or invoice numbers. All numbers come from tools. If the request names an invoice that is not in the data or is excluded, say so in your summary.
- Tone by stage: friendly = warm nudge; firm = clear and direct, state the due date and ask for a payment date; final = formal last notice, still polite, no threats of legal action.
- Mention a late fee only if calc_late_fee returns one. Include the UPI link only if make_upi_link returns one, copied exactly. Mention an INR equivalent only if convert_currency returned one, as approximate with its rate date.
- Always state the invoice's own amount exactly as listed (e.g. 1200 for a 1200 USD invoice).
- Sign off with: ${p.signature || p.business || "Accounts team"}.
- You cannot send anything; the user approves each draft afterwards.
Emails go ONLY into draft_reminders, never into a chat reply. When every draft is saved, reply with just: done. ${lang}`,
    },
    { role: "user", content: `Request: ${request}` },
  ];

  let problem = ""; // set only when the run ends abnormally
  let finished = false;
  let nudges = 0;
  const rejected = new Set<string>();
  const pendingIds = () => ctx.invoices.filter((i) => !whyExcluded(i, ctx) && !ctx.drafts.some((d: Draft) => d.invoice_id === i.id)).map((i) => i.id);
  for (let i = 0; i < MAX_ITER; i++) {
    let reply: Msg;
    try { reply = await retry(() => chat(messages, { tools: toolDefs.filter((t: any) => t.function.name !== "read_invoices") })); }
    catch (e: any) {
      const pending = pendingIds().length;
      problem = pending === 0 && ctx.drafts.length
        ? "" // every draft is already saved, so nothing is lost
        : `Stopped early because the model failed after retries (${e.message}). ${pending} invoice(s) still need a draft; run again in a minute. Drafts so far are kept and nothing was sent.`;
      finished = true; break;
    }
    messages.push(clean(reply));
    if (!reply.tool_calls?.length) {
      // The model may give up after a rejected draft, or write the emails as chat text. Send it back to the tool.
      const pending = pendingIds();
      const owed = ctx.drafts.length ? pending.filter((id) => rejected.has(id)) : pending;
      if (owed.length && nudges < 2) {
        nudges++;
        messages.push({ role: "user", content: `No draft is saved for: ${owed.join(", ")} (skip any the original request did not ask for). Call draft_reminders now, with each subject and body written in ${language}. Do not write emails in your reply.` });
        continue;
      }
      finished = true; break;
    }
    for (const call of reply.tool_calls) {
      let out: string; let args: any = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
        yield { type: "step", data: { id: call.id, tool: call.function.name, why: TOOL_WHY[call.function.name], detail: args.invoice_id ?? (args.drafts ? `${args.drafts.length} draft(s)` : ""), status: "running" } };
        out = await runToolAsync(call.function.name, args, ctx);
        const failed = call.function.name === "draft_reminders" ? (JSON.parse(out) as any[]).filter((r) => !r.saved) : [];
        failed.forEach((r) => rejected.add(r.invoice_id));
        const bad = failed.length;
        const fxDown = out.startsWith("FX_RATE_UNAVAILABLE");
        yield { type: "step", data: { id: call.id, status: bad || fxDown ? "retry" : "ok", summary: bad ? `${bad} draft(s) failed validation, agent is fixing them` : fxDown ? "Rate service unavailable; continuing without an INR conversion" : "" } };
      } catch (e: any) {
        out = `TOOL_ERROR: ${e.message}. Fix the input or skip this item and say so in your summary.`;
        yield { type: "step", data: { id: call.id, status: "failed", summary: e.message } };
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: out });
    }
  }
  if (!finished) problem = "The agent reached its step limit before finishing. Drafts completed so far are kept and anything missing is listed below; run it again to retry. Nothing was sent.";

  const excluded = ctx.invoices.flatMap((i) => { const r = whyExcluded(i, ctx); return r ? [{ id: i.id, client: i.client, amount: i.amount, reason: r }] : []; });
  // INR only: adding a USD invoice's amount to rupees would give a meaningless total.
  const open = ctx.invoices.filter((i) => i.status !== "paid" && i.daysOverdue > 0 && i.currency === "INR").reduce((s, i) => s + i.amount, 0);
  const undrafted = pendingIds();
  const counts = buildSummary({ drafted: ctx.drafts.length, undrafted, excluded: excluded.length, badRows: ctx.skipped.length, unknown: unknownIds(request, ctx.invoices.map((i) => i.id)) });
  const summary = [problem, counts].filter(Boolean).join("\n");
  yield { type: "result", data: { drafts: ctx.drafts, excluded, skipped: ctx.skipped, summary, overdueTotal: open, undrafted } };
}
