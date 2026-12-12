import { test } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { parseInvoices, parseSpreadsheet } from "../src/lib/invoices";
import { runTool } from "../src/lib/tools";

const today = "2026-12-11";
const csv = (rows: string) => `invoice_id,client,email,amount,currency,due_date,status\n${rows}`;

test("CSV parser preserves quoted commas and escaped quotes", () => {
 const r = parseInvoices(csv('A1,"Alpha, Inc.",a@example.com,1000,INR,2026-12-01,sent'),today);
 assert.equal(r.invoices[0].client,"Alpha, Inc."); assert.equal(r.invoices.length,1);
});
test("CSV parser supports multiline quoted cells", () => {
 const r = parseInvoices(csv('A1,"Alpha\nIndustries",a@example.com,1000,INR,2026-12-01,sent'),today);
 assert.equal(r.invoices[0].client,"Alpha\nIndustries");
});
test("duplicate invoice IDs are reported and not loaded twice", () => {
 const r = parseInvoices(csv('A1,Alpha,a@example.com,1000,INR,2026-12-01,sent\nA1,Beta,b@example.com,2000,INR,2026-12-01,sent'),today);
 assert.equal(r.invoices.length,1); assert.match(r.skipped[0],/duplicate invoice A1/);
});
test("invalid dates and invalid amounts are skipped", () => {
 const r = parseInvoices(csv('A1,Alpha,a@example.com,1000,INR,2026-02-31,sent\nA2,Beta,b@example.com,-5,INR,2026-12-01,sent'),today);
 assert.equal(r.invoices.length,0); assert.equal(r.skipped.length,2);
});
test("XLSX workbook parsing works", () => {
 const wb = XLSX.utils.book_new(); const ws = XLSX.utils.aoa_to_sheet([["invoice_id","client","email","amount","currency","due_date","status"],["A1","Alpha","a@example.com",1000,"INR","2026-12-01","sent"]]); XLSX.utils.book_append_sheet(wb,ws,"Invoices");
 const buf = XLSX.write(wb,{type:"buffer",bookType:"xlsx"}) as Buffer;
 const r = parseSpreadsheet(buf,"invoices.xlsx",today); assert.equal(r.invoices[0].id,"A1");
});
test("server rules exclude paid and disputed invoices regardless of model intent", () => {
 const base:any = { today, invoices: [], skipped: [], history: {}, profile: {business:"",upiId:"",lateFeePercent:0,signature:""}, drafts: [] };
 const paid:any = {id:"P1",client:"Paid",email:"p@example.com",amount:100,currency:"INR",dueDate:"2026-12-01",status:"paid",daysOverdue:10,stage:"firm"};
 const disputed:any = {...paid,id:"D1",status:"disputed"}; base.invoices=[paid,disputed];
 const out = JSON.parse(runTool("read_invoices",{},base)); assert.equal(out.eligible.length,0); assert.equal(out.excluded.length,2);
});
test("history cooldown and three-reminder cap are enforced", () => {
 const inv:any = {id:"A1",client:"A",email:"a@example.com",amount:100,currency:"INR",dueDate:"2026-12-01",status:"sent",daysOverdue:10,stage:"firm"};
 const ctx:any = {today,invoices:[inv],skipped:[],history:{A1:{last:"2026-12-10",count:1}},profile:{business:"",upiId:"",lateFeePercent:0,signature:""},drafts:[]};
 assert.match(JSON.parse(runTool("read_invoices",{},ctx)).excluded[0].reason,/Reminded/);
 ctx.history.A1={last:"2026-12-01",count:3}; assert.match(JSON.parse(runTool("read_invoices",{},ctx)).excluded[0].reason,/3 times/);
});
