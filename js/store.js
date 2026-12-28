import { firebaseConfig, isFirebaseConfigured } from "./firebase-config.js";

const LOCAL_STORAGE_KEY = "um-pharmacy-employee-debts-v1";
const SDK_VERSION = "10.12.5";

function makeId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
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

class CloudStore {
  constructor() {
    this.mode = "cloud";
    this.state = "connecting";
    this.employees = [];
    this.transactions = [];
    this.serverSeen = 0;
    this.initOk = false;
    this.journalOn = false;
    this.confirmedDone = false;
    this.migrating = false;
    this.retryTimer = null;
    this.retryDelay = 4000;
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
      this.emitJournal();
      this.setState("local");
    }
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
        this[key] = normalize(snapshot);
        if (key === "employees") this.handlers.onEmployees(this.employees);
        else this.handlers.onTransactions(this.transactions);
        if (!this.confirmedDone) {
          if (!snapshot.metadata.isFromCache) {
            this.serverSeen += 1;
            if (this.serverSeen >= 2) this.confirm();
          } else if (!this.journalOn) {
            this.setState("syncing");
          }
        } else if (snapshot.metadata.hasPendingWrites) {
          this.setState("syncing");
        } else {
          this.setState("online");
        }
      }, () => {
        if (!this.confirmedDone) this.scheduleRetry();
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
    this.setState("online");
    clearTimeout(this.retryTimer);
    const pending = this.local.data.employees.length + this.local.data.transactions.length;
    if (pending > 0) {
      this.migrate().then(() => {
        this.handlers.onNotice?.("تمت مزامنة بيانات هذا الجهاز مع السحابة");
      });
    }
  }

  scheduleRetry() {
    if (this.confirmedDone) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.init().catch(() => {
        this.retryDelay = Math.min(this.retryDelay * 2, 60000);
        this.scheduleRetry();
      });
    }, this.retryDelay);
  }

  async retryNow() {
    if (this.confirmedDone) {
      this.setState("online");
      return;
    }
    this.setState("connecting");
    clearTimeout(this.retryTimer);
    this.retryDelay = 4000;
    this.init().catch(() => {});
    const confirmed = await Promise.race([this.confirmedP.then(() => true), sleep(5000).then(() => false)]);
    if (!confirmed && !this.confirmedDone) {
      this.journalOn = true;
      this.emitJournal();
      this.setState("local");
      this.scheduleRetry();
    }
  }

  emitJournal() {
    this.handlers.onEmployees(this.local.data.employees);
    this.handlers.onTransactions(this.local.data.transactions);
  }

  static normalizeName(value) {
    return String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
  }

  async migrate() {
    if (this.migrating) return;
    this.migrating = true;
    const idMap = {};
    try {
      const existing = new Map(this.employees.map(e => [CloudStore.normalizeName(e.name), e.id]));
      const employees = [...this.local.data.employees];
      for (const emp of employees) {
        const hit = existing.get(CloudStore.normalizeName(emp.name));
        if (hit) {
          idMap[emp.id] = hit;
          this.local.removeEmployeeJournal(emp.id);
          continue;
        }
        const ref = await this.FS.addDoc(this.employeesRef, {
          name: emp.name,
          createdAt: this.FS.serverTimestamp()
        });
        idMap[emp.id] = ref.id;
        existing.set(CloudStore.normalizeName(emp.name), ref.id);
        this.local.removeEmployeeJournal(emp.id);
      }
      const transactions = [...this.local.data.transactions].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      for (const tx of transactions) {
        const employeeId = idMap[tx.employeeId];
        if (!employeeId) {
          this.local.removeTransactionJournal(tx.id);
          continue;
        }
        const payload = { employeeId, type: tx.type, amount: tx.amount, date: tx.date };
        if (tx.note) payload.note = String(tx.note).slice(0, 240);
        await this.FS.addDoc(this.transactionsRef, { ...payload, createdAt: this.FS.serverTimestamp() });
        this.local.removeTransactionJournal(tx.id);
      }
    } catch {
      this.migrating = false;
      return;
    }
    this.migrating = false;
  }

  async addEmployee(name) {
    if (this.journalOn || !this.initOk) {
      await this.local.addEmployee(name);
      return;
    }
    this.FS.addDoc(this.employeesRef, { name, createdAt: this.FS.serverTimestamp() })
      .catch(() => {
        this.handlers.onNotice?.("تعذر تأكيد الحفظ في السحابة — سيُعاد المحاولة تلقائياً");
      });
  }

  async addTransaction(transaction) {
    if (this.journalOn || !this.initOk) {
      await this.local.addTransaction(transaction);
      return;
    }
    const payload = {
      employeeId: transaction.employeeId,
      type: transaction.type,
      amount: transaction.amount,
      date: transaction.date
    };
    if (transaction.note) payload.note = String(transaction.note).slice(0, 240);
    this.FS.addDoc(this.transactionsRef, { ...payload, createdAt: this.FS.serverTimestamp() })
      .catch(() => {
        this.handlers.onNotice?.("تعذر تأكيد الحفظ في السحابة — سيُعاد المحاولة تلقائياً");
      });
  }

  dispose() {
    clearTimeout(this.retryTimer);
    this.unsubscribers?.forEach(fn => fn());
    this.unsubscribers = null;
  }
}

export function createStore() {
  const forcedLocal = /[?&]demo=local(&|$)/.test(globalThis.location?.search || "");
  if (!isFirebaseConfigured() || forcedLocal) return new LocalStore();
  return new CloudStore();
}
