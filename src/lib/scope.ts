import type { Invoice } from "./invoices";

/**
 * Turns the user's free-text request into a SAFE restriction of the job, in code.
 *
 * The server has already decided which invoices are eligible (paid, disputed, not due, bad email,
 * already reminded...). This step can only NARROW that set, never widen it, and it never guesses:
 * a name it cannot match, an ambiguous name, or an unknown invoice id stops the job with a clear
 * message instead of silently chasing everyone.
 *
 * Understands: invoice ids; client names (full, or a distinctive first word); exclusions
 * ("except", "skip", "don't chase", "but not"); amount filters ("over $5,000", "under 1k",
 * "between 1000 and 5000"); age filters ("more than 60 days overdue", "at least 2 weeks late");
 * and "top N largest" / "N oldest".
 */
export type ScopeResult = {
  targets: Invoice[];
  /** Human-readable description of what was applied, shown in the progress list. */
  applied: string[];
  /** Reasons the job should stop and ask. */
  problems: string[];
};

const NEG = /(?<![a-z0-9-])(except|excluding|exclude|skip|skipping|ignore|ignoring|without|not|don t|dont|do not|never|other than|leave out|leaving out|but|apart from|besides|hold off on|hold off|omit|remove|drop|no reminders? (?:for|to)|no emails? (?:for|to))(?![a-z0-9-])/g;
const POS = /(?<![a-z0-9-])(only|just|solely|focus on|limit to|restrict to)(?![a-z0-9-])/g;
const LEGAL = new Set(["ltd", "limited", "llc", "inc", "incorporated", "co", "corp", "corporation", "pvt", "private", "plc", "llp", "gmbh", "and"]);
const GENERIC = new Set(["the", "new", "old", "first", "best", "great", "global", "national", "general", "united", "american", "royal", "prime", "smart", "bright", "blue", "green", "red", "pacific", "atlantic", "north", "south", "east", "west", "city", "metro"]);
const NOT_A_NAME = new Set(["friendly", "firm", "final", "polite", "formal", "english", "hindi", "telugu", "tamil", "spanish", "gmail", "inr", "usd", "eur", "gbp", "overdue", "invoices", "invoice", "clients", "client", "those", "these", "the", "this", "that", "everyone", "everything", "anyone", "anything", "all", "emails", "email", "reminders", "reminder", "a", "an", "one", "two", "three"]);

const NUMBERS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** "just the big ones" has no number to apply, so the job asks instead of chasing everyone. */
const VAGUE = /\b(?:only|just)\s+(?:(?:chase|remind|email)\s+)?(?:the\s+)?(big|bigger|large|larger|small|smaller|old|older|new|newer|recent)\s+(?:ones|invoices|clients|accounts)\b/i;

type Bound = { v: number; strict: boolean };
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const norm = (s: string) => s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9\-\s]/g, " ").replace(/\s+/g, " ").trim();
/** Length-preserving fold, so indexes stay valid for cue detection. */
const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9\-\s]/g, " ");
const wordRe = (p: string) => new RegExp(`(?<![a-z0-9-])${esc(p)}(?![a-z0-9-])`, "g");
const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const unitDays = (u: string) => (u.startsWith("week") ? 7 : u.startsWith("month") ? 30 : u.startsWith("year") ? 365 : 1);
const mult = (s?: string) => { const x = (s ?? "").toLowerCase(); return x === "k" || x === "thousand" ? 1e3 : /^(lakhs?|l)$/.test(x) ? 1e5 : x === "m" || x === "million" ? 1e6 : 1; };
const toNum = (s: string) => Number(s.replace(/,/g, ""));

/** Distinctive form of a client name: lower-case, no punctuation or legal suffix ("Foxglove Foods Ltd." -> ["foxglove","foods"]). */
function coreName(client: string): string[] {
  const t = norm(client).split(" ").filter(Boolean);
  const core = t.filter((w) => !LEGAL.has(w));
  return core.length ? core : t;
}

/** Exclusions worded around the name: "leave X alone", "leave out X", "X can wait". */
const AFTER = /^(?:\s+[a-z0-9-]+){0,3}?\s+(?:alone|out|off|can wait|for now|for later)(?![a-z0-9-])/;

