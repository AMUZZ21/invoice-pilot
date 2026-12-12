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
export async function convertCurrencyTool(inv: Invoice, home = "INR"): Promise<string> {
  if (inv.currency === home) return `Invoice is already in ${home}. Do not mention a currency conversion.`;
  try {
    const r = await fxRate(inv.currency, home);
    const eq = round2(inv.amount * r.rate);
    return JSON.stringify({
      invoice_id: inv.id, from: inv.currency, to: home, rate: r.rate, rate_date: r.date,
      home_equivalent: eq, [`${home.toLowerCase()}_equivalent`]: eq,
      source: "ECB reference rate via frankfurter.dev",
      note: `Indicative only. If you mention the ${home} figure, say it is approximate and give the rate date.`,
    });
  } catch (e: any) {
    return `FX_RATE_UNAVAILABLE (${e?.message ?? "unknown error"}). Do not mention an equivalent in ${home} in this email; continue without it and say so in your summary.`;
  }
}

export type OverdueSummary = {
  home: string;
  byCurrency: Record<string, number>;      // exactly what is owed, per currency, never mixed
  total: number;                           // everything that could be converted, in the home currency
  missing: string[];                       // currencies with no rate: left out of `total`, never guessed
  rates: { from: string; rate: number; date: string }[];
};

/** Overdue money per currency, plus one approximate total in the home currency using live ECB rates. */
export async function summariseOverdue(invoices: Invoice[], home = "INR"): Promise<OverdueSummary> {
  const byCurrency: Record<string, number> = {};
  for (const i of invoices) if (i.status !== "paid" && i.daysOverdue > 0) byCurrency[i.currency] = round2((byCurrency[i.currency] ?? 0) + i.amount);
  const others = Object.keys(byCurrency).filter((c) => c !== home);
  const results = await Promise.allSettled(others.map((c) => fxRate(c, home)));
  let total = byCurrency[home] ?? 0; const missing: string[] = []; const rates: OverdueSummary["rates"] = [];
  results.forEach((r, k) => {
    const cur = others[k];
    if (r.status === "fulfilled") { total += byCurrency[cur] * r.value.rate; rates.push({ from: cur, rate: r.value.rate, date: r.value.date }); }
    else missing.push(cur);
  });
  return { home, byCurrency, total: round2(total), missing, rates };
}
