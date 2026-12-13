"use client";
import { useEffect, useRef, useState } from "react";
import type { Draft, Profile } from "@/lib/invoices";
import { countRecords } from "@/lib/csvcount";

type Step = { id: string; tool?: string; why?: string; detail?: string; status: string; summary?: string };
type Result = { drafts: Draft[]; excluded: { id: string; client: string; amount: number; reason: string }[]; skipped: string[]; summary: string; overdueByCurrency?: Record<string, number>; undrafted: string[]; status?: "complete" | "partial"; total?: number; drafted?: number; remaining?: number; failed?: { id: string; error: string }[]; waitMs?: number; jobId?: string };
const LANGS = ["English", "Hindi", "Telugu", "Tamil", "Spanish"];
const NO_PROFILE: Profile = { business: "", upiId: "", lateFeePercent: 0, signature: "", equivalentCurrency: "" };
// Currencies the ECB publishes rates for (only used for the optional approximate equivalent in emails). Invoices may be in any currency.
const EQUIVALENT_CURRENCIES = ["INR","USD","EUR","GBP","AUD","CAD","SGD","JPY","CHF","CNY","HKD","NZD","SEK","NOK","DKK","PLN","CZK","HUF","RON","BGN","TRY","BRL","MXN","ZAR","IDR","MYR","PHP","THB","KRW","ILS","ISK"];
const money = (c: string, v: number) => `${c} ${Number(v).toLocaleString(c === "INR" ? "en-IN" : "en-US", { maximumFractionDigits: 2 })}`;