function modeAt(folded: string, idx: number, len = 0): "include" | "exclude" {
  if (len) {
    const rest = folded.slice(idx + len);
    if (/(?<![a-z])leave\s+(?:[a-z0-9-]+\s+){0,3}$/.test(folded.slice(0, idx)) && AFTER.test(rest)) return "exclude";
    if (/^(?:\s+[a-z0-9-]+){0,2}?\s+can wait(?![a-z])/.test(rest)) return "exclude";
  }
  let best = -1; let mode: "include" | "exclude" = "include";
  for (const [re, m] of [[NEG, "exclude"], [POS, "include"]] as const) {
    re.lastIndex = 0; let x: RegExpExecArray | null;
    while ((x = re.exec(folded))) { const end = x.index + x[0].length; if (end <= idx && end >= best) { best = end; mode = m; } }
  }
  return mode;
}

export function parseScope(request: string, eligible: Invoice[], all: Invoice[] = eligible): ScopeResult {
  const applied: string[] = []; const problems: string[] = [];
  const clauses = request.split(/[.;!?\n]+/).map((c) => c.trim()).filter(Boolean);

  // Index the sheet. Names and ids are matched against ALL rows so a named-but-skipped invoice is reported, not ignored.
  const ids = new Map(all.map((i) => [i.id.toLowerCase(), i.id]));
  const prefixes = new Set(all.map((i) => i.id.match(/^([A-Za-z]+)-\d+$/)?.[1].toLowerCase()).filter(Boolean) as string[]);
  const clientNames = Array.from(new Set(all.map((i) => i.client)));
  const cores = new Map(clientNames.map((c) => [c, coreName(c)]));
  const firstTokenOwners = new Map<string, string[]>();
  for (const [c, t] of cores) { const f = t[0]; if (f) firstTokenOwners.set(f, [...(firstTokenOwners.get(f) ?? []), c]); }

  const includeIds = new Set<string>(); const excludeIds = new Set<string>();
  const includeClients = new Set<string>(); const excludeClients = new Set<string>();
  const B: Record<"amt" | "days", { min?: Bound; max?: Bound }> = { amt: {}, days: {} };
  let topN: number | undefined, oldestN: number | undefined;
  const ambiguous: string[] = []; const unmatched: string[] = []; const unknownIds: string[] = [];

  const addBound = (kind: "amt" | "days", side: "min" | "max", b: Bound, inverted: boolean) => {
    if (inverted) { side = side === "min" ? "max" : "min"; b = { v: b.v, strict: !b.strict }; }
    const cur = B[kind][side];
    if (side === "min") { if (!cur || b.v > cur.v || (b.v === cur.v && b.strict)) B[kind].min = b; }
    else if (!cur || b.v < cur.v || (b.v === cur.v && b.strict)) B[kind].max = b;
  };

  for (const raw of clauses) {
    const c = norm(raw);

    // ---- invoice ids ----
    for (const [low, real] of ids) {
      const re = wordRe(low); let m: RegExpExecArray | null;
      while ((m = re.exec(c))) (modeAt(c, m.index, m[0].length) === "exclude" ? excludeIds : includeIds).add(real);
    }
    // An id-shaped token that is not in the sheet must stop the job when it was meant as a target.
    for (const m of c.matchAll(/(?<![a-z0-9-])([a-z]+)-(\d+)(?![a-z0-9-])/g)) {
      if (prefixes.has(m[1]) && !ids.has(m[0]) && modeAt(c, m.index ?? 0) === "include") unknownIds.push(m[0].toUpperCase());
    }

    // ---- clients: full core name, else a distinctive first word that belongs to exactly one client ----
    const matchedClients = new Set<string>();
    for (const [client, t] of cores) {
      const m = wordRe(t.join(" ")).exec(c);
      if (m) { (modeAt(c, m.index, m[0].length) === "exclude" ? excludeClients : includeClients).add(client); matchedClients.add(client); }
    }
    for (const [tok, owners] of firstTokenOwners) {
      if (tok.length < 4 || GENERIC.has(tok)) continue;
      const m = wordRe(tok).exec(c); if (!m) continue;
      if (owners.some((o) => matchedClients.has(o))) continue;
      if (owners.length === 1) { (modeAt(c, m.index, m[0].length) === "exclude" ? excludeClients : includeClients).add(owners[0]); matchedClients.add(owners[0]); }
      else ambiguous.push(`"${tok}" could mean ${owners.slice(0, 4).join(" or ")}. Please use the full client name.`);
    }
    // A capitalised name after "only/just" that matches nothing in the sheet: stop and ask, never guess.
    const nm = /\b(?:[Oo]nly|[Jj]ust)\s+(?:(?:chase|remind|email|contact|for|to)\s+)*([A-Z][\w&'.-]*(?:\s+[A-Z&][\w&'.-]*){0,3})/.exec(raw);
    if (nm) {
      const words = norm(nm[1]).split(" ").filter(Boolean);
      const known = words.every((w) => NOT_A_NAME.has(w)) || /^[a-z]+-\d+$/.test(words[0] ?? "") || words.some((w) => firstTokenOwners.has(w)) || [...cores.values()].some((t) => words.every((w) => t.includes(w)));
      if (!known && !matchedClients.size) unmatched.push(nm[1]);
    }

    // ---- numeric filters, on a working copy so a span is never matched twice ----
    let t = " " + raw.toLowerCase().replace(/(\d),(?=\d{3}(?!\d))/g, "$1") + " ";
    // "two months" -> "2 months", only in front of a time unit so client names are untouched.
    t = t.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?=\s+(?:days?|weeks?|months?|years?)\b)/g, (w) => String(NUMBERS.indexOf(w) + 1));
    const inverted = (idx: number) => modeAt(fold(t), idx) === "exclude";
    const take = (re: RegExp, fn: (m: RegExpExecArray) => boolean | void) => {
      re.lastIndex = 0; let x: RegExpExecArray | null; const spans: Array<[number, number]> = [];
      while ((x = re.exec(t))) { if (fn(x) !== false) spans.push([x.index, x.index + x[0].length]); if (!x[0].length) re.lastIndex++; }
      for (const [a, b] of spans) t = t.slice(0, a) + " ".repeat(b - a) + t.slice(b);
    };
    const DU = "(days?|weeks?|months?|years?)";
    const AM = "(?:[$₹€£]|usd|inr|rs\\.?|eur|gbp)?\\s*(\\d+(?:\\.\\d+)?)\\s*(k|thousand|lakhs?|l|million|m)?(?![a-z])(?!\\d)";
    // A number followed by a time unit or a count word is not an amount ("at least 2 reminders", "over 60 days").
    const notAmount = (end: number) => /^\s*(days?|weeks?|months?|years?|reminders?|emails?|times?|invoices?|clients?|follow)/.test(t.slice(end));
    // Age filters need an age context, so "pay within 7 days" / "give them at least 7 days" are not read as filters.
    const ageCtx = (m: RegExpExecArray) => /older|newer|younger/.test(m[0]) || /^\s*(overdue|late|old\b|past due|outstanding|delinquent|\+)/.test(t.slice(m.index + m[0].length)) || /(overdue|late|outstanding)\s*(by|for)?\s*$/.test(t.slice(Math.max(0, m.index - 20), m.index));

    take(new RegExp(`between\\s*${AM}\\s*(?:and|to|-)\\s*${AM}`, "g"), (m) => {
      if (notAmount(m.index + m[0].length)) return false;
      const a = toNum(m[1]) * mult(m[2]); const b = toNum(m[3]) * mult(m[4]);
      addBound("amt", "min", { v: Math.min(a, b), strict: false }, false); addBound("amt", "max", { v: Math.max(a, b), strict: false }, false);
    });
    // days: upper bounds first, so "no more than 30 days" is not read as a minimum
    take(new RegExp(`(?:no more than|not more than|at most|less than|under|fewer than|newer than|younger than)\\s*(\\d+)\\s*${DU}`, "g"), (m) => {
      if (!ageCtx(m)) return false;
      addBound("days", "max", { v: Number(m[1]) * unitDays(m[2]), strict: /less than|under|fewer than|newer than|younger than/.test(m[0]) }, inverted(m.index));
    });
    take(new RegExp(`(?:more than|over|older than|at least|longer than|exceeding|greater than|beyond)\\s*(\\d+)\\s*${DU}`, "g"), (m) => {
      if (!ageCtx(m)) return false;
      addBound("days", "min", { v: Number(m[1]) * unitDays(m[2]), strict: !/at least/.test(m[0]) }, inverted(m.index));
    });
    take(new RegExp(`(\\d+)\\s*\\+\\s*${DU}|(\\d+)\\s*${DU}\\s*(?:or more|and older|and over)`, "g"), (m) => {
      if (!ageCtx(m)) return false;
      addBound("days", "min", { v: Number(m[1] ?? m[3]) * unitDays(m[2] ?? m[4]), strict: false }, inverted(m.index));
    });
    // amounts
    take(new RegExp(`(?:no more than|not more than|at most|up to|maximum of|max|under|below|less than|smaller than|cheaper than)\\s*${AM}`, "g"), (m) => {
      if (notAmount(m.index + m[0].length)) return false;
      addBound("amt", "max", { v: toNum(m[1]) * mult(m[2]), strict: /under|below|less than|smaller|cheaper/.test(m[0]) }, inverted(m.index));
    });
    take(new RegExp(`(?:at least|minimum of|min|over|above|more than|greater than|exceeding|larger than|bigger than)\\s*${AM}`, "g"), (m) => {
      if (notAmount(m.index + m[0].length)) return false;
      addBound("amt", "min", { v: toNum(m[1]) * mult(m[2]), strict: !/at least|minimum|min\b/.test(m[0]) }, inverted(m.index));
    });
    // extremes
    take(/(?:top|largest|biggest|highest)\s*(\d+)|(\d+)\s*(?:largest|biggest|highest)/g, (m) => { topN = Number(m[1] ?? m[2]); });
    take(/(?:oldest|most overdue|longest overdue)\s*(\d+)|(\d+)\s*(?:oldest|most overdue)/g, (m) => { oldestN = Number(m[1] ?? m[2]); });
  }

  // ---- problems first: never guess ----
  const vague = VAGUE.exec(request);
  if (vague) problems.push(`How should I define "${vague[1].toLowerCase()}"? Give a number, for example "over 10000" or "more than 60 days overdue".`);
  problems.push(...ambiguous);
  for (const id of new Set(unknownIds)) problems.push(`Invoice ${id} is not in the sheet.`);
  for (const u of unmatched) {
    const w = norm(u).split(" ")[0] ?? "";
    const near = clientNames.filter((c) => coreName(c).some((x) => w.length >= 3 && (x.startsWith(w.slice(0, 3)) || w.startsWith(x.slice(0, 3))))).slice(0, 3);
    problems.push(`I couldn't match "${u}" to any client in the sheet.${near.length ? ` Did you mean ${near.join(" or ")}?` : ` Clients in this sheet include: ${clientNames.slice(0, 5).join(", ")}.`}`);
  }
  if (problems.length) return { targets: [], applied, problems };

  // ---- apply: start from the server's eligible set, narrow only ----
  let set = eligible.slice();
  if (includeIds.size || includeClients.size) {
    set = set.filter((i) => includeIds.has(i.id) || includeClients.has(i.client));
    applied.push(`only ${[...includeClients, ...includeIds].join(", ")}`);
    const idsNotChaseable = [...includeIds].filter((id) => !eligible.some((e) => e.id === id));
    const clientsNone = [...includeClients].filter((c) => !eligible.some((e) => e.client === c));
    if (idsNotChaseable.length) applied.push(`named but not chaseable: ${idsNotChaseable.slice(0, 5).join(", ")} (see skipped reasons)`);
    if (clientsNone.length) applied.push(`no chaseable invoices for: ${clientsNone.join(", ")} (see skipped reasons)`);
  }
  if (excludeIds.size || excludeClients.size) {
    set = set.filter((i) => !excludeIds.has(i.id) && !excludeClients.has(i.client));
    applied.push(`excluding ${[...excludeClients, ...excludeIds].join(", ")}`);
  }
  const multi = new Set(all.map((i) => i.currency)).size > 1;
  const own = multi ? " (in each invoice's own currency)" : "";
  const { amt, days } = B;
  if (amt.min) { const b = amt.min; set = set.filter((i) => (b.strict ? i.amount > b.v : i.amount >= b.v)); applied.push(`amount ${b.strict ? ">" : "≥"} ${fmt(b.v)}${own}`); }
  if (amt.max) { const b = amt.max; set = set.filter((i) => (b.strict ? i.amount < b.v : i.amount <= b.v)); applied.push(`amount ${b.strict ? "<" : "≤"} ${fmt(b.v)}${own}`); }
  if (days.min) { const b = days.min; set = set.filter((i) => (b.strict ? i.daysOverdue > b.v : i.daysOverdue >= b.v)); applied.push(`${b.strict ? "more than" : "at least"} ${b.v} days overdue`); }
  if (days.max) { const b = days.max; set = set.filter((i) => (b.strict ? i.daysOverdue < b.v : i.daysOverdue <= b.v)); applied.push(`${b.strict ? "less than" : "at most"} ${b.v} days overdue`); }
  if (topN) { set = set.slice().sort((a, b) => b.amount - a.amount).slice(0, topN); applied.push(`the ${topN} largest by amount`); }
  if (oldestN) { set = set.slice().sort((a, b) => b.daysOverdue - a.daysOverdue).slice(0, oldestN); applied.push(`the ${oldestN} most overdue`); }

  if (!set.length && eligible.length) problems.push(`No chaseable invoice matches: ${applied.join("; ") || "that request"}. ${eligible.length} invoice(s) are eligible right now; adjust the request and run again.`);
  return { targets: set, applied, problems };
}
