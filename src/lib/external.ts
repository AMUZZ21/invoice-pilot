import type { Invoice } from "./invoices";

// Real external API: Frankfurter (ECB reference rates), free, no API key.
// https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR
type Rate = { rate: number; date: string; at: number };
const cache = new Map<string, Rate>();
const TTL_MS = 60 * 60 * 1000;
export const _clearFxCache = () => cache.clear();

export async function fxToInr(from: string): Promise<{ rate: number; date: string; cached: boolean }> {
  if (!/^[A-Z]{3}$/.test(from)) throw new Error(`"${from}" is not a 3-letter currency code`);
  const hit = cache.get(from);
  if (hit && Date.now() - hit.at < TTL_MS) return { rate: hit.rate, date: hit.date, cached: true };
  const res = await fetch(`https://api.frankfurter.dev/v1/latest?base=${from}&symbols=INR`, { signal: AbortSignal.timeout(6000), headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`rate service returned HTTP ${res.status}`);
  const j: any = await res.json();
  const rate = Number(j?.rates?.INR);
  if (!Number.isFinite(rate) || rate <= 0 || typeof j?.date !== "string") throw new Error("rate service returned an unexpected response");
  cache.set(from, { rate, date: j.date, at: Date.now() });
  return { rate, date: j.date, cached: false };
}

/** Tool body. Never throws: a failed lookup becomes an instruction to continue without a conversion. */
export async function convertCurrencyTool(inv: Invoice): Promise<string> {
  if (inv.currency === "INR") return "Invoice is already in INR. Do not mention a currency conversion.";
  try {
    const r = await fxToInr(inv.currency);
    return JSON.stringify({
      invoice_id: inv.id, from: inv.currency, to: "INR", rate: r.rate, rate_date: r.date,
      inr_equivalent: Math.round(inv.amount * r.rate * 100) / 100,
      source: "ECB reference rate via frankfurter.dev",
      note: "Indicative only. If you mention the INR figure, say it is approximate and give the rate date.",
    });
  } catch (e: any) {
    return `FX_RATE_UNAVAILABLE (${e?.message ?? "unknown error"}). Do not mention an INR equivalent in this email; continue without it and say so in your summary.`;
  }
}
