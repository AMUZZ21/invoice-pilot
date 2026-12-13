// An .xlsx file is a ZIP archive. A "zip bomb" is a tiny archive that expands to gigabytes, so the declared sizes in the
// archive's central directory are checked BEFORE any library inflates it. Dependency-free.
export const ZIP_LIMITS = { maxEntries: 400, maxEntryBytes: 40 * 1024 * 1024, maxTotalBytes: 60 * 1024 * 1024, maxRatio: 200 };
const BAD_ZIP = "That file is not a valid Excel workbook (it may be corrupted).";

export function assertSafeWorkbook(buf: Buffer, filename: string): void {
  if (buf.length < 8) throw new Error("The file is empty or too small to be an Excel workbook.");
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
  const isOle = buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;   // legacy .xls
  if (/\.xlsx$/i.test(filename) && !isZip) throw new Error(BAD_ZIP);
  if (isZip) assertSafeZip(buf);
  else if (!isOle && /\.xls$/i.test(filename)) return;       // some ".xls" exports are XML/HTML text; the 9 MB cap still applies
}

function assertSafeZip(b: Buffer): void {
  // End Of Central Directory record: signature 0x06054b50, searched backwards (a trailing comment can be up to 64 KB).
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error(BAD_ZIP);
  const entries = b.readUInt16LE(eocd + 10), cdSize = b.readUInt32LE(eocd + 12), cdOffset = b.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Error("That workbook uses a ZIP64 archive, which is too large to accept.");
  if (entries === 0 || entries > ZIP_LIMITS.maxEntries) throw new Error(entries === 0 ? BAD_ZIP : `That workbook contains too many internal files (${entries}).`);
  if (cdOffset + cdSize > b.length) throw new Error(BAD_ZIP);
  let pos = cdOffset, total = 0;
  for (let n = 0; n < entries; n++) {
    if (pos + 46 > b.length || b.readUInt32LE(pos) !== 0x02014b50) throw new Error(BAD_ZIP);
    const flags = b.readUInt16LE(pos + 8), usize = b.readUInt32LE(pos + 24);
    if (flags & 1) throw new Error("Password-protected workbooks are not supported.");
    if (usize === 0xffffffff) throw new Error("That workbook uses a ZIP64 archive, which is too large to accept.");
    if (usize > ZIP_LIMITS.maxEntryBytes) throw new Error("That workbook expands to an unsafe size and was rejected.");
    total += usize;
    pos += 46 + b.readUInt16LE(pos + 28) + b.readUInt16LE(pos + 30) + b.readUInt16LE(pos + 32);
  }
  if (total > ZIP_LIMITS.maxTotalBytes || total / b.length > ZIP_LIMITS.maxRatio) throw new Error("That workbook expands to an unsafe size and was rejected.");
}
