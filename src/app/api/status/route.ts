import { audit, updateInvoiceStatus, invoiceExists } from "@/lib/db";
import { workspaceOf } from "@/lib/ws";
export const runtime = "nodejs";
export async function POST(req: Request) {
 const ws = workspaceOf(req);
 const b = await req.json().catch(() => null);
 const id = String(b?.invoice_id ?? "").trim(); const status = String(b?.status ?? "").toLowerCase();
 if (!id || !["paid", "disputed", "sent", "open"].includes(status)) return Response.json({ error: "Provide invoice_id and status (paid, disputed, sent, open)." }, { status: 400 });
 if (!invoiceExists(ws, id)) return Response.json({ error: "Invoice not found. Run an import first." }, { status: 404 });
 updateInvoiceStatus(ws, id, status); audit("manual_invoice_update",id,{status});
 return Response.json({ ok: true });
}
