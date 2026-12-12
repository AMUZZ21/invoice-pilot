// Tiny in-memory limiter that protects the free LLM quota on the public demo. Enforced only in production.
const hits = new Map<string, number[]>();
export function allow(req: Request, limit = Number(process.env.RATE_LIMIT_RUNS ?? 30), windowMs = 10 * 60_000): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) { hits.set(ip, recent); return false; }
  recent.push(now); hits.set(ip, recent);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  return true;
}
