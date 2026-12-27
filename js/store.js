import { firebaseConfig, isFirebaseConfigured } from "./firebase-config.js";

const LOCAL_STORAGE_KEY = "um-pharmacy-employee-debts-v1";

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

class LocalStore {
  constructor() {
    this.mode = "local";
    this.data = readLocalData();
  }

  async start(handlers) {
    this.handlers = handlers;
    handlers.onEmployees(this.data.employees);
    handlers.onTransactions(this.data.transactions);
    return () => {};
  }

  persist() {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(this.data));
  }

  async addEmployee(name) {
    this.data.employees.push({ id: makeId(), name, createdAt: Date.now() });
    this.persist();
    this.handlers.onEmployees(this.data.employees);
  }

  async addTransaction(transaction) {
    this.data.transactions.push({ ...transaction, id: makeId(), createdAt: Date.now() });
    this.persist();
    this.handlers.onTransactions(this.data.transactions);
  }
}

class FirebaseStore {
  constructor() {
    this.mode = "cloud";
  }

  async start(handlers) {
    const [appModule, firestore, authModule] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js"),
      import("https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js")
    ]);

    const app = appModule.initializeApp(firebaseConfig);
    const auth = authModule.getAuth(app);
    await authModule.signInAnonymously(auth);

    try {
      this.db = firestore.initializeFirestore(app, {
        localCache: firestore.persistentLocalCache({ tabManager: firestore.persistentMultipleTabManager() })
      });
    } catch {
      this.db = firestore.getFirestore(app);
    }

    this.firestore = firestore;
    this.employeesRef = firestore.collection(this.db, "employees");
    this.transactionsRef = firestore.collection(this.db, "transactions");

    await new Promise((resolve, reject) => {
      let employeesReady = false;
      let transactionsReady = false;
      const ready = () => {
        if (employeesReady && transactionsReady) resolve();
      };
      const fail = error => {
        handlers.onError(error);
        reject(error);
      };

      const normalize = snapshot => snapshot.docs.map(document => {
        const data = document.data();
        return {
          ...data,
          id: document.id,
          createdAt: data.createdAt?.toMillis?.() ?? Date.now()
        };
      });

      this.unsubscribeEmployees = firestore.onSnapshot(this.employeesRef, snapshot => {
        handlers.onEmployees(normalize(snapshot));
        employeesReady = true;
        ready();
      }, fail);

      this.unsubscribeTransactions = firestore.onSnapshot(this.transactionsRef, snapshot => {
        handlers.onTransactions(normalize(snapshot));
        transactionsReady = true;
        ready();
      }, fail);
    });

    return () => {
      this.unsubscribeEmployees?.();
      this.unsubscribeTransactions?.();
    };
  }

  async addEmployee(name) {
    await this.firestore.addDoc(this.employeesRef, {
      name,
      createdAt: this.firestore.serverTimestamp()
    });
  }

  async addTransaction(transaction) {
    await this.firestore.addDoc(this.transactionsRef, {
      ...transaction,
      createdAt: this.firestore.serverTimestamp()
    });
  }
}

export function createStore() {
  return isFirebaseConfigured() ? new FirebaseStore() : new LocalStore();
}
