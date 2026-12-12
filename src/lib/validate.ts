// Shared draft validation used by the agent's draft_reminders tool AND the approval endpoint,
// so an edited draft can never skip the checks the agent's own drafts must pass.
export const THREAT = /\b(legal action|lawyer|advocate|police|court|blacklist|sue you|criminal)\b/i;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * True if `n` appears in `text` as a whole number (commas ignored).
 * "1500" does NOT satisfy 500, "5000" does NOT satisfy 500, and "45000.50" does NOT satisfy 45000.
 * "45000", "45,000", "45000.00" and "Rs.45000." all satisfy 45000.
 */
export function amountMentioned(text: string, n: number): boolean {
  const flat = String(text).replace(/,/g, "");
  const candidates = Array.from(new Set([String(n), n.toFixed(2)]));
  return candidates.some((c) => new RegExp(`(?<!\\d)(?<!\\d\\.)${esc(c)}(?!\\d)(?!\\.\\d*[1-9])`).test(flat));
}

export function basicErrors(inv: { id: string; amount: number }, subject: string, body: string): string[] {
  const errs: string[] = [];
  if (!subject || subject.length > 150) errs.push("subject missing or too long");
  if (!body || body.length < 40) errs.push("body too short");
  if (!`${subject} ${body}`.includes(inv.id)) errs.push(`must mention invoice number ${inv.id}`);
  if (!amountMentioned(String(body), inv.amount)) errs.push(`must state the exact amount ${inv.amount}`);
  if (THREAT.test(`${subject} ${body}`)) errs.push("contains a threat; keep it firm but professional");
  return errs;
}
