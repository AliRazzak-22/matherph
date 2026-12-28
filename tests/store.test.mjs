import test from "node:test";
import assert from "node:assert/strict";
import { CloudStore } from "../js/store.js";

function harness() {
  const store = new CloudStore();
  store.handlers = { onEmployees() {}, onTransactions() {}, onState() {}, onNotice() {} };
  store.local = {
    data: { employees: [], transactions: [] },
    persist() {},
    removeEmployeeJournal(id) { this.data.employees = this.data.employees.filter(e => e.id !== id); },
    removeTransactionJournal(id) { this.data.transactions = this.data.transactions.filter(t => t.id !== id); }
  };
  store.initOk = true;
  store.confirmedDone = true;
  store.journalOn = false;
  store.employeesRef = "employees";
  store.transactionsRef = "transactions";
  const calls = [];
  store.FS = {
    doc: (ref, id) => ({ ref, id }),
    setDoc: (ref, data) => {
      const entry = { ref, data, resolve: null, reject: null };
      entry.promise = new Promise((res, rej) => { entry.resolve = res; entry.reject = rej; });
      calls.push(entry);
      return entry.promise;
    },
    serverTimestamp: () => "SERVER_TS"
  };
  return { store, calls };
}

test("writes land in the local journal first and push with the same doc id", async () => {
  const { store, calls } = harness();
  await store.addEmployee("أحمد");
  assert.equal(store.local.data.employees.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].ref.ref, "employees");
  assert.equal(calls[0].data.name, "أحمد");
  const journalId = store.local.data.employees[0].id;
  assert.equal(calls[0].ref.id, journalId);
  calls[0].resolve();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(store.local.data.employees.length, 0);
});

test("failed cloud writes keep the journal entry and never lose data", async () => {
  const { store, calls } = harness();
  await store.addTransaction({ employeeId: "e1", type: "payment", amount: 25000, date: "2026-12-15" });
  assert.equal(store.local.data.transactions.length, 1);
  calls[0].reject(new Error("unavailable"));
  await new Promise(r => setTimeout(r, 0));
  assert.equal(store.local.data.transactions.length, 1);
  store.dispose();
});

test("repeated flushes while in-flight do not duplicate cloud pushes", async () => {
  const { store, calls } = harness();
  await store.addEmployee("زينب");
  store.flushPending();
  store.flushPending();
  assert.equal(calls.length, 1);
  calls[0].resolve();
  await new Promise(r => setTimeout(r, 0));
});

test("journal entries already present on the server are pruned on snapshot", () => {
  const { store } = harness();
  store.local.data.employees.push({ id: "x1", name: "علي", createdAt: 1 });
  store.employees = [{ id: "x1", name: "علي", createdAt: 1 }];
  store.pruneJournal();
  assert.equal(store.local.data.employees.length, 0);
});

test("degrade flips a confirmed store into local journaling with no cloud pushes", async () => {
  const { store, calls } = harness();
  store.state = "online";
  store.degrade();
  assert.equal(store.journalOn, true);
  assert.equal(store.confirmedDone, false);
  assert.equal(store.state, "local");
  await store.addTransaction({ employeeId: "e1", type: "payment", amount: 1000, date: "2026-12-28" });
  assert.equal(store.local.data.transactions.length, 1);
  assert.equal(calls.length, 0);
  store.dispose();
});
