import { firebaseConfig, isFirebaseConfigured } from "./firebase-config.js";

const LOCAL_STORAGE_KEY = "um-pharmacy-employee-debts-v1";
const SDK_VERSION = "10.12.5";

function makeId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function journalFields(entry) {
  const { op, ...fields } = entry;
  return fields;
}

function readLocalData() {
  try {
    const saved = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY));
    return {
      employees: Array.isArray(saved?.employees) ? saved.employees : [],
      transactions: Array.isArray(saved?.transactions) ? saved.transactions : []
    };
  } catch {
    return { employees: [], transactions: [] };
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export class LocalStore {
  constructor() {
    this.mode = "local";
    this.state = "local";
    this.data = readLocalData();
  }

  async start(handlers) {
    this.handlers = handlers;
    handlers.onEmployees(this.data.employees);
    handlers.onTransactions(this.data.transactions);
    handlers.onState?.("local");
    return () => {};
  }

  persist() {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(this.data));
  }

  emit() {
    this.handlers.onEmployees(this.data.employees);
    this.handlers.onTransactions(this.data.transactions);
  }

  async addEmployee(name) {
    this.data.employees.push({ id: makeId(), name, createdAt: Date.now() });
    this.persist();
    this.emit();
  }

  async addTransaction(transaction) {
    this.data.transactions.push({ ...transaction, id: makeId(), createdAt: Date.now() });
    this.persist();
    this.emit();
  }

  async updateTransaction(id, patch) {
    this.data.transactions = this.data.transactions.map(t => (t.id === id ? { ...t, ...patch } : t));
    this.persist();
    this.emit();
  }

  async deleteTransaction(id) {
    this.data.transactions = this.data.transactions.filter(t => t.id !== id);
    this.persist();
    this.emit();
  }

  removeEmployeeJournal(id) {
    this.data.employees = this.data.employees.filter(e => e.id !== id);
    this.persist();
  }

  removeTransactionJournal(id) {
    this.data.transactions = this.data.transactions.filter(t => t.id !== id);
    this.persist();
  }

  clear() {
    this.data = { employees: [], transactions: [] };
    this.persist();
  }
}

export class CloudStore {
  constructor() {
    this.mode = "cloud";
    this.state = "connecting";
    this.employees = [];
    this.transactions = [];
    this.serverSeen = 0;
    this.initOk = false;
    this.journalOn = false;
    this.confirmedDone = false;
    this.retryTimer = null;
    this.retryDelay = 4000;
    this.flushTimer = null;
    this.flushDelay = 3000;
    this.watchTimer = null;
    this.probing = false;
    this.inflight = new Set();
  }

  setState(next) {
    if (this.state === next) return;
    this.state = next;
    this.handlers?.onState?.(next);
  }

  async start(handlers) {
    this.handlers = handlers;
    this.local = new LocalStore();
    this.local.handlers = handlers;
    this.confirmedP = new Promise(resolve => { this.resolveConfirmed = resolve; });
    this.init().catch(() => { this.scheduleRetry(); });
    await Promise.race([this.confirmedP, sleep(6000)]);
    if (!this.confirmedDone) {
      this.journalOn = true;
      this.emitMerged();
      this.setState("local");
    }
    this.onOnline = () => {
      this.retryDelay = 4000;
      this.retryNow();
    };
    this.onOffline = () => this.degrade();
    window.addEventListener("online", this.onOnline);
    window.addEventListener("offline", this.onOffline);
    // The Firestore SDK swallows transient stream failures silently (it retries
    // from cache), so a real connection label needs its own heartbeat probe.
    this.watchTimer = setInterval(() => { this.probe(); }, 10000);
    return () => this.dispose();
  }

