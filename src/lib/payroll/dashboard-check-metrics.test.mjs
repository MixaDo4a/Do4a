import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { summarizeDashboardChecks } from "./dashboard-check-metrics.ts";

const report = (net_revenue, receipt_count, items_sold_count) => ({ net_revenue, receipt_count, items_sold_count });

test("complete reports calculate weighted KPI values and include returns", () => {
  const result = summarizeDashboardChecks([report("1000.20", 10, 20), report(-100.20, 2, 10)]);
  assert.equal(result.averageCheck, 75);
  assert.equal(result.checkDepth, 2.5);
});

test("missing and implausible zero receipt counts do not inflate ratios", () => {
  for (const count of [null, 0]) {
    const result = summarizeDashboardChecks([report(1000, 10, 20), report(800, count, 10)]);
    assert.equal(result.receipts, 10);
    assert.equal(result.missingReceipts, 1);
    assert.equal(result.averageCheck, null);
    assert.equal(result.checkDepth, null);
  }
});

test("missing item count suppresses depth but leaves average check intact", () => {
  const result = summarizeDashboardChecks([report(1000, 10, 20), report(500, 5, null)]);
  assert.equal(result.averageCheck, 100);
  assert.equal(result.checkDepth, null);
});

test("a missing closing report is not equivalent to a zero-sale shift", () => {
  const known = report(100, 1, 2);
  assert.equal(summarizeDashboardChecks([known, report(0, 0, 0)]).averageCheck, 100);
  assert.equal(summarizeDashboardChecks([known, null]).averageCheck, null);
  assert.equal(summarizeDashboardChecks([known, null]).checkDepth, null);
});

test("dashboard generation cannot overwrite an existing plan and renders queried rows", async () => {
  const source = await readFile(new URL("../../app/dashboard/page.tsx", import.meta.url), "utf8");
  const block = source.split("if (generatedPlans.length) {")[1].split("const taskAssignmentsByEmployee")[0];
  assert.match(block, /\.upsert\(generatedPlans,\s*\{\s*onConflict: "store_id,period_start,period_end",\s*ignoreDuplicates: true\s*\}/);
  assert.match(block, /for \(const plan of savedPlans \?\? \[\]\)/);
  assert.match(block, /planByStore\.set\(plan\.store_id, plan\)/);
  assert.doesNotMatch(source, /planByStore\.set\(store\.id, generatedPlan\)/);
});
