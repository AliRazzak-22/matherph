import test from "node:test";
import assert from "node:assert/strict";
import {
  localDateString,
  parseAmount,
  summarizeTransactions,
  withRunningBalances
} from "../js/accounting.js";

test("parses Arabic, Persian and formatted IQD amounts as safe integers", () => {
  assert.equal(parseAmount("25,000"), 25000);
  assert.equal(parseAmount("٢٥٠٠٠"), 25000);
  assert.equal(parseAmount("۲۵۰۰۰"), 25000);
  assert.equal(parseAmount("0"), null);
  assert.equal(parseAmount("12.5"), null);
  assert.equal(parseAmount("-500"), null);
  assert.equal(parseAmount("abc"), null);
});

test("calculates debt, payment and remaining balance without floating point arithmetic", () => {
  const summary = summarizeTransactions([
    { type: "debt", amount: 100000 },
    { type: "debt", amount: 25000 },
    { type: "payment", amount: 75000 }
  ]);
  assert.deepEqual(summary, { debts: 125000, payments: 75000, balance: 50000 });
});

test("supports zero and employee credit balances", () => {
  assert.equal(summarizeTransactions([{ type: "debt", amount: 5000 }, { type: "payment", amount: 5000 }]).balance, 0);
  assert.equal(summarizeTransactions([{ type: "payment", amount: 5000 }]).balance, -5000);
});

test("running balances follow transaction date, not entry order", () => {
  const transactions = [
    { id: "payment", type: "payment", amount: 3000, date: "2026-12-03", createdAt: 2 },
    { id: "debt", type: "debt", amount: 10000, date: "2026-12-01", createdAt: 3 },
    { id: "old-payment", type: "payment", amount: 2000, date: "2026-12-02", createdAt: 1 }
  ];
  const balances = withRunningBalances(transactions);
  assert.equal(balances.get("debt"), 10000);
  assert.equal(balances.get("old-payment"), 8000);
  assert.equal(balances.get("payment"), 5000);
});

test("current date uses local calendar fields", () => {
  assert.equal(localDateString(new Date(2026, 11, 28, 23, 59)), "2026-12-28");
});
