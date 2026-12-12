import type { Invoice } from "./invoices";

// Real external API: Frankfurter (ECB reference rates), free, no API key.
// https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR
// Works for any pair of the ~30 currencies the ECB publishes. Anything else fails safe (see below).
type Rate = { rate: number; date: string; at: number };
const cache = new Map<string, Rate>();
const TTL_MS = 60 * 60 * 1000;
export const _clearFxCache = () => cache.clear();
const round2 = (n: number) => Math.round(n * 100) / 100;

export async function fxRate(from: string, to: string): Promise<{ rate: number; date: string; cached: boolean }> {
  if (!/^[A-Z]{3}$/.test(from)) throw new Error(`"${from}" is not a 3-letter currency code`);
  if (!/^[A-Z]{3}$/.test(to)) throw new Error(`"${to}" is not a 3-letter currency code`);
  if (from === to) return { rate: 1, date: "", cached: true };
  const key = `${from}>${to}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return { rate: hit.rate, date: hit.date, cached: true };
  const res = await fetch(`https://api.frankfurter.dev/v1/latest?base=${from}&symbols=${to}`, { signal: AbortSignal.timeout(6000), headers: { Accept: "application/json" } });
  if (res.status === 404 || res.status === 422) throw new Error(`no ECB reference rate for ${from} to ${to}`);
  if (!res.ok) throw new Error(`rate service returned HTTP ${res.status}`);
  const j: any = await res.json();
  const rate = Number(j?.rates?.[to]);
  if (!Number.isFinite(rate) || rate <= 0 || typeof j?.date !== "string") throw new Error("rate service returned an unexpected response");
  cache.set(key, { rate, date: j.date, at: Date.now() });
  return { rate, date: j.date, cached: false };
}

/** Kept for existing callers: rate from any currency into INR. */
export const fxToInr = (from: string) => fxRate(from, "INR");

/** Tool body. Never throws: a failed lookup becomes an instruction to continue without a conversion. */
export async function convertCurrencyTool(inv: Invoice, home: string): Promise<string> {
  if (inv.currency === home) return `Invoice is already in ${home}. Do not mention a currency conversion.`;
  try {
    const r = await fxRate(inv.currency, home);
    const eq = round2(inv.amount * r.rate);
    return JSON.stringify({
      invoice_id: inv.id, from: inv.currency, to: home, rate: r.rate, rate_date: r.date,
      home_equivalent: eq, [`${home.toLowerCase()}_equivalent`]: eq,
      source: "ECB reference rate via frankfurter.dev",
      note: `Indicative only. The invoice amount stays in its own currency. If you also mention the ${home} figure, say it is approximate and give the rate date.`,
    });
  } catch (e: any) {
    return `FX_RATE_UNAVAILABLE (${e?.message ?? "unknown error"}). Do not mention an equivalent in ${home} in this email; continue without it and say so in your summary.`;
  }
}
