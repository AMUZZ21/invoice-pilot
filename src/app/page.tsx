"use client";
import { useEffect, useRef, useState } from "react";
import type { Draft, Profile } from "@/lib/invoices";

type Step = { id: string; tool?: string; why?: string; detail?: string; status: string; summary?: string };
type Result = { drafts: Draft[]; excluded: { id: string; client: string; amount: number; reason: string }[]; skipped: string[]; summary: string; overdueTotal: number; overdueByCurrency?: Record<string, number>; overdueHome?: { currency: string; total: number; missing: string[]; rates: { from: string; rate: number; date: string }[] }; undrafted: string[] };
const LANGS = ["English", "Hindi", "Telugu", "Tamil", "Spanish"];
const NO_PROFILE: Profile = { business: "", upiId: "", lateFeePercent: 0, signature: "", homeCurrency: "INR" };
// Currencies the ECB publishes rates for (used for the live conversion). Invoices may be in any currency code.
const HOME_CURRENCIES = ["INR","USD","EUR","GBP","AUD","CAD","SGD","JPY","CHF","CNY","HKD","NZD","SEK","NOK","DKK","PLN","CZK","HUF","RON","BGN","TRY","BRL","MXN","ZAR","IDR","MYR","PHP","THB","KRW","ILS","ISK"];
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
  const wsRef = useRef("default");
  const hdr = () => ({ "Content-Type": "application/json", "x-workspace-id": wsRef.current });
  const [mailDrafts, setMailDrafts] = useState<Record<string, { to: string; subject: string; body: string; gmail: string }>>({});

  useEffect(() => {
    try { let id = localStorage.getItem("pilot-ws"); if (!id) { id = crypto.randomUUID(); localStorage.setItem("pilot-ws", id); } wsRef.current = id; } catch {}
    try { const m = JSON.parse(localStorage.getItem("pilot-memory") || "null"); if (m) { setProfile({ ...NO_PROFILE, ...(m.profile ?? {}) }); setLanguage(m.language ?? "English"); } } catch {}
    fetch("/api/execute").then((r) => r.json()).then((j) => setLive(!!j.live)).catch(() => {});
    refreshActivity();
  }, []);
  const remember = (p = profile, l = language) => localStorage.setItem("pilot-memory", JSON.stringify({ profile: p, language: l }));
  async function refreshActivity() { try { const r = await fetch("/api/history", { cache: "no-store" }); if (r.ok) setActivity(await r.json()); } catch {} }

  async function run() {
    setBusy(true); setPlan([]); setSteps([]); setRes(null); setDrafts([]); setDone({}); setError(""); setElapsed(null); remember();
    const t0 = Date.now();
    try {
      const r = await fetch("/api/run", { method: "POST", headers: hdr(), body: JSON.stringify({ request, csv: fileBase64 ? undefined : csv, fileBase64: fileBase64 || undefined, filename: filename || undefined, profile, language, today: ymd() }) });
      if (!r.ok || !r.body) throw new Error((await r.json().catch(() => ({}))).error || "Request failed");
      const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = "";
      for (;;) {
        const { done: fin, value } = await reader.read(); if (fin) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n"); buf = lines.pop() ?? "";
        for (const l of lines.filter(Boolean)) handle(JSON.parse(l));
      }
    } catch (e: any) { setError(e.message); }
    setElapsed(Math.round((Date.now() - t0) / 100) / 10);
    setBusy(false);
  }

  function handle(ev: { type: string; data: any }) {
    if (ev.type === "plan") setPlan(ev.data);
    else if (ev.type === "step") setSteps((s) => s.some((x) => x.id === ev.data.id) ? s.map((x) => x.id === ev.data.id ? { ...x, ...ev.data } : x) : [...s, ev.data]);
    else if (ev.type === "error") setError(ev.data);
    else if (ev.type === "result") { setRes(ev.data); setDrafts(ev.data.drafts); }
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
  const upload = async (f?: File) => {
    if (!f) return; setFilename(f.name);
    if (/\.xlsx?$/i.test(f.name)) {
      const bytes = new Uint8Array(await f.arrayBuffer()); let binary = ""; bytes.forEach((b) => binary += String.fromCharCode(b));
      setFileBase64(btoa(binary)); setCsv("");
    } else { setFileBase64(""); setCsv(await f.text()); }
  };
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

      <details className="panel"><summary>Your business details (saved in this browser)</summary>
        <div className="grid" style={{ marginTop: 10 }}>
          <label>Business name<input value={profile.business} onChange={setP("business")} /></label>
          <label>UPI ID (adds a pay link)<input value={profile.upiId} onChange={setP("upiId")} placeholder="name@bank" /></label>
          <label>Late fee % per month (0 = none)<input type="number" min={0} max={10} value={profile.lateFeePercent} onChange={setP("lateFeePercent")} /></label>
          <label>Home currency (totals and conversions)<select value={profile.homeCurrency ?? "INR"} onChange={(e) => setProfile({ ...profile, homeCurrency: e.target.value })}>{HOME_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
          <label>Email sign-off<input value={profile.signature} onChange={setP("signature")} placeholder="Priya, Accounts" /></label>
        </div>
      </details>

      <div className="panel">
        <label>Invoices as CSV or Excel (.csv, .xlsx, .xls) (columns: invoice_id, client, email, amount, due_date, optional currency, status)
          <textarea className="csv" value={csv} onChange={(e) => { setFileBase64(""); setFilename(""); setCsv(e.target.value); }} placeholder="Paste your sheet here, upload a file, or load the sample." spellCheck={false} /></label>
        <div className="row">
          <button onClick={() => { setFileBase64(""); setFilename(""); setCsv(sample()); }}>Load sample data</button>
          <label style={{ margin: 0 }}>or upload <input type="file" accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => upload(e.target.files?.[0])} style={{ width: "auto", border: 0, background: "none" }} /></label>
        </div>
        <label style={{ marginTop: 12 }}>What should the agent do?<textarea value={request} onChange={(e) => setRequest(e.target.value)} /></label>
        <div className="row">
          <label style={{ margin: 0 }}>Email language <select style={{ width: "auto" }} value={language} onChange={(e) => setLanguage(e.target.value)}>{LANGS.map((x) => <option key={x}>{x}</option>)}</select></label>
          <button className="primary" disabled={busy || (!csv.trim() && !fileBase64) || request.length < 5} onClick={run}>{busy ? "Working…" : "Chase overdue invoices"}</button>
        </div>
      </div>

      {error && <div className="panel err" role="alert">{error}</div>}
      {plan.length > 0 && (<><h2>Plan</h2><div className="panel"><ol className="plan">{plan.map((p, i) => <li key={i}>{p}</li>)}</ol></div></>)}
      {steps.length > 0 && (<><h2>Progress</h2><div className="panel" aria-live="polite">
        {steps.map((s) => (<div className="step" key={s.id}><span className={`badge ${s.status}`}>{s.status}</span>
          <div><strong>{s.tool}</strong> <span className="small">{s.why}</span>{s.detail ? <span className="small"> · {s.detail}</span> : null}{s.summary ? <div className={`small ${s.status}`}>{s.summary}</div> : null}</div></div>))}
      </div></>)}

      {res && (<>
        <h2>Result</h2>
        <div className="panel"><span className="big">{drafts.length}</span> draft{drafts.length === 1 ? "" : "s"} ready{elapsed !== null ? ` in ${elapsed}s` : ""} · overdue total <strong>{res.overdueHome ? money(res.overdueHome.currency, res.overdueHome.total) : "n/a"}</strong>
          {res.overdueHome && Object.keys(res.overdueByCurrency ?? {}).length > 0 && (<p className="small" style={{ margin: "6px 0 0" }}>
            {Object.entries(res.overdueByCurrency ?? {}).map(([c, v]) => money(c, v)).join(" + ")}
            {res.overdueHome.rates.length > 0 ? ` converted to ${res.overdueHome.currency} at ECB reference rates (${Array.from(new Set(res.overdueHome.rates.map((r) => r.date))).join(", ")}), approximate.` : ""}
            {res.overdueHome.missing.length > 0 ? ` Not in the total (no rate available): ${res.overdueHome.missing.join(", ")}.` : ""}
          </p>)}
          <p style={{ margin: "8px 0 0" }}>{res.summary}</p>
          {res.undrafted.length > 0 && <p className="failed small">Not drafted (agent could not finish): {res.undrafted.join(", ")}. Run it again to retry these.</p>}
          <div className="row"><button onClick={tracker}>Download tracker CSV</button></div></div>

        {drafts.map((d) => (
          <div className={`card ${d.stage} ${done[d.invoice_id] ? "sent" : ""}`} key={d.invoice_id}>
            <strong>{d.client}</strong> <span className="small">{d.invoice_id}</span>
            <div className="meta"><span>{d.currency} {d.amount.toLocaleString("en-IN")}</span><span>{d.daysOverdue} days overdue</span><span>Tone: {d.stage}</span><span>{d.email}</span></div>
            <label>Subject<input value={d.subject} onChange={(e) => setDrafts(drafts.map((x) => x.invoice_id === d.invoice_id ? { ...x, subject: e.target.value } : x))} /></label>
            <label style={{ marginTop: 8 }}>Message<textarea style={{ minHeight: 140 }} value={d.body} onChange={(e) => setDrafts(drafts.map((x) => x.invoice_id === d.invoice_id ? { ...x, body: e.target.value } : x))} /></label>
            <div className="confirm">{done[d.invoice_id] && done[d.invoice_id] !== "Draft ready — not sent" ? done[d.invoice_id] + "." : (<>{live ? "Approving sends this email to the client." : "Approve to prepare this email. It is not sent automatically."} <button onClick={() => approve(d)}>{done[d.invoice_id] === "Draft ready — not sent" ? "Reopen draft" : "Approve"}</button></>)} <button onClick={() => markPaid(d.invoice_id)}>Mark as paid</button></div>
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
