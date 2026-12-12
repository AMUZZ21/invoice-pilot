// The result summary is built by code, not by the model: a model reply could paste whole emails into it,
// answer in the wrong language, or claim drafts were saved when they were not.
/** Invoice numbers named in the request (like INV-999) that share a prefix with the sheet but are not in it. */
export function unknownIds(request: string, ids: string[]): string[] {
  const prefixes = new Set(ids.map((id) => id.match(/^([A-Za-z]+)-\d+$/)?.[1].toUpperCase()).filter(Boolean));
  const known = new Set(ids.map((id) => id.toUpperCase()));
  const named = (request.match(/\b[A-Za-z]+-\d+\b/g) ?? []).map((s) => s.toUpperCase());
  return Array.from(new Set(named.filter((s) => prefixes.has(s.split("-")[0]) && !known.has(s))));
}

export function buildSummary(c: { drafted: number; undrafted: string[]; excluded: number; badRows: number; unknown: string[] }): string {
  return [
    `Drafts ready: ${c.drafted}.`,
    c.undrafted.length ? `Not drafted, run again: ${c.undrafted.join(", ")}` : "",
    c.excluded ? `Skipped on purpose: ${c.excluded} (reasons below).` : "",
    c.badRows ? `Rows that could not be read: ${c.badRows}.` : "",
    c.unknown.length ? `Not found in the sheet: ${c.unknown.join(", ")}` : "",
    c.drafted ? "Review and approve each draft. Nothing has been sent." : "",
  ].filter(Boolean).join("\n");
}
