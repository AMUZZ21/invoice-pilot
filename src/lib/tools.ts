import { Ctx, Draft, Invoice, Profile, whyExcluded } from "./invoices";
import { basicErrors, amountMentioned, languageErrors } from "./validate";
import { convertCurrencyTool } from "./external";

export const toolDefs = [
  { type: "function", function: { name: "read_invoices", description: "Read the user's invoice spreadsheet. Returns which invoices may be chased (with days overdue and tone stage) and which are excluded with the reason.", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "calc_late_fee", description: "Calculate the late fee for an invoice under the user's policy.", parameters: { type: "object", properties: { invoice_id: { type: "string" } }, required: ["invoice_id"] } } },
  { type: "function", function: { name: "make_upi_link", description: "Create a UPI payment link for an INR invoice so the client can pay in one tap.", parameters: { type: "object", properties: { invoice_id: { type: "string" } }, required: ["invoice_id"] } } },
  { type: "function", function: { name: "convert_currency", description: "Only when the user has chosen an equivalent currency: for an invoice in a different currency, fetch the live ECB reference rate (Frankfurter API) and return an approximate equivalent. The invoice amount itself always stays in its own currency. Returns an error message if the rate service is down or has no rate for that currency; then do not mention a conversion.", parameters: { type: "object", properties: { invoice_id: { type: "string" } }, required: ["invoice_id"] } } },
  { type: "function", function: { name: "draft_reminders", description: "Save reminder email drafts. Drafts are checked: they must mention the invoice number and exact amount, and contain no threats. Failed drafts are returned with reasons so you can fix and resubmit. This does NOT send anything.", parameters: { type: "object", properties: { drafts: { type: "array", items: { type: "object", properties: { invoice_id: { type: "string" }, subject: { type: "string" }, body: { type: "string" } }, required: ["invoice_id", "subject", "body"] } } }, required: ["drafts"] } } },
];

export const TOOL_WHY: Record<string, string> = {
  read_invoices: "to see what is overdue and what must not be chased",
  calc_late_fee: "to compute the fee in code, not by guessing",
  make_upi_link: "so the client can pay in one tap",
  convert_currency: "live ECB rate (Frankfurter API) for an optional approximate equivalent in the currency you chose (amounts stay in their own currency)",
  draft_reminders: "to write and validate the emails (nothing is sent)",
};

const find = (ctx: Ctx, id: string): Invoice => {
  const inv = ctx.invoices.find((i) => i.id === String(id));
  if (!inv) throw new Error(`No invoice with id "${id}".`);
  return inv;
};
export const lateFee = (inv: Invoice, pct: number) => Math.round(inv.amount * (pct / 100) * (Math.max(inv.daysOverdue, 0) / 30) * 100) / 100;
export function upiLink(inv: Invoice, p: Profile): string | null {
  if (!p.upiId || inv.currency !== "INR") return null;
  const q = new URLSearchParams({ pa: p.upiId, pn: p.business || "Business", am: String(inv.amount), cu: "INR", tn: `Invoice ${inv.id}` });
  return `upi://pay?${q.toString()}`;
}

// Every claim in an agent-written email is checked against code, not trusted: id, exact amount, no threats,
// the payment link must be the one the tool made, and a late fee may only appear if the policy and number match.
function check(inv: Invoice, subject: string, body: string, p: Profile, language?: string): string[] {
  const errs = [...basicErrors(inv, String(subject), String(body)), ...languageErrors(language, String(subject), String(body))];
  const text = `${subject} ${body}`;
  if (/upi:\/\//i.test(text)) {
    const expected = upiLink(inv, p);
    if (!expected || !text.includes(expected)) errs.push("payment link must be exactly the one returned by make_upi_link, or be left out");
  }
  if (/\blate (fee|charge)s?\b|\bpenalt(y|ies)\b/i.test(text)) {
    const pct = p.lateFeePercent;
    const fee = pct > 0 ? lateFee(inv, pct) : 0;
    if (!(pct > 0) || !(fee > 0)) errs.push("no late fee applies; remove any mention of late fees or penalties");
    else if (!amountMentioned(String(body), fee)) errs.push(`late fee must be stated exactly as calc_late_fee returned it (${fee})`);
  }
  return errs;
}

export function runTool(name: string, args: any, ctx: Ctx): string {
  if (name === "read_invoices") {
    const eligible: object[] = []; const excluded: object[] = [];
    for (const inv of ctx.invoices) {
      const why = whyExcluded(inv, ctx);
      if (why) excluded.push({ id: inv.id, client: inv.client, reason: why });
      else eligible.push({ id: inv.id, client: inv.client, amount: inv.amount, currency: inv.currency, days_overdue: inv.daysOverdue, stage: inv.stage, previous_reminders: ctx.history[inv.id]?.count ?? 0 });
    }
    return JSON.stringify({ today: ctx.today, eligible, excluded, skipped_rows: ctx.skipped });
  }
  if (name === "calc_late_fee") {
    const inv = find(ctx, args.invoice_id);
    const pct = ctx.profile.lateFeePercent;
    if (!(pct > 0)) return "The user has no late-fee policy. Do not mention fees.";
    const fee = lateFee(inv, pct);
    return JSON.stringify({ invoice_id: inv.id, policy: `${pct}% per month, pro-rated`, days_overdue: inv.daysOverdue, late_fee: fee, total_due: Math.round((inv.amount + fee) * 100) / 100 });
  }
  if (name === "make_upi_link") {
    const inv = find(ctx, args.invoice_id);
    if (!ctx.profile.upiId) return "No UPI ID configured. Do not include a payment link.";
    if (inv.currency !== "INR") return "UPI works for INR only. Do not include a payment link.";
    return upiLink(inv, ctx.profile)!;
  }
  if (name === "draft_reminders") {
    const list = Array.isArray(args.drafts) ? args.drafts.slice(0, 25) : [];
    if (!list.length) throw new Error("No drafts provided.");
    const results = list.map((d: any) => {
      try {
        const inv = find(ctx, d.invoice_id);
        const why = whyExcluded(inv, ctx);
        if (why) return { invoice_id: inv.id, saved: false, errors: [`not allowed: ${why}`] };
        const errors = check(inv, d.subject, d.body, ctx.profile, ctx.language);
        if (errors.length) return { invoice_id: inv.id, saved: false, errors };
        const draft: Draft = { invoice_id: inv.id, client: inv.client, email: inv.email, amount: inv.amount, currency: inv.currency, daysOverdue: inv.daysOverdue, stage: inv.stage, subject: d.subject, body: d.body };
        ctx.drafts = ctx.drafts.filter((x) => x.invoice_id !== inv.id).concat(draft);
        return { invoice_id: inv.id, saved: true };
      } catch (e: any) { return { invoice_id: String(d?.invoice_id), saved: false, errors: [e.message] }; }
    });
    return JSON.stringify(results);
  }
  throw new Error(`Unknown tool: ${name}`);
}

/** Async entry point used by the agent loop: the FX tool calls a real external API. */
export async function runToolAsync(name: string, args: any, ctx: Ctx): Promise<string> {
  if (name === "convert_currency") {
    const eq = (ctx.profile.equivalentCurrency || "").toUpperCase();
    if (!eq) return "Currency conversion is turned off. Keep every amount in the invoice's own currency and do not mention another currency.";
    return convertCurrencyTool(find(ctx, args.invoice_id), eq);
  }
  return runTool(name, args, ctx);
}
