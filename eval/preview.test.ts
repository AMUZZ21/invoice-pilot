// Excel preview route. These tests need the real `xlsx` and `papaparse` packages (npm install); the dependency-free
// guards (ZIP bombs, body limit, Base64, record counting) are tested separately in upload-guards.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import Papa from "papaparse";
import { POST } from "../src/app/api/preview/route";
import { parseInvoices, parseSpreadsheet } from "../src/lib/invoices";

const TODAY = "2026-12-12";
const HEAD = ["invoice_id", "client", "email", "amount", "due_date", "currency", "status"];
const invoiceRows = (n: number) => Array.from({ length: n }, (_, i) => [`INV-${i + 1}`, `Client ${i + 1}`, `c${i + 1}@x.example`, 100 + i + 1, "2026-11-01", "USD", "sent"]);
const book = (sheets: { name: string; rows: (string | number)[][] }[]) => {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.rows), s.name);
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
};
const b64 = (buf: Buffer) => buf.toString("base64");
const call = (body: unknown) => POST(new Request("http://x/api/preview", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
const preview = async (buf: Buffer, filename = "sheet.xlsx") => { const res = await call({ fileBase64: b64(buf), filename, today: TODAY }); return { res, json: await res.json() }; };

for (const n of [100, 250, 500]) {
  test(`${n}-row workbook: every row is returned, counted, and parses to ${n} invoices`, async () => {
    const { res, json } = await preview(book([{ name: "Invoices", rows: [HEAD, ...invoiceRows(n)] }]));
    assert.equal(res.status, 200);
    assert.equal(json.rows, n);
    assert.equal(Papa.parse(json.csv, { header: true, skipEmptyLines: "greedy" }).data.length, n, "same count as the real CSV parser");
    const parsed = parseInvoices(json.csv, TODAY);
    assert.equal(parsed.invoices.length, n); assert.equal(parsed.skipped.length, 0);
  });
}

test("more than 500 invoices: all rows are previewed, the agent's 500-row limit is reported, not hidden", async () => {
  const { json } = await preview(book([{ name: "Invoices", rows: [HEAD, ...invoiceRows(600)] }]));
  assert.equal(json.rows, 600); assert.equal(json.truncated, false);
  const parsed = parseInvoices(json.csv, TODAY);
  assert.equal(parsed.invoices.length, 500);
  assert.ok(parsed.skipped.some((s) => /first 500/.test(s)));
});

test("quoted values with commas and line breaks count as ONE row each, and survive the round trip", async () => {
  const rows = [HEAD, ["INV-1", "Acme\nHoldings, Ltd", "a@x.example", 10, "2026-11-01", "USD", "sent"], ["INV-2", 'He said "hi"', "b@x.example", 20, "2026-11-02", "USD", "sent"]];
  const { json } = await preview(book([{ name: "Invoices", rows }]));
  assert.ok(json.csv.split("\n").length > 3, "the CSV has more physical lines than records");
  assert.equal(json.rows, 2);
  const inv = parseInvoices(json.csv, TODAY).invoices;
  assert.equal(inv[0].client, "Acme\nHoldings, Ltd"); assert.equal(inv[1].client, 'He said "hi"');
});

test("multiple worksheets: only the first is imported, and the response says so", async () => {
  const { json } = await preview(book([{ name: "Invoices", rows: [HEAD, ...invoiceRows(3)] }, { name: "Archive", rows: [HEAD, ...invoiceRows(50)] }]));
  assert.equal(json.sheet, "Invoices"); assert.equal(json.sheetCount, 2); assert.equal(json.rows, 3);
});

test("missing required columns: the data is shown and a clear warning explains what is missing", async () => {
  const { res, json } = await preview(book([{ name: "Invoices", rows: [["id", "name"], ["1", "A"]] }]));
  assert.equal(res.status, 200); assert.match(json.warning, /Missing column\(s\): invoice_id, client, email, amount, due_date/);
});

test("empty workbook: refused with a clear message (or shown as 0 rows with a warning), never a crash", async () => {
  const { res, json } = await preview(book([{ name: "Invoices", rows: [] }]));
  assert.ok(res.status === 400 || (json.rows === 0 && !!json.warning), JSON.stringify(json));
});

test("corrupted files are refused: random bytes, a truncated workbook, and a fake .xlsx that is plain text", async () => {
  const real = book([{ name: "Invoices", rows: [HEAD, ...invoiceRows(20)] }]);
  const cases: [string, Buffer][] = [
    ["truncated", real.subarray(0, Math.floor(real.length / 2))],
    ["zip header + garbage", Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(2000, 7)])],
    ["plain text", Buffer.from("invoice_id,client\nA,B\n".repeat(20))],
  ];
  for (const [name, buf] of cases) { const { res, json } = await preview(buf); assert.equal(res.status, 400, name); assert.match(json.error, /Could not read that Excel file/, name); }
});

test("invalid Base64, a missing file, a wrong extension and a non-object body are all refused with 400", async () => {
  assert.equal((await call({ fileBase64: "not base64!!", filename: "a.xlsx" })).status, 400);
  assert.equal((await call({ fileBase64: "QUJD", filename: "a.pdf" })).status, 400);
  assert.equal((await call({ filename: "a.xlsx" })).status, 400);
  assert.equal((await call("[1,2,3]")).status, 400);
  assert.equal((await call("{broken")).status, 400);
});

test("an oversized upload is rejected with 413 while streaming, before it is parsed", async () => {
  const huge = `{"filename":"big.xlsx","fileBase64":"${"A".repeat(13_000_000)}"}`;
  assert.equal((await call(huge)).status, 413);
});

test("the preview is exactly what the agent processes (preview CSV parses identically to the uploaded workbook)", async () => {
  const buf = book([{ name: "Invoices", rows: [HEAD, ...invoiceRows(40), ["INV-X", "Bad Amount", "bad@x.example", "oops", "2026-11-01", "USD", "sent"]] }]);
  const { json } = await preview(buf);
  assert.deepEqual(parseInvoices(json.csv, TODAY), parseSpreadsheet(buf, "sheet.xlsx", TODAY));
});
