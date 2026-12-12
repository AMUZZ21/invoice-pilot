import { recordReply, invoiceExistsAny } from "@/lib/db";
export const runtime = "nodejs";
// Configure your inbound email provider to POST {from, subject, text} and send this bearer token.
export async function POST(req: Request) {
 const secret = process.env.INBOUND_WEBHOOK_SECRET;
 if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return Response.json({ error: "Unauthorized" }, { status: 401 });
 const b = await req.json().catch(() => null);
 if (!b) return Response.json({ error: "Invalid JSON" }, { status: 400 });
 const subject = String(b.subject ?? "").slice(0,500); const body = String(b.text ?? b.body ?? "").slice(0,10000); const sender = String(b.from ?? "").slice(0,320);
 const haystack = `${subject} ${body}`; const match = haystack.match(/(?:invoice|inv)[\s:#-]*([A-Z0-9][A-Z0-9_-]{1,39})/i);
 if (!match) return Response.json({ error: "Could not identify an invoice ID in the reply." }, { status: 422 });
 if (!invoiceExistsAny(match[1])) return Response.json({ error: "Invoice ID was not found in the imported records." }, { status: 404 });
 recordReply(match[1],sender,subject,body);
 return Response.json({ ok: true, invoice_id: match[1], review_required: true });
}
