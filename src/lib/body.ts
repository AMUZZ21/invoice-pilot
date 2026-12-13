export class BodyTooLarge extends Error { constructor(public limit: number) { super(`Request body is larger than ${limit} bytes`); } }

/**
 * Reads a JSON request body but refuses to buffer more than `maxBytes`. Checks Content-Length first (cheap rejection),
 * then counts bytes as they stream in, because Content-Length can be missing or wrong. Stops reading the moment the
 * limit is crossed, so an oversized upload never gets fully into memory.
 */
export async function readJsonLimited(req: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new BodyTooLarge(maxBytes);
  const reader = req.body?.getReader();
  if (!reader) throw new SyntaxError("Empty request body");
  const chunks: Uint8Array[] = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel().catch(() => {}); throw new BodyTooLarge(maxBytes); }
    chunks.push(value);
  }
  const all = new Uint8Array(size); let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return JSON.parse(new TextDecoder().decode(all));
}

/** Strict standard Base64 (no whitespace, correct padding). Buffer.from(…, "base64") silently accepts garbage, so check first. */
export const isBase64 = (s: string) => s.length > 0 && s.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(s);
/** Size in bytes of the data a valid Base64 string decodes to, without decoding it. */
export const base64Bytes = (s: string) => (s.length / 4) * 3 - (s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0);
