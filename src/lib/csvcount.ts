/**
 * Number of DATA records (header excluded) in CSV text. Unlike counting lines, it understands quoted fields, so a client
 * name or note with a comma, a quote or a line break inside quotes still counts as one record. All-blank records are
 * ignored, matching Papa Parse's skipEmptyLines "greedy", which is what the server parser uses.
 * Dependency-free so the browser can use it for pasted text and the server for Excel previews.
 */
export function countRecords(csv: string): number {
  const text = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
  const delim = guessDelimiter(text);
  let total = 0, hasContent = false, inQuotes = false, fieldStart = true;
  const end = () => { if (hasContent) total++; hasContent = false; fieldStart = true; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') { if (text[i + 1] === '"') { i++; hasContent = true; } else inQuotes = false; }
      else if (!/\s/.test(c)) hasContent = true;
    } else if (c === '"' && fieldStart) { inQuotes = true; fieldStart = false; }
    else if (c === delim) fieldStart = true;
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; end(); }
    else { fieldStart = false; if (!/\s/.test(c)) hasContent = true; }
  }
  end();
  return Math.max(0, total - 1);
}

/** Pasted sheets are often tab-separated (copied from Excel) or semicolon-separated; pick from the header line like Papa does. */
function guessDelimiter(text: string): string {
  const header = text.split(/\r?\n/, 1)[0] ?? "";
  let best = ",", bestN = 0;
  for (const d of [",", "\t", ";", "|"]) { const n = header.split(d).length - 1; if (n > bestN) { best = d; bestN = n; } }
  return best;
}
