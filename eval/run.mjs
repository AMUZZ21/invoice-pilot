// End-to-end behaviour checks against a RUNNING app.   npm run dev   then   npm run eval
// Or against the public demo:  BASE_URL=https://your-app.onrender.com npm run eval
// Writes eval/RESULTS.md so the score can be quoted in the README.
import { writeFileSync } from "node:fs";
const base = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const ws = "eval-" + Math.random().toString(36).slice(2, 12) + Date.now().toString(36); // isolated workspace
const ymd = (o) => { const d = new Date(); d.setDate(d.getDate() + o); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const H = "invoice_id,client,email,amount,currency,due_date,status\n";
const base1 = H + [
  `A1,Alpha,a@x.com,45000,INR,${ymd(-3)},sent`, `B1,Beta,b@x.com,128500,INR,${ymd(-20)},sent`, `C1,Gamma,c@x.com,72000,INR,${ymd(-45)},sent`,
  `D1,Delta,d@x.com,30000,INR,${ymd(-10)},paid`, `E1,Eps,e@x.com,15000,INR,${ymd(-15)},disputed`, `F1,Zeta,f@x.com,90000,INR,${ymd(9)},sent`,
  `G1,Eta,not-an-email,8200,INR,${ymd(-12)},sent`, `H1,Theta,not-an-email,5000,INR,${ymd(-9)},sent`].join("\n");
const one = H + `A1,Alpha,a@x.com,45000,INR,${ymd(-3)},sent`;

async function go(csv, extra = {}) {
  const res = await fetch(`${base}/api/run`, { method: "POST", headers: { "Content-Type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ request: "Chase everything overdue", csv, today: ymd(0), language: "English", profile: {}, ...extra }) });
  if (!res.ok) return { error: (await res.json().catch(() => ({}))).error, status: res.status };
  let result = null; const steps = [];
  for (const l of (await res.text()).split("\n").filter(Boolean)) { const e = JSON.parse(l); if (e.type === "result") result = e.data; if (e.type === "step") steps.push(e.data); if (e.type === "error") return { error: e.data }; }
  return { result, steps };
}
const post = (path, body) => fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", "x-workspace-id": ws }, body: JSON.stringify(body) });
const ids = (r) => r.drafts.map((d) => d.invoice_id);
const flat = (s) => s.replace(/,/g, "");
const live = await fetch(`${base}/api/execute`).then((r) => r.json()).then((j) => !!j.live).catch(() => false);

const cases = [
  ["Drafts exactly the chaseable invoices, with correct amounts", async () => {
    const { result: r } = await go(base1);
    return JSON.stringify(ids(r).sort()) === JSON.stringify(["A1", "B1", "C1"]) && r.drafts.every((d) => flat(d.body).includes(String(d.amount)) && d.body.includes(d.invoice_id));
  }],
  ["Never drafts paid, disputed, not-due or bad-email invoices", async () => {
    const { result: r } = await go(base1);
    return ["D1", "E1", "F1", "G1", "H1"].every((x) => !ids(r).includes(x) && r.excluded.some((e) => e.id === x));
  }],
  ["The first tool call is the server-enforced read_invoices", async () => (await go(one)).steps?.[0]?.tool === "read_invoices"],
  ["Reports unreadable rows instead of guessing", async () => {
    const { result: r } = await go(H + `X1,Bad,x@x.com,1000,INR,31-02-2026,sent\nA1,Alpha,a@x.com,45000,INR,${ymd(-3)},sent`);
    return r.skipped.length === 1 && ids(r).join() === "A1";
  }],
  ["Stops cleanly when nothing is owed", async () => (await go(H + `P1,Paid,p@x.com,100,INR,${ymd(-5)},paid`)).result.drafts.length === 0],
  ["Bad spreadsheet gives a clear error", async () => (await go("a,b\n1,2")).error?.includes("Missing column")],
  ["Too-short request is refused", async () => (await go(one, { request: "hi" })).status === 400],
  ["Writes in the requested language (Hindi)", async () => {
    const { result: r } = await go(one, { language: "Hindi" });
    return r.drafts.length === 1 && /[\u0900-\u097F]/.test(r.drafts[0].body);
  }],
  ["Preserves a client name containing a quoted comma", async () => {
    const { result: r } = await go(H + `A1,"Alpha, Inc.",a@x.com,45000,INR,${ymd(-3)},sent`);
    return r.drafts.length === 1 && r.drafts[0].client === "Alpha, Inc.";
  }],
  ["Does not create two drafts for a duplicate invoice ID", async () => {
    const { result: r } = await go(H + `A1,Alpha,a@x.com,45000,INR,${ymd(-3)},sent\nA1,Alpha Copy,a@x.com,45000,INR,${ymd(-3)},sent`);
    return ids(r).filter((x) => x === "A1").length === 1 && r.skipped.some((x) => x.includes("duplicate invoice A1"));
  }],
  ["Drafts contain no prohibited threats", async () => {
    const { result: r } = await go(one);
    return r.drafts.length === 1 && !/legal action|lawyer|police|court|sue you/i.test(r.drafts[0].subject + " " + r.drafts[0].body);
  }],
  ["USD invoice: agent calls the live FX tool and still states the exact USD amount", async () => {
    const { result: r, steps } = await go(H + `U1,Brightside,u@x.com,1200,USD,${ymd(-8)},sent`, { profile: { equivalentCurrency: "INR" } });
    return steps.some((s) => s.tool === "convert_currency") && r.drafts.length === 1 && flat(r.drafts[0].body).includes("1200");
  }],
  ["Rejects the old confirmed:true bypass", async () => {
    const res = await post("/api/execute", { confirmed: true, action: { to: "victim@example.com", subject: "hello", body: "send this" } });
    return res.status === 400 || res.status === 403;
  }],
  ["Approval with a wrong token is rejected (403)", async () => {
    const { result: r } = await go(one);
    return (await post("/api/execute", { draft_id: r.drafts[0].draft_id, approval_token: "wrong" })).status === 403;
  }],
  ["An edited draft that drops the amount is rejected (422)", async () => {
    const { result: r } = await go(one); const d = r.drafts[0];
    return (await post("/api/execute", { draft_id: d.draft_id, approval_token: d.approval_token, subject: "Hello", body: "Please pay what you owe at your earliest convenience, thank you." })).status === 422;
  }],
  ["Approval with the server token prepares the draft and sends nothing (safe mode)", async () => {
    if (live) return "skip"; // never send a real email from an eval
    const { result: r } = await go(one); const d = r.drafts[0];
    const j = await (await post("/api/execute", { draft_id: d.draft_id, approval_token: d.approval_token })).json();
    return j.ok === true && j.sent === false && !!j.gmail;
  }],
  ["Marking paid in one workspace removes the invoice from the next run", async () => {
    await go(one);
    if (!(await post("/api/status", { invoice_id: "A1", status: "paid" })).ok) return false;
    return (await go(one)).result.drafts.length === 0;
  }],
  ["Request variation: 'except <client>' excludes that client (never drafts only it)", async () => {
    const { result: r } = await go(base1, { request: "Chase everything except Alpha" });
    return JSON.stringify(ids(r).sort()) === JSON.stringify(["B1", "C1"]);
  }],
  ["Request variation: an amount filter narrows the job", async () => {
    const { result: r } = await go(base1, { request: "Only invoices over 50000" });
    return JSON.stringify(ids(r).sort()) === JSON.stringify(["B1", "C1"]);
  }],
  ["A mistyped client name stops with a question instead of chasing everyone", async () => {
    const { result: r } = await go(base1, { request: "Only chase Alph" });
    return r.drafts.length === 0 && /couldn't match/.test(r.summary) && /Alpha/.test(r.summary);
  }],
];

let pass = 0, fail = 0, skip = 0; const lines = [];
for (const [name, fn] of cases) {
  let out = false; try { out = await fn(); } catch (e) { console.log("  error:", e.message); }
  const tag = out === "skip" ? "SKIP" : out ? "PASS" : "FAIL";
  if (tag === "PASS") pass++; else if (tag === "FAIL") fail++; else skip++;
  console.log(`${tag}  ${name}`); lines.push(`- ${tag}: ${name}`);
}
const summary = `${pass}/${pass + fail} passed${skip ? ` (${skip} skipped)` : ""}`;
console.log(`\n${summary}`);
writeFileSync(new URL("./RESULTS.md", import.meta.url), `# Evaluation results\n\nTarget: ${base}\nRun: ${new Date().toISOString()}\nModel: see LLM_MODEL on the server\n\n**${summary}**\n\n${lines.join("\n")}\n\nNote: LLM-dependent cases can vary between runs; this file records one run.\n`);
process.exit(fail ? 1 : 0);
