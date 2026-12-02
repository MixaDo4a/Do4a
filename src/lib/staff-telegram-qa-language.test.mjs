import assert from "node:assert/strict";
import test from "node:test";
import { hasRussianProse } from "./staff-telegram-qa-language.ts";

test("accepts Russian prose with technical identifiers", () => {
  assert.equal(hasRussianProse("Деплой готов. SHA коммита: 4a91d2e8c77a4f6b9d10a2c3e4f5678901234567."), true);
});

test("rejects English-only status text", () => {
  assert.equal(hasRussianProse("Owner declined the date-scoped busy-check change."), false);
});

test("allows URLs and hashes alongside Russian prose", () => {
  assert.equal(hasRussianProse("Проверка доступна: https://preview.example.com, коммит `e12ab34`"), true);
});
