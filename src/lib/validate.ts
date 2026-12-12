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

// ---- Language check: a draft must really be in the language the user picked (checked by code, not trusted) ----
const SCRIPTS: Record<string, RegExp> = {
  hindi: /[\u0900-\u097F]/g,
  telugu: /[\u0C00-\u0C7F]/g,
  tamil: /[\u0B80-\u0BFF]/g,
};
const EN_WORDS = /\b(the|and|please|your|is|are|that|this|with|kindly|regards|thank|you|dear|overdue|payment)\b/gi;
const ES_WORDS = /\b(el|la|los|las|de|que|por|para|con|su|sus|factura|pago|favor|estimado|estimada|gracias|saludos|vencida|usted|le)\b/gi;

/** Returns an error string if the text is clearly not in `language`; [] if it is, or if the language is unknown/English. */
export function languageErrors(language: string | undefined, subject: string, body: string): string[] {
  const lang = String(language ?? "english").trim().toLowerCase();
  const text = `${subject} ${body}`;
  const script = SCRIPTS[lang];
  if (script) {
    // Subject and body are checked separately, so a native body cannot carry an English subject.
    // Names, invoice IDs and "UPI" stay in Latin letters, so require a healthy share rather than 100%.
    // Vowel signs (\p{M}) count as letters because the script ranges include them.
    const wrong = ([["subject", subject], ["body", body]] as const).filter(([, value]) => {
      const clean = String(value).replace(/upi:\/\/\S+|\b[A-Z]+-?\d+\b|\b(INR|USD|EUR|GBP|UPI)\b/g, "");
      const letters = clean.match(/[\p{L}\p{M}]/gu)?.length ?? 0;
      const native = clean.match(script)?.length ?? 0;
      return letters > 0 && native / letters < 0.35;
    }).map(([part]) => part);
    if (wrong.length) return [`write the ${wrong.join(" and ")} in ${language} (using its own script), not in English`];
  } else if (lang === "spanish") {
    const es = text.match(ES_WORDS)?.length ?? 0;
    const en = text.match(EN_WORDS)?.length ?? 0;
    if (es < 3 || es <= en) return [`write the subject and body in Spanish, not in English`];
  }
  return [];
}
