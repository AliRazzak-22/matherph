export function parseAmount(value) {
  const normalized = String(value ?? "")
    .replace(/[٠-٩]/g, digit => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[,\s]/g, "");

  if (!/^\d+$/.test(normalized)) return null;
  const amount = Number(normalized);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function formatAmount(value) {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
}

export function summarizeTransactions(transactions) {
  return transactions.reduce((summary, transaction) => {
    if (transaction.type === "debt") summary.debts += transaction.amount;
    if (transaction.type === "payment") summary.payments += transaction.amount;
    summary.balance = summary.debts - summary.payments;
    return summary;
  }, { debts: 0, payments: 0, balance: 0 });
}

export function transactionsForEmployee(transactions, employeeId) {
  return transactions.filter(transaction => transaction.employeeId === employeeId);
}

export function withRunningBalances(transactions) {
  let balance = 0;
  const chronological = [...transactions].sort(compareTransactionsAscending);
  const balances = new Map();

  for (const transaction of chronological) {
    balance += transaction.type === "debt" ? transaction.amount : -transaction.amount;
    balances.set(transaction.id, balance);
  }

  return balances;
}

export function compareTransactionsAscending(a, b) {
  return a.date.localeCompare(b.date) || String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) || a.id.localeCompare(b.id);
}

export function localDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function describeDate(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ar-u-nu-latn", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  }).format(date);
}

export function shortDate(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  const pad = n => String(n).padStart(2, "0");
  return `${pad(day)}/${pad(month)}/${year}`;
}

export function weekday(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  return new Intl.DateTimeFormat("ar-u-nu-latn", { weekday: "long" }).format(new Date(year, month - 1, day));
}
