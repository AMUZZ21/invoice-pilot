import Papa from "papaparse";
import * as XLSX from "xlsx";
import { assertSafeWorkbook } from "./zipguard";
import { countRecords } from "./csvcount";
export type Profile = { business: string; upiId: string; lateFeePercent: number; signature: string; equivalentCurrency?: string };
export type History = Record<string, { last: string; count: number }>;
export type Stage = "not_due" | "friendly" | "firm" | "final";
export type Invoice = {
  id: string; client: string; email: string; amount: number; currency: string;
  dueDate: string; status: string; daysOverdue: number; stage: Stage;
};
export type Draft = { invoice_id: string; client: string; email: string; amount: number; currency: string; daysOverdue: number; stage: Stage; subject: string; body: string };
export type Ctx = { today: string; invoices: Invoice[]; skipped: string[]; history: History; profile: Profile; drafts: Draft[]; language?: string };

const toISO = (raw: string): string | null => {
  const s = raw.trim();
  let y: number, mo: number, d: number;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else {
    m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/); // DD-MM-YYYY or DD/MM/YYYY
    if (!m) return null;
    d = +m[1]; mo = +m[2]; y = +m[3];
  }
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
};


const days = (a: string, b: string) => Math.floor((Date.parse(a) - Date.parse(b)) / 86_400_000);
const stageFor = (n: number): Stage => (n <= 0 ? "not_due" : n <= 7 ? "friendly" : n <= 30 ? "firm" : "final");

// Deterministic CSV/XLSX parsing. Papa Parse handles quoted commas, escaped quotes and multiline cells.
export function parseInvoices(csv: string, today: string): { invoices: Invoice[]; skipped: string[] } {
  const parsed = Papa.parse<Record<string, unknown>>(csv, { header: true, skipEmptyLines: "greedy", transformHeader: h => h.trim().toLowerCase().replace(/\s+/g, "_") });
  if (!parsed.meta.fields?.length || !parsed.data.length) throw new Error("The spreadsheet needs a header row and at least one invoice.");
  const head = parsed.meta.fields;
  const need = ["invoice_id", "client", "email", "amount", "due_date"];
  const missing = need.filter(n => !head.includes(n));
  if (missing.length) throw new Error(`Missing column(s): ${missing.join(", ")}. Expected: invoice_id, client, email, amount, due_date (optional: currency, status).`);
  const invoices: Invoice[] = []; const skipped: string[] = []; const seen = new Set<string>();
  const parseErrors = new Map<number,string>();
  parsed.errors.forEach(e => { if (typeof e.row === "number") parseErrors.set(e.row + 2, e.message); });
  parsed.data.slice(0, 500).forEach((row, i) => {
    const rowNo = i + 2;
    if (parseErrors.has(rowNo)) { skipped.push(`Row ${rowNo}: CSV syntax issue (${parseErrors.get(rowNo)}); row ignored`); return; }
    const col = (name: string) => String(row[name] ?? "").trim();
    const id = col("invoice_id"); const amount = Number(col("amount").replace(/[₹$€£,\s]/g, "")); const due = toISO(col("due_date"));
    if (!id) return void skipped.push(`Row ${rowNo}: missing invoice_id`);
    if (seen.has(id)) return void skipped.push(`Row ${rowNo}: duplicate invoice ${id}`);
    if (!Number.isFinite(amount) || amount <= 0) return void skipped.push(`Row ${rowNo} (${id}): amount is not a positive number`);
    if (!due) return void skipped.push(`Row ${rowNo} (${id}): due_date is not a valid date (use YYYY-MM-DD or DD-MM-YYYY)`);
    seen.add(id); const email = col("email"); const overdue = days(today, due);
    invoices.push({ id, client: col("client") || "Client", email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "", amount, currency: (col("currency") || "INR").toUpperCase(), dueDate: due, status: (col("status") || "sent").toLowerCase(), daysOverdue: overdue, stage: stageFor(overdue) });
  });
  if (parsed.data.length > 500) skipped.push(`Only the first 500 data rows are processed; ${parsed.data.length - 500} row(s) ignored.`);
  if (parsed.errors.some(e => typeof e.row !== "number")) skipped.push("CSV parser reported a file-level syntax issue; inspect the uploaded file before sending reminders.");
  return { invoices, skipped };
}

