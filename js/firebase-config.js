export const firebaseConfig = {
  apiKey: "AIzaSyCRn2d2-KyXTyAFvau8IbJDSJZZHsAvTrI",
  authDomain: "um-pharmacy-employee-debts.firebaseapp.com",
  projectId: "um-pharmacy-employee-debts",
  storageBucket: "um-pharmacy-employee-debts.firebasestorage.app",
  messagingSenderId: "479242874881",
  appId: "1:479242874881:web:ccaa01ddc7d8bc9e4c5000"
};

export function isFirebaseConfigured() {
  return Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId);
}
