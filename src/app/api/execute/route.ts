import { basicErrors } from "@/lib/validate";
import { claimDraft, finishDraft, getDraft, resetDraft, audit, validApproval, updateDraftText } from "@/lib/db";
export const runtime = "nodejs";
const live = () => process.env.NODE_ENV !== "production" && process.env.SEND_LIVE === "true" && !!process.env.RESEND_API_KEY && !!process.env.RESEND_FROM;
export async function GET() { return Response.json({ live: live() }); }
export async function POST(req: Request) {
 const b = await req.json().catch(() => null);
 const id = String(b?.draft_id ?? ""); const token = String(b?.approval_token ?? "");
 if (!id) return Response.json({ error: "A server-issued draft_id is required." }, { status: 400 });
 if (!validApproval(id, token)) return Response.json({ error: "Invalid approval token. Approve the exact server-issued draft." }, { status: 403 });
 const draft = getDraft(id);
 if (!draft) return Response.json({ error: "Draft not found." }, { status: 404 });
 if (!["pending", "opened"].includes(draft.status)) return Response.json({ error: `Draft is ${draft.status}; it cannot be reopened or sent again.` }, { status: 409 });
 const subject = String(b?.subject ?? draft.subject).slice(0,150);
 const body = String(b?.body ?? draft.body).slice(0,10000);
 // Same checks the agent's own drafts must pass (exact invoice id and amount, no threats).
 if (basicErrors({ id: draft.invoice_id, amount: Number(draft.amount) }, subject, body).length) return Response.json({ error: "Edited draft failed safety validation. Include the exact invoice ID and amount; threats are not allowed." }, { status: 422 });
 // Claim atomically before any external side effect. A repeated/concurrent request cannot send twice.
 updateDraftText(id,subject,body);
 if (!claimDraft(id)) return Response.json({ error: "Draft is already being processed or has already been approved." }, { status: 409 });
 try {
  if (!live()) {
   const mailto = `mailto:${encodeURIComponent(draft.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
   finishDraft(id,"opened");
   const gmail = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(draft.email)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
   return Response.json({ ok: true, sent: false, mailto, gmail, recipient: draft.email, subject, body, status: "opened" });
  }
  const res = await fetch("https://api.resend.com/emails", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Idempotency-Key": `invoicepilot-${id}` }, body: JSON.stringify({ from: process.env.RESEND_FROM, to: [draft.email], subject, text: body }) });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) { resetDraft(id); return Response.json({ error: `Email provider refused the message (${res.status}). Nothing was sent.` }, { status: 502 }); }
  finishDraft(id,"sent",payload.id);
  return Response.json({ ok: true, sent: true, status: "sent" });
 } catch (e: any) { resetDraft(id); audit("send_failed",draft.invoice_id,{message:String(e?.message ?? e)}); return Response.json({ error: "Send failed; draft returned to pending for a safe retry." }, { status: 502 }); }
}
