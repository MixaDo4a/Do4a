import assert from "node:assert/strict";
import test from "node:test";
import { canOpenForEmployeeAtAvailableStore } from "./open-shift-eligibility.ts";

const available = new Set(["leningradskaya"]);

test("allows an employee at another active assigned store when the primary store is busy", () => {
  assert.equal(canOpenForEmployeeAtAvailableStore([
    { store_id: "kalinina", valid_from: "2026-01-01", valid_to: null },
    { store_id: "leningradskaya", valid_from: "2026-11-01", valid_to: null },
  ], "kalinina", available, "2026-12-02"), true);
});

test("does not offer an employee whose only active assignment is at a busy store", () => {
  assert.equal(canOpenForEmployeeAtAvailableStore([
    { store_id: "kalinina", valid_from: "2026-01-01", valid_to: null },
  ], "kalinina", available, "2026-12-02"), false);
});

test("ignores assignments outside their validity dates", () => {
  assert.equal(canOpenForEmployeeAtAvailableStore([
    { store_id: "leningradskaya", valid_from: "2026-01-01", valid_to: "2026-12-01" },
  ], null, available, "2026-12-02"), false);
});

test("preserves legacy primary-store fallback when no assignments exist", () => {
  assert.equal(canOpenForEmployeeAtAvailableStore([], "leningradskaya", available, "2026-12-02"), true);
  assert.equal(canOpenForEmployeeAtAvailableStore([], "kalinina", available, "2026-12-02"), false);
});
