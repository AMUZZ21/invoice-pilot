import { test } from "node:test";
import assert from "node:assert/strict";
import { languageErrors } from "../src/lib/validate";

test("English and unknown languages are never rejected", () => {
  assert.deepEqual(languageErrors("English", "Reminder INV-1", "Dear client, please pay 500."), []);
  assert.deepEqual(languageErrors("Klingon", "x", "anything"), []);
});
test("Hindi: English text rejected, Devanagari accepted", () => {
  assert.equal(languageErrors("Hindi", "Reminder INV-101", "Dear Sharma Traders, please pay invoice INV-101 of 45000.").length, 1);
  assert.deepEqual(languageErrors("Hindi", "बीजक INV-101 का अनुस्मारक", "प्रिय शर्मा ट्रेडर्स, बीजक INV-101 की राशि 45000 रुपये अभी बकाया है। कृपया भुगतान की तारीख बताएं।"), []);
});
test("Telugu and Tamil need their own script", () => {
  assert.equal(languageErrors("Telugu", "Reminder", "Please pay invoice INV-5 of 1200 soon.").length, 1);
  assert.deepEqual(languageErrors("Telugu", "INV-5 రిమైండర్", "ప్రియమైన క్లయింట్, ఇన్వాయిస్ INV-5 మొత్తం 1200 బాకీ ఉంది. దయచేసి చెల్లించండి."), []);
  assert.deepEqual(languageErrors("Tamil", "INV-5 நினைவூட்டல்", "அன்புள்ள வாடிக்கையாளரே, விலைப்பட்டியல் INV-5 தொகை 1200 நிலுவையில் உள்ளது. தயவுசெய்து செலுத்தவும்."), []);
});
test("Spanish: English rejected, Spanish accepted", () => {
  assert.equal(languageErrors("Spanish", "Reminder INV-9", "Dear client, please pay the overdue invoice INV-9 of 300.").length, 1);
  assert.deepEqual(languageErrors("Spanish", "Recordatorio de la factura INV-9", "Estimado cliente, la factura INV-9 por 300 está vencida. Por favor, indique la fecha de pago. Gracias."), []);
});
test("An English subject is rejected even when the body is native", () => {
  assert.equal(languageErrors("Hindi", "Friendly reminder: Invoice INV-101 is pending", "प्रिय शर्मा ट्रेडर्स, INV-101 की राशि 45000 बकाया है। कृपया भुगतान करें।").length, 1);
});
