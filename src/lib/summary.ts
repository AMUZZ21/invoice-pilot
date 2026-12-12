// The result summary is built by code, not by the model: a model reply could paste whole emails into it,
// answer in the wrong language, or claim drafts were saved when they were not.
/** Invoice numbers named in the request (like INV-999) that share a prefix with the sheet but are not in it. */
export function unknownIds(request: string, ids: string[]): string[] {
  const prefixes = new Set(ids.map((id) => id.match(/^([A-Za-z]+)-\d+$/)?.[1].toUpperCase()).filter(Boolean));
  const known = new Set(ids.map((id) => id.toUpperCase()));
  const named = (request.match(/\b[A-Za-z]+-\d+\b/g) ?? []).map((s) => s.toUpperCase());
  return Array.from(new Set(named.filter((s) => prefixes.has(s.split("-")[0]) && !known.has(s))));
}

export type SummaryInput = {
  drafted: number; undrafted: string[]; excluded: number; badRows: number; unknown: string[];
  /** Batch-processing fields (all optional so older callers keep working). */
  total?: number; remaining?: number; failed?: { id: string; error: string }[]; waitMs?: number;
};

export function buildSummary(c: SummaryInput): string {
  const partial = (c.remaining ?? 0) > 0;
  const wait = c.waitMs ? Math.max(1, Math.round(c.waitMs / 1000)) : 0;
  return [
    c.total ? `Drafts ready: ${c.drafted} of ${c.total} to chase.` : `Drafts ready: ${c.drafted}.`,
    partial && wait ? `Paused: the AI model's per-minute limit was reached. It will continue by itself in about ${wait}s; your finished drafts are saved.` : "",
    partial && !wait ? `${c.remaining} invoice(s) still to draft. Your finished drafts are saved; continue to process the rest.` : "",
    c.failed?.length ? `Could not be drafted after several attempts (handle by hand): ${c.failed.map((f) => f.id).join(", ")}` : "",
    !c.failed && c.undrafted.length ? `Not drafted, run again: ${c.undrafted.join(", ")}` : "",
    c.excluded ? `Skipped on purpose: ${c.excluded} (reasons below).` : "",
    c.badRows ? `Rows that could not be read: ${c.badRows}.` : "",
    c.unknown.length ? `Not found in the sheet: ${c.unknown.join(", ")}` : "",
    c.drafted && !partial ? "Review and approve each draft. Nothing has been sent." : "",
    c.drafted && partial ? "Nothing has been sent." : "",
  ].filter(Boolean).join("\n");
}
