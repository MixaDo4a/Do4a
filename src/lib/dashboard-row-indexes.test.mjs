import { test } from "node:test";
import assert from "node:assert/strict";
import { groupDashboardRows, indexDashboardParticipants } from "./dashboard-row-indexes.ts";

test("grouping preserves filter order, includes duplicates, and has no stray stores", () => {
  const rows = [
    { store: "a", amount: 1 },
    { store: "b", amount: 2 },
    { store: "a", amount: 1 },
    { store: "a", amount: 3 },
  ];
  const byStore = groupDashboardRows(rows, (row) => row.store);
  assert.deepEqual(byStore.get("a"), rows.filter((row) => row.store === "a"));
  assert.deepEqual(byStore.get("b"), [rows[1]]);
  assert.equal(byStore.has("c"), false);
});

test("employee index matches the former per-employee traversal, including first duplicate and order", () => {
  const shifts = [
    { id: 1, participants: [{ id: "a", hours: 2 }, { id: "a", hours: 9 }, { id: "b", hours: 3 }] },
    { id: 2, participants: [] },
    { id: 3, participants: [{ id: "b", hours: 1 }, { id: "a", hours: 6 }] },
  ];
  const project = (shift, participant) => [shift.id, participant.hours];
  const actual = indexDashboardParticipants(shifts, (shift) => shift.participants, (p) => p.id, project);
  for (const id of ["a", "b", "c"]) {
    const expected = shifts.flatMap((shift) => {
      const match = shift.participants.find((p) => p.id === id);
      return match ? [project(shift, match)] : [];
    });
    assert.deepEqual(actual.get(id) ?? [], expected);
  }
  assert.equal(indexDashboardParticipants([], (s) => s.participants, (p) => p.id, project).size, 0);
});