  async init() {
    if (this.initOk) return true;
    if (this.initializing) return this.initializing;
    this.initializing = (async () => {
      const [appModule, firestore, authModule] = await Promise.all([
        import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-app.js`),
        import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-firestore.js`),
        import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-auth.js`)
      ]);
      this.app = appModule.initializeApp(firebaseConfig, "um-debts-app");
      const auth = authModule.getAuth(this.app);
      if (!auth.currentUser) await authModule.signInAnonymously(auth);
      try {
        this.db = firestore.initializeFirestore(this.app, {
          localCache: firestore.persistentLocalCache({ tabManager: firestore.persistentMultipleTabManager() })
        });
      } catch {
        this.db = firestore.getFirestore(this.app);
      }
      this.FS = firestore;
      this.employeesRef = firestore.collection(this.db, "employees");
      this.transactionsRef = firestore.collection(this.db, "transactions");

      const normalize = snapshot => snapshot.docs.map(document => {
        const data = document.data();
        return {
          ...data,
          id: document.id,
          createdAt: data.createdAt?.toMillis?.() ?? Date.now()
        };
      });

      const onCollection = (key, ref) => firestore.onSnapshot(ref, snapshot => {
        // Only a snapshot with no cached gap and no pending local writes is a
        // server-confirmed view — journal pruning/confirm must ignore the rest
        // or rejected writes get silently dropped from the journal.
        const serverState = !snapshot.metadata.isFromCache && !snapshot.metadata.hasPendingWrites;
        this[key] = normalize(snapshot);
        if (serverState) this.pruneJournal();
        this.emitMerged();
        if (!this.confirmedDone) {
          if (serverState) {
            this.serverSeen += 1;
            if (this.serverSeen >= 2) this.confirm();
          } else if (!this.journalOn) {
            this.setState("syncing");
          }
        } else {
          this.refreshState();
        }
      }, () => {
        // stream died (network drop or auth expiry) — keep journaling locally, auto-retry
        if (this.confirmedDone) {
          this.confirmedDone = false;
          this.serverSeen = 0;
          this.journalOn = true;
          if (this.confirmedResolved) {
            this.confirmedP = new Promise(resolve => { this.resolveConfirmed = resolve; });
            this.confirmedResolved = false;
          }
          this.setState("local");
        }
        this.scheduleRetry();
      });

      this.unsubscribers = [
        onCollection("employees", this.employeesRef),
        onCollection("transactions", this.transactionsRef)
      ];
      this.initOk = true;
      return true;
    })();
    try {
      return await this.initializing;
    } finally {
      this.initializing = null;
    }
  }

  confirm() {
    if (this.confirmedDone) return;
    this.confirmedDone = true;
    this.journalOn = false;
    this.resolveConfirmed?.();
    this.confirmedResolved = true;
    clearTimeout(this.retryTimer);
    this.refreshState();
    const pending = this.local.data.employees.length + this.local.data.transactions.length;
    if (pending > 0) this.flushPending();
  }

  refreshState() {
    if (!this.confirmedDone || this.journalOn) { this.setState("local"); return; }
    const pending = this.local.data.employees.length + this.local.data.transactions.length;
    this.setState(pending ? "syncing" : "online");
  }

  degrade() {
    if (!this.initOk) return;
    if (this.state !== "online" && this.state !== "syncing") return;
    this.confirmedDone = false;
    this.serverSeen = 0;
    this.journalOn = true;
    if (this.confirmedResolved) {
      this.confirmedP = new Promise(resolve => { this.resolveConfirmed = resolve; });
      this.confirmedResolved = false;
    }
    this.emitMerged();
    this.setState("local");
    this.scheduleRetry();
  }

  async probe() {
    if (!this.initOk || this.probing) return;
    const reachable = async () => {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = setTimeout(() => ctrl?.abort(), 7000);
      try {
        // Opaque response is fine — resolving at all means the network path to
        // Firestore is alive; the SDK itself never surfaces transient drops.
        await fetch(`https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/employees`, { mode: "no-cors", cache: "no-store", signal: ctrl?.signal });
        return true;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    };
    this.probing = true;
    try {
      if (this.state === "online" || this.state === "syncing") {
        if (!await reachable()) this.degrade();
      } else if (this.state === "local" && !this.confirmedDone) {
        if (await reachable()) this.reconnect();
      }
    } finally {
      this.probing = false;
    }
  }

  reconnect() {
    // Network is back: the SDK's watch stream may still be in a long internal
    // backoff, so tear the listeners down and reattach from scratch.
    clearTimeout(this.retryTimer);
    this.unsubscribers?.forEach(fn => fn());
    this.unsubscribers = null;
    this.initOk = false;
    this.setState("connecting");
    this.init().then(() => this.flushPending()).catch(() => {
      this.initOk = false;
      this.setState("local");
      this.scheduleRetry();
    });
  }

  scheduleRetry() {
    if (this.confirmedDone) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.init().then(() => this.flushPending()).catch(() => {
        this.retryDelay = Math.min(this.retryDelay * 2, 60000);
        this.scheduleRetry();
      });
    }, this.retryDelay);
  }

  async retryNow() {
    if (this.confirmedDone) {
      this.flushPending();
      return;
    }
    this.setState("connecting");
    clearTimeout(this.retryTimer);
    this.retryDelay = 4000;
    this.init().catch(() => {});
    const confirmed = await Promise.race([this.confirmedP.then(() => true), sleep(5000).then(() => false)]);
    if (!confirmed && !this.confirmedDone) {
      this.journalOn = true;
      this.emitMerged();
      this.setState("local");
      this.scheduleRetry();
    }
  }

  emitMerged() {
    const empIds = new Set(this.employees.map(e => e.id));
    let txs = [...this.transactions];
    for (const j of this.local.data.transactions) {
      if (j.op === "delete") txs = txs.filter(t => t.id !== j.id);
      else if (j.op === "update") txs = txs.map(t => (t.id === j.id ? { ...t, ...journalFields(j) } : t));
      else if (!txs.some(t => t.id === j.id)) txs.push(j);
    }
    this.mergedTransactions = txs;
    this.handlers.onEmployees([...this.employees, ...this.local.data.employees.filter(e => !empIds.has(e.id))]);
    this.handlers.onTransactions(txs);
  }

  pruneJournal() {
    const empIds = new Set(this.employees.map(e => e.id));
    const txIds = new Set(this.transactions.map(t => t.id));
    for (const emp of [...this.local.data.employees]) {
      if (empIds.has(emp.id)) this.local.removeEmployeeJournal(emp.id);
    }
    for (const tx of [...this.local.data.transactions]) {
      if (!tx.op && txIds.has(tx.id)) this.local.removeTransactionJournal(tx.id);
    }
  }

  // Writes always land in the local journal first; the cloud push is idempotent
  // (client-generated doc ids) so retries and reconnects can never duplicate data.
  flushPending() {
    if (!this.initOk || !this.FS) return;
    const push = (ref, id, data, remove) => {
      if (this.inflight.has(id)) return;
      this.inflight.add(id);
      this.FS.setDoc(this.FS.doc(ref, id), data).then(() => {
        this.inflight.delete(id);
        remove(id);
        this.emitMerged();
        this.refreshState();
        if (!this.hasPending()) { this.flushDelay = 3000; clearTimeout(this.flushTimer); }
      }).catch(() => {
        this.inflight.delete(id);
        this.scheduleFlush();
      });
    };
    for (const emp of this.local.data.employees) {
      push(this.employeesRef, emp.id, { name: emp.name, createdAt: this.FS.serverTimestamp() }, id => this.local.removeEmployeeJournal(id));
    }
    for (const tx of this.local.data.transactions) {
      if (tx.op === "delete") {
        if (this.inflight.has(tx.id)) continue;
        this.inflight.add(tx.id);
        this.FS.deleteDoc(this.FS.doc(this.transactionsRef, tx.id)).then(() => {
          this.inflight.delete(tx.id);
          this.local.removeTransactionJournal(tx.id);
          this.emitMerged();
          this.refreshState();
          if (!this.hasPending()) { this.flushDelay = 3000; clearTimeout(this.flushTimer); }
        }).catch(() => {
          this.inflight.delete(tx.id);
          this.scheduleFlush();
        });
        continue;
      }
      const isUpdate = tx.op === "update";
      const payload = {
        employeeId: tx.employeeId,
        type: tx.type,
        amount: tx.amount,
        date: tx.date,
        createdAt: isUpdate ? this.FS.Timestamp.fromMillis(tx.createdAt || Date.now()) : this.FS.serverTimestamp()
      };
      if (tx.note) payload.note = String(tx.note).slice(0, 240);
      push(this.transactionsRef, tx.id, payload, id => this.local.removeTransactionJournal(id));
    }
    this.refreshState();
  }

  hasPending() {
    return this.local.data.employees.length + this.local.data.transactions.length > 0;
  }

  scheduleFlush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flushPending(), this.flushDelay);
    this.flushDelay = Math.min(this.flushDelay * 2, 30000);
  }

  async addEmployee(name) {
    const entry = { id: makeId(), name, createdAt: Date.now() };
    this.local.data.employees.push(entry);
    this.local.persist();
    this.emitMerged();
    if (this.initOk && !this.journalOn) this.flushPending();
    else this.setState("local");
  }

  async addTransaction(transaction) {
    const entry = {
      id: makeId(),
      employeeId: transaction.employeeId,
      type: transaction.type,
      amount: transaction.amount,
      date: transaction.date,
      createdAt: Date.now()
    };
    if (transaction.note) entry.note = String(transaction.note).slice(0, 240);
    this.local.data.transactions.push(entry);
    this.local.persist();
    this.emitMerged();
    if (this.initOk && !this.journalOn) this.flushPending();
    else this.setState("local");
  }

  async updateTransaction(id, patch) {
    const base = (this.mergedTransactions || []).find(t => t.id === id);
    const note = patch.note !== undefined ? patch.note : base?.note;
    const entry = {
      op: "update",
      id,
      employeeId: patch.employeeId ?? base?.employeeId,
      type: patch.type ?? base?.type,
      amount: patch.amount ?? base?.amount,
      date: patch.date ?? base?.date,
      createdAt: base?.createdAt ?? Date.now(),
      note: String(note || "")
    };
    this.local.data.transactions.push(entry);
    this.local.persist();
    this.emitMerged();
    if (this.initOk && !this.journalOn) this.flushPending();
    else this.setState("local");
  }

  async deleteTransaction(id) {
    this.local.data.transactions.push({ op: "delete", id });
    this.local.persist();
    this.emitMerged();
    if (this.initOk && !this.journalOn) this.flushPending();
    else this.setState("local");
  }

  dispose() {
    clearTimeout(this.retryTimer);
    clearTimeout(this.flushTimer);
    clearInterval(this.watchTimer);
    globalThis.window?.removeEventListener?.("online", this.onOnline);
    globalThis.window?.removeEventListener?.("offline", this.onOffline);
    this.unsubscribers?.forEach(fn => fn());
    this.unsubscribers = null;
  }
}

export function createStore() {
  const forcedLocal = /[?&]demo=local(&|$)/.test(globalThis.location?.search || "");
  if (!isFirebaseConfigured() || forcedLocal) return new LocalStore();
  return new CloudStore();
}
