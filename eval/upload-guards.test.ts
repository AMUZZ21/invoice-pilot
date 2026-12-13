// Upload safety + counting. Dependency-free: runs without the xlsx / papaparse packages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { countRecords } from "../src/lib/csvcount";
import { BodyTooLarge, base64Bytes, isBase64, readJsonLimited } from "../src/lib/body";
import { assertSafeWorkbook, ZIP_LIMITS } from "../src/lib/zipguard";

const H = "invoice_id,client,email,amount,due_date";

// ---- P1: record counting ----
test("countRecords: plain rows (header excluded), with LF, CRLF, trailing newline and a BOM", () => {
  assert.equal(countRecords(`${H}\nA,x,a@b.co,1,2026-01-01\nB,y,b@b.co,2,2026-01-02`), 2);
  assert.equal(countRecords(`${H}\r\nA,x,a@b.co,1,2026-01-01\r\nB,y,b@b.co,2,2026-01-02\r\n`), 2);
  assert.equal(countRecords(`\uFEFF${H}\nA,x,a@b.co,1,2026-01-01\n`), 1);
});
test("countRecords: a line break inside quotes is NOT a new record (physical lines != records)", () => {
  const csv = `${H}\nA,"Acme\nHoldings, Ltd",a@b.co,1,2026-01-01\nB,"Line one\nLine two\nLine three",b@b.co,2,2026-01-02\nC,z,c@b.co,3,2026-01-03`;
  assert.equal(csv.split("\n").filter((l) => l.trim()).length - 1, 6, "the old line count would say 6");
  assert.equal(countRecords(csv), 3);
});
test("countRecords: quoted commas and escaped quotes", () => {
  assert.equal(countRecords(`${H}\nA,"Rao, Sons & ""Co""",a@b.co,1,2026-01-01\nB,"x",b@b.co,2,2026-01-02`), 2);
});
test("countRecords: blank and whitespace-only records are ignored, like the real parser", () => {
  assert.equal(countRecords(`${H}\n\nA,x,a@b.co,1,2026-01-01\n   \n,,,,\nB,y,b@b.co,2,2026-01-02\n\n`), 2);
});
test("countRecords: header only, empty text and whitespace give 0", () => {
  assert.equal(countRecords(H), 0); assert.equal(countRecords(`${H}\n`), 0); assert.equal(countRecords(""), 0); assert.equal(countRecords("  \n "), 0);
});
test("countRecords: tab-separated text pasted from Excel, with a multi-line quoted cell", () => {
  const tsv = `invoice_id\tclient\temail\tamount\tdue_date\nA\t"Two\nlines"\ta@b.co\t1\t2026-01-01\nB\ty\tb@b.co\t2\t2026-01-02`;
  assert.equal(countRecords(tsv), 2);
});
test("countRecords: a quote in the middle of a value is literal, not the start of a quoted field", () => {
  assert.equal(countRecords(`${H}\nA,5" pipe supplier,a@b.co,1,2026-01-01\nB,y,b@b.co,2,2026-01-02`), 2);
});

// ---- P2: request body limit and Base64 validation ----
const post = (body: BodyInit, headers: Record<string, string> = {}) => new Request("http://x/api", { method: "POST", body, headers });
test("readJsonLimited parses a normal body", async () => { assert.deepEqual(await readJsonLimited(post('{"a":1}'), 100), { a: 1 }); });
test("readJsonLimited rejects a declared Content-Length over the limit without reading the body", async () => {
  const req = post("x", { "content-length": "999999999" });
  await assert.rejects(readJsonLimited(req, 1000), BodyTooLarge);
});
test("readJsonLimited stops a streamed body that has no (or a false) Content-Length once it passes the limit", async () => {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({ pull(c) { pulled += 1024; c.enqueue(new Uint8Array(1024).fill(97)); if (pulled > 10_000_000) c.close(); } });
  const req = new Request("http://x/api", { method: "POST", body: stream, duplex: "half" } as RequestInit);
  await assert.rejects(readJsonLimited(req, 4096), BodyTooLarge);
  assert.ok(pulled < 200_000, `stopped early (read only ${pulled} bytes of a 10 MB stream)`);
});
test("readJsonLimited reports invalid JSON as a SyntaxError", async () => { await assert.rejects(readJsonLimited(post("{nope"), 100), SyntaxError); });
test("isBase64 accepts valid data and rejects garbage, whitespace and bad padding", () => {
  assert.ok(isBase64(Buffer.from("hello workbook").toString("base64")));
  for (const bad of ["", "abc", "not base64!!", "QUJD\nREVG", "QQ=A", "====", "QUJD*"]) assert.equal(isBase64(bad), false, JSON.stringify(bad));
});
test("base64Bytes matches the decoded size", () => {
  for (const n of [0, 1, 2, 3, 4, 100, 1001]) assert.equal(base64Bytes(Buffer.alloc(n, 1).toString("base64")), n);
});

