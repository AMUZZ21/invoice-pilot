import { importSpreadsheet, parseInvoices } from "@/lib/invoices";
import { countRecords } from "@/lib/csvcount";
import { BodyTooLarge, base64Bytes, isBase64, readJsonLimited } from "@/lib/body";

export const runtime = "nodejs";
const MAX_FILE_BYTES = 9 * 1024 * 1024;
const MAX_BODY_BYTES = Math.ceil((MAX_FILE_BYTES * 4) / 3) + 4096;   // Base64 is 4/3 the size, plus a little JSON

/**
 * Turns an uploaded Excel file into the same CSV text the run will read, so the page can show it in the sheet box.
 * It only converts; nothing is stored and nothing is drafted. The body size is capped while it streams in, before any
 * JSON parsing, and the workbook is checked for ZIP-bomb sizes before a spreadsheet library opens it.
 */
export async function POST(req: Request) {
  let b: any;
  try { b = await readJsonLimited(req, MAX_BODY_BYTES); }
  catch (e) {
    if (e instanceof BodyTooLarge) return Response.json({ error: "Spreadsheet is too large (maximum 9 MB)." }, { status: 413 });
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!b || typeof b !== "object" || typeof b.fileBase64 !== "string" || !b.fileBase64) return Response.json({ error: "No file received." }, { status: 400 });
  if (!isBase64(b.fileBase64)) return Response.json({ error: "The file data is not valid Base64." }, { status: 400 });
  if (base64Bytes(b.fileBase64) > MAX_FILE_BYTES) return Response.json({ error: "Spreadsheet is too large (maximum 9 MB)." }, { status: 413 });
  const filename = String(b.filename ?? "upload.xlsx").slice(0, 200);
  const today = typeof b.today === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.today) ? b.today : new Date().toISOString().slice(0, 10);
  try {
    const imp = importSpreadsheet(Buffer.from(b.fileBase64, "base64"), filename);
    // Dry-run the real parser so a missing column is shown now, not only after pressing Chase.
    let warning: string | undefined;
    try { parseInvoices(imp.csv, today); } catch (e: any) { warning = e.message; }
    return Response.json({ csv: imp.csv, rows: countRecords(imp.csv), sheet: imp.sheet, sheetCount: imp.sheetCount, truncated: imp.truncated, warning });
  } catch (e: any) {
    return Response.json({ error: `Could not read that Excel file: ${e.message}` }, { status: 400 });
  }
}