const ymd = (off = 0) => { const d = new Date(); d.setDate(d.getDate() + off); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const sample = () => `invoice_id,client,email,amount,currency,due_date,status
INV-101,Sharma Traders,accounts@sharma.example.com,45000,INR,${ymd(-3)},sent
INV-102,Lakshmi Textiles,pay@lakshmi.example.com,128500,INR,${ymd(-20)},sent
INV-103,Rao & Sons,finance@rao.example.com,72000,INR,${ymd(-45)},sent
INV-104,Greenfield Co,ap@greenfield.example.com,30000,INR,${ymd(-10)},paid
INV-105,Anil Kumar,anil@kumar.example.com,15000,INR,${ymd(-15)},disputed
INV-106,Zenith Labs,billing@zenith.example.com,90000,INR,${ymd(9)},sent
INV-107,Meera Boutique,meera.boutique,8200,INR,${ymd(-12)},sent
INV-108,Brightside Studio,accounts@brightside.example.com,1200,USD,${ymd(-8)},sent`;

export default function Home() {
  const [csv, setCsv] = useState("");
  const [profile, setProfile] = useState<Profile>(NO_PROFILE);
  const [fileBase64, setFileBase64] = useState("");
  const [filename, setFilename] = useState("");
  const [readingFile, setReadingFile] = useState(false);
  const [importInfo, setImportInfo] = useState<{ sheet: string; sheetCount: number; truncated: boolean; warning?: string } | null>(null);
  const uploadSeq = useRef(0);
  const [activity, setActivity] = useState<any>({ events: [], replies: [], history: {} });
  const [language, setLanguage] = useState("English");
  const [request, setRequest] = useState("Chase everything that is overdue. Keep it friendly for new ones and firm for the old ones.");
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<string[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  const [res, setRes] = useState<Result | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [done, setDone] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [live, setLive] = useState(false);
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [jobId, setJobId] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [waitLeft, setWaitLeft] = useState(0);
  const stopRef = useRef(false);
  const wsRef = useRef("default");
  const hdr = () => ({ "Content-Type": "application/json", "x-workspace-id": wsRef.current });
  const [mailDrafts, setMailDrafts] = useState<Record<string, { to: string; subject: string; body: string; gmail: string }>>({});

  useEffect(() => {
    try { let id = localStorage.getItem("pilot-ws"); if (!id) { id = crypto.randomUUID(); localStorage.setItem("pilot-ws", id); } wsRef.current = id; } catch {}
    // Business details are NEVER restored: every visit and every refresh starts from a blank form. Also clear what older versions saved.
    try { localStorage.removeItem("pilot-memory"); } catch {}
    fetch("/api/execute").then((r) => r.json()).then((j) => setLive(!!j.live)).catch(() => {});
    refreshActivity();
  }, []);
  async function refreshActivity() { try { const r = await fetch("/api/history", { cache: "no-store" }); if (r.ok) setActivity(await r.json()); } catch {} }

  /** One request. The server stops cleanly when its time budget or the model's rate limit says so, and tells us how to continue. */
  async function runOnce(job: string): Promise<{ result: Result | null; jobId: string }> {
    let latestJob = job; let result: Result | null = null;
    const r = await fetch("/api/run", { method: "POST", headers: hdr(), body: JSON.stringify({ request, csv: fileBase64 ? undefined : csv, fileBase64: fileBase64 || undefined, filename: filename || undefined, profile, language, today: ymd(), job_id: job || undefined }) });
    if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).error || "Request failed");
    const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = "";
    const onEv = (ev: { type: string; data: any }) => {
      if (ev.type === "job") { latestJob = ev.data.jobId; setJobId(ev.data.jobId); }
      else if (ev.type === "result") { result = ev.data; if (ev.data.jobId) latestJob = ev.data.jobId; }
      handle(ev);
    };
    for (;;) {
      const { done: fin, value } = await reader.read(); if (fin) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n"); buf = lines.pop() ?? "";
      for (const l of lines.filter(Boolean)) onEv(JSON.parse(l));
    }
    return { result, jobId: latestJob };
  }

  async function countdown(ms: number) {
    for (let left = Math.ceil(ms / 1000); left > 0 && !stopRef.current; left--) { setWaitLeft(left); await new Promise((r) => setTimeout(r, 1000)); }
    setWaitLeft(0);
  }

  /** Runs the job to completion by itself: each request resumes from the saved checkpoint until nothing is left. */
  async function run(resume = false) {
    setBusy(true); setError(""); stopRef.current = false; setWaitLeft(0);
    if (!resume) { setPlan([]); setSteps([]); setRes(null); setDrafts([]); setDone({}); setMailDrafts({}); setElapsed(null); setJobId(""); setProgress(null); }
    const t0 = Date.now() - (resume ? (elapsed ?? 0) * 1000 : 0);
    let job = resume ? jobId : ""; let prevDone = resume ? (res?.drafted ?? -1) : -1; let stuck = 0;
    try {
      for (let round = 0; round < 80; round++) {
        const out = await runOnce(job); job = out.jobId;
        const result = out.result;
        if (!result || result.status !== "partial" || stopRef.current) break;
        const gained = (result.drafted ?? 0) > prevDone; prevDone = result.drafted ?? prevDone;
        stuck = gained ? 0 : stuck + 1;
        if (stuck >= (result.waitMs ? 6 : 2)) break;   // no progress: stop and let the person press Continue
        if (result.waitMs) await countdown(result.waitMs);
      }
    } catch (e: any) { setError(e.message); }
    setElapsed(Math.round((Date.now() - t0) / 100) / 10);
    setBusy(false);
  }

  function handle(ev: { type: string; data: any }) {
    if (ev.type === "plan") setPlan(ev.data);
    else if (ev.type === "progress") { if (typeof ev.data.total === "number") setProgress({ done: ev.data.done, total: ev.data.total }); }
    else if (ev.type === "step") setSteps((s) => s.some((x) => x.id === ev.data.id) ? s.map((x) => x.id === ev.data.id ? { ...x, ...ev.data } : x) : [...s, ev.data]);
    else if (ev.type === "error") setError(ev.data);
    else if (ev.type === "result") { setRes(ev.data); setDrafts(ev.data.drafts); setProgress({ done: ev.data.drafted ?? ev.data.drafts.length, total: ev.data.total ?? ev.data.drafts.length }); }
  }

  async function approve(d: Draft) {
    const r = await fetch("/api/execute", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draft_id: (d as any).draft_id, approval_token: (d as any).approval_token, subject: d.subject, body: d.body }) });
    const j = await r.json();
    if (!j.ok) { setError(j.error); return; }
    setDone((x) => ({ ...x, [d.invoice_id]: j.sent ? "Sent" : "Draft ready — not sent" }));
    if (!j.sent) setMailDrafts((x) => ({ ...x, [d.invoice_id]: { to: j.recipient, subject: j.subject, body: j.body, gmail: j.gmail } }));
    await refreshActivity();
  }

  function tracker() {
    if (!res) return;
    const rows = [["invoice_id", "client", "amount", "days_overdue", "action", "note"],
      ...drafts.map((d) => [d.invoice_id, d.client, d.amount, d.daysOverdue, done[d.invoice_id] ?? "Draft ready", d.stage]),
      ...res.excluded.map((e) => [e.id, e.client, e.amount, "", "Skipped", e.reason])];
    const text = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = "invoice-tracker.csv"; a.click();
  }

  const setP = (k: keyof Profile) => (e: React.ChangeEvent<HTMLInputElement>) => setProfile({ ...profile, [k]: k === "lateFeePercent" ? Number(e.target.value) : e.target.value });
  // Both file types go through the same path: read, show in the sheet box, report problems. CSV is read in the browser;
  // Excel is converted by the server (the same code the run uses) so the box shows exactly what will be processed.
  const upload = async (f?: File) => {
    if (!f) return;
    const seq = ++uploadSeq.current;                       // a slower, older upload must never overwrite a newer one
    const stale = () => seq !== uploadSeq.current;
    setError(""); setFileBase64(""); setImportInfo(null); setFilename(f.name); setReadingFile(true);
    const fail = (msg: string) => { if (stale()) return; setCsv(""); setFilename(""); setImportInfo(null); setError(msg); };
    try {
      if (/\.xlsx?$/i.test(f.name)) {
        if (f.size > 9 * 1024 * 1024) return fail("That Excel file is larger than 9 MB.");
        setCsv("");
        const bytes = new Uint8Array(await f.arrayBuffer()); let binary = ""; const step = 0x8000;
        for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
        const r = await fetch("/api/preview", { method: "POST", headers: hdr(), body: JSON.stringify({ fileBase64: btoa(binary), filename: f.name, today: ymd() }) });
        const j = await r.json().catch(() => ({}));
        if (stale()) return;
        if (!r.ok) return fail(j.error || "Could not read that file.");
        setCsv(j.csv); setImportInfo({ sheet: j.sheet, sheetCount: j.sheetCount, truncated: !!j.truncated, warning: j.warning });
      } else {
        if (f.size > 2_000_000) return fail("That CSV file is larger than 2 MB.");
        const text = await f.text();
        if (stale()) return;
        if (!text.trim()) return fail("That file is empty.");
        setCsv(text);
      }
    } catch (e: any) { fail(`Could not read ${f.name}: ${e?.message || "unknown error"}`); }
    finally { if (!stale()) setReadingFile(false); }
  };
  // Records in the box (header excluded), counted by a CSV-aware counter so a line break inside quotes is not a new row.
  const sheetRows = countRecords(csv);
  async function markPaid(invoiceId: string) {
    if (!window.confirm(`Mark ${invoiceId} as paid? Paid invoices are never chased again.`)) return;
    const r = await fetch("/api/status", { method: "POST", headers: hdr(), body: JSON.stringify({ invoice_id: invoiceId, status: "paid" }) });
    const j = await r.json(); if (!r.ok) setError(j.error || "Could not update invoice"); else { setDone(x => ({ ...x, [invoiceId]: "Marked paid" })); refreshActivity(); }
  }
  async function resetDemo() {
    if (!window.confirm("Reset your demo workspace? This clears your invoice statuses, drafts and reminder history. Other visitors are not affected.")) return;
    const r = await fetch("/api/reset", { method: "POST", headers: hdr() }); const j = await r.json();
    if (!r.ok) { setError(j.error || "Reset failed"); return; }
    setRes(null); setDrafts([]); setDone({}); setMailDrafts({}); setPlan([]); setSteps([]); setError(""); await refreshActivity();
  }
  const pending = drafts.filter((d) => !done[d.invoice_id] || done[d.invoice_id] === "Draft ready — not sent");

  return (
    <main>
      <h1>Invoice Pilot</h1>
      <p className="sub">Give it your invoice sheet and say what you want. It works out who is overdue, writes the right tone for each client, and queues the emails. Nothing leaves until you approve each one.</p>

      <details className="panel" open><summary>Your business details (enter them for this session; nothing is saved or pre-filled)</summary>
        <div className="grid" style={{ marginTop: 10 }}>
          <label>Business name (required)<input value={profile.business} onChange={setP("business")} placeholder="Your business name" /></label>
          <label>UPI ID (adds a pay link)<input value={profile.upiId} onChange={setP("upiId")} placeholder="name@bank" /></label>
          <label>Late fee % per month (0 = none)<input type="number" min={0} max={10} value={profile.lateFeePercent} onChange={setP("lateFeePercent")} /></label>
          <label>Also show an approximate equivalent in (optional)<select value={profile.equivalentCurrency ?? ""} onChange={(e) => setProfile({ ...profile, equivalentCurrency: e.target.value })}><option value="">None: keep each invoice in its own currency</option>{EQUIVALENT_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
          <label>Email sign-off<input value={profile.signature} onChange={setP("signature")} placeholder="Priya, Accounts" /></label>
        </div>
      </details>

      <div className="panel">
        <label>Invoices as CSV or Excel (.csv, .xlsx, .xls; for Excel only the first worksheet is imported) (columns: invoice_id, client, email, amount, due_date, optional currency, status)
          <textarea className="csv" value={csv} onChange={(e) => { setFileBase64(""); setFilename(""); setImportInfo(null); setCsv(e.target.value); }} placeholder={readingFile ? "Reading your Excel file…" : "Paste your sheet here, upload a file, or load the sample."} spellCheck={false} /></label>
        {sheetRows > 0 && <p className="small" style={{ margin: "6px 0 0" }}>{sheetRows} row{sheetRows === 1 ? "" : "s"} loaded{filename ? ` from ${filename}` : ""}.{importInfo ? ` Imported worksheet “${importInfo.sheet}”${importInfo.sheetCount > 1 ? ` (the first of ${importInfo.sheetCount}; the other worksheets are ignored)` : ""}.` : ""}{sheetRows > 500 ? " Only the first 500 rows are processed." : ""}{importInfo?.truncated ? " This sheet is very large: only its first 5,000 rows were read." : ""}</p>}
        {importInfo?.warning && <p className="failed small" style={{ margin: "6px 0 0" }}>{importInfo.warning}</p>}
        <div className="row">
          <button onClick={() => { uploadSeq.current++; setReadingFile(false); setFileBase64(""); setFilename(""); setImportInfo(null); setError(""); setCsv(sample()); }}>Load sample data</button>
          <label style={{ margin: 0 }}>or upload <input type="file" accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => upload(e.target.files?.[0])} style={{ width: "auto", border: 0, background: "none" }} /></label>
        </div>
        <label style={{ marginTop: 12 }}>What should the agent do?<textarea value={request} onChange={(e) => setRequest(e.target.value)} /></label>
        <div className="row">
          <label style={{ margin: 0 }}>Email language <select style={{ width: "auto" }} value={language} onChange={(e) => setLanguage(e.target.value)}>{LANGS.map((x) => <option key={x}>{x}</option>)}</select></label>
          <button className="primary" disabled={busy || !profile.business.trim() || (!csv.trim() && !fileBase64) || readingFile || request.length < 5} onClick={() => run(false)}>{busy ? "Working…" : "Chase overdue invoices"}</button>
          {busy && <button onClick={() => { stopRef.current = true; }}>Pause</button>}
          {!busy && jobId && (res?.status === "partial" || (!res && !!error)) && <button className="primary" onClick={() => run(true)}>Continue{res?.remaining ? ` (${res.remaining} left)` : ""}</button>}
        </div>
        {!profile.business.trim() && <p className="small" style={{ margin: "8px 0 0" }}>Enter your business name in the details panel above to start.</p>}
      </div>

      {error && <div className="panel err" role="alert">{error}</div>}
      {plan.length > 0 && (<><h2>Plan</h2><div className="panel"><ol className="plan">{plan.map((p, i) => <li key={i}>{p}</li>)}</ol></div></>)}
      {(progress || steps.length > 0) && (<><h2>Progress</h2><div className="panel" aria-live="polite">
        {progress && progress.total > 0 && (<div style={{ marginBottom: 10 }}><div className="small">{progress.done} of {progress.total} drafted{waitLeft > 0 ? ` · waiting ${waitLeft}s for the model rate limit, then continuing automatically` : busy ? " · working…" : ""}</div><div style={{ height: 8, background: "rgba(255,255,255,.12)", borderRadius: 4, overflow: "hidden", marginTop: 4 }}><div style={{ height: 8, width: `${Math.round((progress.done / progress.total) * 100)}%`, background: "#35c9a6" }} /></div></div>)}
        {steps.length > 30 && <div className="small">… {steps.length - 30} earlier step(s) hidden</div>}
        {steps.slice(-30).map((s) => (<div className="step" key={s.id}><span className={`badge ${s.status}`}>{s.status}</span>
          <div><strong>{s.tool}</strong> <span className="small">{s.why}</span>{s.detail ? <span className="small"> · {s.detail}</span> : null}{s.summary ? <div className={`small ${s.status}`}>{s.summary}</div> : null}</div></div>))}
      </div></>)}

      {res && (<>
        <h2>Result</h2>
        <div className="panel"><span className="big">{drafts.length}</span> draft{drafts.length === 1 ? "" : "s"} ready{elapsed !== null ? ` in ${elapsed}s` : ""} · overdue <strong>{Object.entries(res.overdueByCurrency ?? {}).map(([c, v]) => money(c, v)).join(" · ") || "none"}</strong>
          <p style={{ margin: "8px 0 0", whiteSpace: "pre-line" }}>{res.summary}</p>
          {res.failed && res.failed.length > 0 && <p className="failed small">Could not be drafted after several attempts, so write these by hand: {res.failed.map((f) => f.id).join(", ")}.</p>}
          <div className="row"><button onClick={tracker}>Download tracker CSV</button></div></div>

        {drafts.map((d) => (
          <div className={`card ${d.stage} ${done[d.invoice_id] ? "sent" : ""}`} key={d.invoice_id}>
            <strong>{d.client}</strong> <span className="small">{d.invoice_id}</span>
            <div className="meta"><span>{d.currency} {d.amount.toLocaleString("en-IN")}</span><span>{d.daysOverdue} days overdue</span><span>Tone: {d.stage}</span><span>{d.email}</span></div>
            <label>Subject<input disabled={busy} value={d.subject} onChange={(e) => setDrafts(drafts.map((x) => x.invoice_id === d.invoice_id ? { ...x, subject: e.target.value } : x))} /></label>
            <label style={{ marginTop: 8 }}>Message<textarea disabled={busy} style={{ minHeight: 140 }} value={d.body} onChange={(e) => setDrafts(drafts.map((x) => x.invoice_id === d.invoice_id ? { ...x, body: e.target.value } : x))} /></label>
            <div className="confirm">{done[d.invoice_id] && done[d.invoice_id] !== "Draft ready — not sent" ? done[d.invoice_id] + "." : (<>{live ? "Approving sends this email to the client." : "Approve to prepare this email. It is not sent automatically."} <button disabled={busy} onClick={() => approve(d)}>{done[d.invoice_id] === "Draft ready — not sent" ? "Reopen draft" : "Approve"}</button></>)} <button onClick={() => markPaid(d.invoice_id)}>Mark as paid</button></div>
            {mailDrafts[d.invoice_id] && <div className="row" style={{ marginTop: 8 }}>
              <button onClick={async () => { const m = mailDrafts[d.invoice_id]; await navigator.clipboard.writeText(`To: ${m.to}\nSubject: ${m.subject}\n\n${m.body}`); setError(""); }}>Copy email</button>
              <a href={mailDrafts[d.invoice_id].gmail} target="_blank" rel="noreferrer">Open Gmail compose</a>
              <span className="small">If your mail app did not open, copy the email or use Gmail.</span>
            </div>}
          </div>))}
        {live && pending.length > 1 && <button className="primary" onClick={async () => { for (const d of pending) await approve(d); }}>Approve all {pending.length} (sends emails)</button>}

        {res.excluded.length > 0 && (<><h2>Skipped on purpose</h2><div className="panel"><ul className="ex">{res.excluded.map((e) => <li key={e.id}><strong>{e.client}</strong> ({e.id}): {e.reason}</li>)}</ul></div></>)}
        {res.skipped.length > 0 && (<><h2>Rows that could not be read</h2><div className="panel err"><ul className="ex">{res.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul><p className="small">Fix these rows in your sheet and run again.</p></div></>)}
      </>)}
      <h2>Persistent activity</h2>
      <div className="panel">
        <p className="small">Server-side activity summary. Public demo history deliberately hides invoice IDs, email addresses, reply text and other customer details. Live email sending is disabled on production deployments.</p>
        <p><strong>Invoices with send history:</strong> {activity.historyCount ?? 0} · <strong>Audit events:</strong> {activity.auditCount ?? 0} · <strong>Client replies captured:</strong> {activity.replyCount ?? 0}</p>
        {activity.events?.map((event: any, i: number) => <div className="step" key={`${event.event}-${event.at}-${i}`}><span className="badge ok">{event.event}</span><span className="small">{new Date(event.at).toLocaleString()}</span></div>)}
        <div className="row" style={{ marginTop: 12 }}><button onClick={resetDemo}>Reset demo data</button><span className="small">Resets only your own demo workspace (this browser). Other visitors are not affected.</span></div>
      </div>
    </main>
  );
}
