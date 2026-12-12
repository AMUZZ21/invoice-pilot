import { randomUUID, randomBytes, createHash, timingSafeEqual } from "node:crypto";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

// `next build` imports every API route in several parallel worker processes. If they all opened the same SQLite file
// they would race ("database is locked") and fail the deploy at random. During the build each worker therefore gets
// its own throw-away in-memory database; at runtime the real file is used.
const isBuild = process.env.NEXT_PHASE === "phase-production-build";
const databasePath = isBuild ? ":memory:" : (process.env.DATABASE_PATH || path.join(process.cwd(), "data", "invoicepilot.sqlite"));
if (!isBuild) {
  const dir = path.dirname(databasePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}
const db = new Database(databasePath);
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS audit_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, event TEXT NOT NULL,
 invoice_id TEXT, detail TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS invoice_send_locks (
 invoice_id TEXT PRIMARY KEY, draft_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reminder_history (
 invoice_id TEXT PRIMARY KEY, last_sent TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS drafts (
 id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, client TEXT NOT NULL, email TEXT NOT NULL,
 amount REAL NOT NULL, currency TEXT NOT NULL, days_overdue INTEGER NOT NULL, stage TEXT NOT NULL,
 subject TEXT NOT NULL, body TEXT NOT NULL, approval_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, provider_id TEXT
);
CREATE TABLE IF NOT EXISTS invoice_records (
 invoice_id TEXT PRIMARY KEY, client TEXT NOT NULL, email TEXT NOT NULL, amount REAL NOT NULL,
 currency TEXT NOT NULL, status TEXT NOT NULL, due_date TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inbound_replies (
 id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id TEXT NOT NULL, sender TEXT NOT NULL,
 subject TEXT NOT NULL, body TEXT NOT NULL, received_at TEXT NOT NULL
);
`);
// Small forward-compatible migrations for databases created by an earlier local run.
const invoiceColumns = db.prepare("PRAGMA table_info(invoice_records)").all() as Array<{name:string}>;
if (!invoiceColumns.some(c => c.name === "due_date")) db.exec("ALTER TABLE invoice_records ADD COLUMN due_date TEXT NOT NULL DEFAULT ''");
const draftColumns = db.prepare("PRAGMA table_info(drafts)").all() as Array<{name:string}>;
if (!draftColumns.some(c => c.name === "approval_hash")) db.exec("ALTER TABLE drafts ADD COLUMN approval_hash TEXT NOT NULL DEFAULT ''");

export type StoredDraft = { id: string; invoice_id: string; client: string; email: string; amount: number; currency: string; daysOverdue: number; stage: string; subject: string; body: string; status: string };

// Workspace isolation: every invoice-keyed row is stored as "<workspace>::<invoice_id>", so visitors to the
// shared public demo cannot change each other's statuses, reminder history or drafts.
const SEP = "::";
const key = (ws: string, id: string) => `${ws}${SEP}${id}`;
const unkey = (k: string) => { const i = k.indexOf(SEP); return i < 0 ? k : k.slice(i + SEP.length); };
const like = (ws: string) => `${ws}${SEP}%`;

export function applyStoredInvoiceStatuses<T extends {id:string;status:string}>(ws: string, invoices: T[]): T[] {
 const rows = db.prepare("SELECT invoice_id,status FROM invoice_records WHERE invoice_id LIKE ? AND status IN ('paid','disputed')").all(like(ws)) as Array<{invoice_id:string;status:string}>;
 const statusById = new Map(rows.map(r => [unkey(r.invoice_id),r.status]));
 return invoices.map(i => statusById.has(i.id) ? { ...i, status: statusById.get(i.id)! } : i);
}
export function loadHistory(ws: string) {
 const rows = db.prepare("SELECT invoice_id,last_sent,count FROM reminder_history WHERE invoice_id LIKE ?").all(like(ws)) as any[];
 return Object.fromEntries(rows.map(r => [unkey(r.invoice_id), { last: r.last_sent, count: r.count }]));
}
export function saveRun(ws: string, invoices: any[], draftsIn: any[], skipped: string[]) {
 const now = new Date().toISOString();
 const saveInvoice = db.prepare(`INSERT INTO invoice_records(invoice_id,client,email,amount,currency,status,due_date,updated_at) VALUES(?,?,?,?,?,?,?,?)
  ON CONFLICT(invoice_id) DO UPDATE SET client=excluded.client,email=excluded.email,amount=excluded.amount,currency=excluded.currency,status=CASE WHEN invoice_records.status IN ('paid','disputed') THEN invoice_records.status ELSE excluded.status END,due_date=excluded.due_date,updated_at=excluded.updated_at`);
 const saveDraft = db.prepare(`INSERT INTO drafts(id,invoice_id,client,email,amount,currency,days_overdue,stage,subject,body,approval_hash,status,created_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`);
 const tx = db.transaction(() => {
  for (const i of invoices) saveInvoice.run(key(ws,i.id),i.client,i.email,i.amount,i.currency,i.status,i.dueDate,now);
  const ids: Record<string,{id:string; token:string}> = {};
  for (const d of draftsIn) { const id = randomUUID(); const token = randomBytes(32).toString("hex"); const hash = createHash("sha256").update(token).digest("hex"); saveDraft.run(id,key(ws,d.invoice_id),d.client,d.email,d.amount,d.currency,d.daysOverdue,d.stage,d.subject,d.body,hash,now,now); ids[d.invoice_id]={id,token}; }
  db.prepare("INSERT INTO audit_events(at,event,detail) VALUES(?,?,?)").run(now,"run_completed",JSON.stringify({invoiceCount:invoices.length,draftCount:draftsIn.length,skippedRows:skipped.length}));
  return ids;
 });
 return tx();
}
function getDraftRaw(id: string) { return db.prepare("SELECT * FROM drafts WHERE id=?").get(id) as StoredDraft | undefined; }
/** Draft with the plain invoice id (workspace prefix removed). */
export function getDraft(id: string) { const d = getDraftRaw(id); return d ? { ...d, invoice_id: unkey(d.invoice_id) } : undefined; }
export function validApproval(id: string, token: string) {
 const row = db.prepare("SELECT approval_hash FROM drafts WHERE id=?").get(id) as {approval_hash:string} | undefined;
 if (!row || !token) return false;
 const hash = createHash("sha256").update(token).digest("hex");
 return hash.length === row.approval_hash.length && timingSafeEqual(Buffer.from(hash),Buffer.from(row.approval_hash));
}
export function updateDraftText(id: string, subject: string, body: string) {
 db.prepare("UPDATE drafts SET subject=?,body=?,updated_at=? WHERE id=? AND status IN ('pending','opened')").run(subject,body,new Date().toISOString(),id);
}
export function claimDraft(id: string) {
 const now = new Date().toISOString();
 const tx = db.transaction(() => {
  const draft = db.prepare("SELECT invoice_id,email,amount FROM drafts WHERE id=? AND status IN ('pending','opened')").get(id) as {invoice_id:string;email:string;amount:number} | undefined;
  if (!draft) return false;
  const invoice = db.prepare("SELECT status,email,amount,due_date FROM invoice_records WHERE invoice_id=?").get(draft.invoice_id) as {status:string;email:string;amount:number;due_date:string} | undefined;
  if (!invoice || !["sent","open","overdue","unpaid"].includes(invoice.status) || !invoice.email || invoice.email !== draft.email || Number(invoice.amount) !== Number(draft.amount) || !invoice.due_date || invoice.due_date >= now.slice(0,10)) return false;
  const history = db.prepare("SELECT last_sent,count FROM reminder_history WHERE invoice_id=?").get(draft.invoice_id) as {last_sent:string;count:number} | undefined;
  if (history) {
   if (history.count >= 3) return false;
   const daysSince = Math.floor((Date.parse(now.slice(0,10))-Date.parse(history.last_sent))/86400000);
   if (daysSince < 3) return false;
  }
  const result = db.prepare("UPDATE drafts SET status='processing',updated_at=? WHERE id=? AND status IN ('pending','opened')").run(now,id);
  if (result.changes !== 1) return false;
  db.prepare("INSERT INTO invoice_send_locks(invoice_id,draft_id,created_at) VALUES(?,?,?)").run(draft.invoice_id,id,now);
  return true;
 });
 try { return tx(); } catch { return false; }
}
export function finishDraft(id: string, status: string, providerId?: string) {
 db.prepare("UPDATE drafts SET status=?,updated_at=?,provider_id=COALESCE(?,provider_id) WHERE id=?").run(status,new Date().toISOString(),providerId ?? null,id);
 const d = getDraftRaw(id);
 if (d && status === "sent") {
  const today = new Date().toISOString().slice(0,10);
  db.prepare(`INSERT INTO reminder_history(invoice_id,last_sent,count) VALUES(?,?,1)
   ON CONFLICT(invoice_id) DO UPDATE SET last_sent=excluded.last_sent,count=reminder_history.count+1`).run(d.invoice_id,today);
 }
 if (d) { db.prepare("DELETE FROM invoice_send_locks WHERE draft_id=?").run(id); audit("draft_"+status,unkey(d.invoice_id),{draftId:id,providerId}); }
}
export function resetDraft(id: string) { db.prepare("UPDATE drafts SET status='pending',updated_at=? WHERE id=? AND status='processing'").run(new Date().toISOString(),id); db.prepare("DELETE FROM invoice_send_locks WHERE draft_id=?").run(id); }
export function audit(event: string, invoiceId?: string, detail: unknown = {}) {
 db.prepare("INSERT INTO audit_events(at,event,invoice_id,detail) VALUES(?,?,?,?)").run(new Date().toISOString(),event,invoiceId ?? null,JSON.stringify(detail));
}
export function invoiceExists(ws: string, invoiceId: string) { return !!db.prepare("SELECT 1 FROM invoice_records WHERE invoice_id=?").get(key(ws,invoiceId)); }
/** Inbound-email webhook has no workspace: match the plain invoice id in any workspace. */
export function invoiceExistsAny(invoiceId: string) { return !!db.prepare("SELECT 1 FROM invoice_records WHERE substr(invoice_id, instr(invoice_id,'::')+2) = ?").get(invoiceId); }
export function updateInvoiceStatus(ws: string, invoiceId: string, status: string) {
 db.prepare("UPDATE invoice_records SET status=?,updated_at=? WHERE invoice_id=?").run(status,new Date().toISOString(),key(ws,invoiceId));
 audit("invoice_status_updated",invoiceId,{status});
}
export function recordReply(invoiceId: string, sender: string, subject: string, body: string) {
 const now = new Date().toISOString();
 db.prepare("INSERT INTO inbound_replies(invoice_id,sender,subject,body,received_at) VALUES(?,?,?,?,?)").run(invoiceId,sender,subject,body,now);
 audit("client_reply_received",invoiceId,{sender,subject});
}
export function getActivity() {
 return {
  events: db.prepare("SELECT id,at,event,invoice_id,detail FROM audit_events ORDER BY id DESC LIMIT 100").all(),
  replies: db.prepare("SELECT id,invoice_id,sender,subject,body,received_at FROM inbound_replies ORDER BY id DESC LIMIT 50").all(),
  history: loadHistory("default"),
 };
}

// Public demo activity intentionally omits invoice IDs, email addresses, reply text and audit details.
export function getActivitySummary() {
 const events = db.prepare("SELECT at,event FROM audit_events ORDER BY id DESC LIMIT 12").all() as Array<{at:string;event:string}>;
 const historyCount = (db.prepare("SELECT COUNT(*) AS n FROM reminder_history").get() as {n:number}).n;
 const replyCount = (db.prepare("SELECT COUNT(*) AS n FROM inbound_replies").get() as {n:number}).n;
 const auditCount = (db.prepare("SELECT COUNT(*) AS n FROM audit_events").get() as {n:number}).n;
 return { events, historyCount, replyCount, auditCount };
}
/** Clears only the caller's own workspace; other visitors are not affected. */
export function resetDemoData(ws: string) {
 const tx = db.transaction(() => {
  const p = like(ws);
  db.prepare("DELETE FROM invoice_send_locks WHERE invoice_id LIKE ?").run(p);
  db.prepare("DELETE FROM reminder_history WHERE invoice_id LIKE ?").run(p);
  db.prepare("DELETE FROM drafts WHERE invoice_id LIKE ?").run(p);
  db.prepare("DELETE FROM invoice_records WHERE invoice_id LIKE ?").run(p);
  audit("demo_workspace_reset", undefined, { resetAt: new Date().toISOString() });
 });
 tx();
}