/** Most data rows read from a sheet at all (the agent itself processes at most 500). Protects against enormous workbooks. */
export const SHEET_READ_ROW_CAP = 5000;
export type SheetImport = { csv: string; sheet: string; sheetCount: number; truncated: boolean };

/**
 * First worksheet of a workbook as CSV text, plus facts about what was (and was not) imported. The run and the on-page
 * preview both use this, so what you see is what is processed. Only the FIRST worksheet is ever read.
 */
export function importSpreadsheet(buffer: Buffer, filename: string): SheetImport {
  if (!filename.toLowerCase().endsWith(".xlsx") && !filename.toLowerCase().endsWith(".xls")) throw new Error("Unsupported spreadsheet. Upload .csv, .xlsx or .xls.");
  assertSafeWorkbook(buffer, filename);
  let workbook: XLSX.WorkBook;
  try { workbook = XLSX.read(buffer, { type: "buffer", cellDates: true, dateNF: "yyyy-mm-dd", sheetRows: SHEET_READ_ROW_CAP + 2 }); }
  catch { throw new Error("That file could not be read as a spreadsheet (it may be corrupted)."); }
  const first = workbook.SheetNames[0]; if (!first) throw new Error("Workbook has no sheets.");
  const ws = workbook.Sheets[first];
  if (!ws || !ws["!ref"]) throw new Error(`The first worksheet (“${first}”) is empty.`);
  const range = XLSX.utils.decode_range(ws["!ref"]);
  const cols = range.e.c - range.s.c + 1;
  if (cols > 100) throw new Error(`The first worksheet (“${first}”) has ${cols} columns; an invoice sheet needs about 7.`);
  const csv = XLSX.utils.sheet_to_csv(ws);
  if (csv.length > 2_000_000) throw new Error("The first worksheet is too large to import.");
  return { csv, sheet: first, sheetCount: workbook.SheetNames.length, truncated: countRecords(csv) > SHEET_READ_ROW_CAP };
}

/** Kept for existing callers: just the CSV text. */
export const spreadsheetToCsv = (buffer: Buffer, filename: string) => importSpreadsheet(buffer, filename).csv;

export function parseSpreadsheet(buffer: Buffer, filename: string, today: string) {
  return parseInvoices(spreadsheetToCsv(buffer, filename), today);
}

// Single source of truth for "may we chase this invoice?". Tools enforce it, so the model cannot override it.
export function whyExcluded(inv: Invoice, ctx: Pick<Ctx, "history" | "today">): string | null {
  const h = ctx.history[inv.id];
  if (inv.status === "paid") return "Already paid";
  if (inv.status === "disputed") return "Disputed: resolve with the client first, do not send a reminder";
  if (!["sent", "open", "overdue", "unpaid"].includes(inv.status)) return `Invoice status "${inv.status}" is not eligible for reminders`;
  if (inv.daysOverdue <= 0) return "Not due yet";
  if (!inv.email) return "No valid client email";
  if (h && h.count >= 3) return "Already reminded 3 times: needs a phone call, not another email";
  if (h && days(ctx.today, h.last) < 3) return `Reminded ${Math.max(0, days(ctx.today, h.last))} day(s) ago: waiting before the next one`;
  return null;
}

/** What is overdue, exactly as the sheet states it: one figure per currency. Currencies are never added together or converted. */
export function overdueByCurrency(invoices: Invoice[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of invoices) if (i.status !== "paid" && i.daysOverdue > 0) out[i.currency] = Math.round(((out[i.currency] ?? 0) + i.amount) * 100) / 100;
  return out;
}
