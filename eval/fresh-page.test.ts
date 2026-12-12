// Guards the "fresh page" requirement: business details must never be restored, saved or pre-filled.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const page = fs.readFileSync(path.join(process.cwd(), "src", "app", "page.tsx"), "utf8");

test("business details are never read from or written to browser storage", () => {
  assert.doesNotMatch(page, /getItem\(\s*["']pilot-memory["']/);
  assert.doesNotMatch(page, /setItem\(\s*["']pilot-memory["']/);
  assert.match(page, /removeItem\(\s*["']pilot-memory["']/, "old saved details are cleared");
});
test("the form starts completely blank", () => {
  assert.match(page, /NO_PROFILE: Profile = \{ business: "", upiId: "", lateFeePercent: 0, signature: "", equivalentCurrency: "" \}/);
  assert.match(page, /useState<Profile>\(NO_PROFILE\)/);
});
test("the details panel is open by default and the business name is required to run", () => {
  assert.match(page, /<details className="panel" open>/);
  assert.match(page, /!profile\.business\.trim\(\)/);
});