// ---- P2: ZIP-bomb / malformed workbook protection ----
/** A minimal ZIP containing only a central directory with the DECLARED sizes (all the guard reads). */
function zipWith(entries: { name?: string; usize: number; flags?: number }[], compressedBody = 100): Buffer {
  const body = Buffer.alloc(compressedBody, 0x50 + 0); body[0] = 0x50; body[1] = 0x4b;
  const cds = entries.map((e, i) => {
    const name = Buffer.from(e.name ?? `f${i}.xml`); const h = Buffer.alloc(46 + name.length);
    h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(e.flags ?? 0, 8); h.writeUInt32LE(e.usize, 24); h.writeUInt16LE(name.length, 28); name.copy(h, 46); return h;
  });
  const cd = Buffer.concat(cds); const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, cd, eocd]);
}
test("zip guard: accepts a normal small workbook structure", () => {
  assert.doesNotThrow(() => assertSafeWorkbook(zipWith([{ usize: 20_000 }, { usize: 80_000 }], 30_000), "ok.xlsx"));
});
test("zip guard: rejects a classic bomb (tiny file declaring gigabytes)", () => {
  assert.throws(() => assertSafeWorkbook(zipWith([{ usize: 3_000_000_000 - 1 }]), "bomb.xlsx"), /unsafe size/);
});
test("zip guard: rejects a high expansion ratio even when each entry is under the per-entry cap", () => {
  const many = Array.from({ length: 10 }, () => ({ usize: 30_000_000 }));          // 300 MB declared from a ~1 KB file
  assert.throws(() => assertSafeWorkbook(zipWith(many, 500), "ratio.xlsx"), /unsafe size/);
});
test("zip guard: rejects a total over the cap and a single huge entry", () => {
  assert.throws(() => assertSafeWorkbook(zipWith([{ usize: ZIP_LIMITS.maxEntryBytes + 1 }], 50_000_000), "big.xlsx"), /unsafe size/);
  assert.throws(() => assertSafeWorkbook(zipWith(Array.from({ length: 3 }, () => ({ usize: 30_000_000 })), 50_000_000), "total.xlsx"), /unsafe size/);
});
test("zip guard: rejects too many entries, encrypted entries, ZIP64 markers and corrupt directories", () => {
  assert.throws(() => assertSafeWorkbook(zipWith(Array.from({ length: ZIP_LIMITS.maxEntries + 1 }, () => ({ usize: 10 }))), "many.xlsx"), /too many/);
  assert.throws(() => assertSafeWorkbook(zipWith([{ usize: 10, flags: 1 }]), "locked.xlsx"), /Password/);
  assert.throws(() => assertSafeWorkbook(zipWith([{ usize: 0xffffffff }]), "z64.xlsx"), /ZIP64/);
  const corrupt = zipWith([{ usize: 10 }]); corrupt.writeUInt32LE(0x12345678, corrupt.length - 22 + 16);
  assert.throws(() => assertSafeWorkbook(corrupt, "bad.xlsx"), /not a valid Excel/);
  const noEocd = zipWith([{ usize: 10 }]).subarray(0, 60);
  assert.throws(() => assertSafeWorkbook(noEocd, "cut.xlsx"), /not a valid Excel/);
});
test("zip guard: .xlsx that is not a ZIP, empty files and tiny files are rejected; legacy .xls (OLE) is allowed", () => {
  assert.throws(() => assertSafeWorkbook(Buffer.from("this is just text, not a workbook"), "fake.xlsx"), /not a valid Excel/);
  assert.throws(() => assertSafeWorkbook(Buffer.alloc(0), "empty.xlsx"), /empty or too small/);
  assert.throws(() => assertSafeWorkbook(Buffer.from("PK"), "tiny.xlsx"), /empty or too small/);
  const ole = Buffer.alloc(512); Buffer.from([0xd0, 0xcf, 0x11, 0xe0]).copy(ole);
  assert.doesNotThrow(() => assertSafeWorkbook(ole, "legacy.xls"));
});
