import {
  compareTransactionsAscending,
  describeDate,
  formatAmount,
  initials,
  localDateString,
  parseAmount,
  shortDate,
  summarizeTransactions,
  transactionsForEmployee,
  weekday,
  withRunningBalances
} from "./accounting.js";
import { createStore } from "./store.js";

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const money = value => formatAmount(Math.abs(value));

const state = {
  employees: [],
  transactions: [],
  selectedEmployeeId: null,
  transactionType: "debt",
  activityFilter: "all",
  activityLimit: 50,
  statementLimit: 60,
  activeTab: 0
};

const store = createStore();
let toastTimer;
let scrollFrame;
let previousFocus;

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>'"]/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
  })[character]);
}

function pluralEmployees(count) {
  if (count === 1) return "موظف واحد";
  if (count === 2) return "موظفان";
  if (count >= 3 && count <= 10) return `${formatAmount(count)} موظفين`;
  return `${formatAmount(count)} موظف`;
}

function pluralTransactions(count) {
  if (count === 1) return "حركة واحدة";
  if (count === 2) return "حركتان";
  if (count >= 3 && count <= 10) return `${formatAmount(count)} حركات`;
  return `${formatAmount(count)} حركة`;
}

function employeeById(id) {
  return state.employees.find(employee => employee.id === id);
}

function showToast(message) {
  const toast = $("#toast");
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add("is-visible");
  toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 2800);
}

function renderSummary() {
  const summaries = state.employees.map(employee => ({
    employee,
    ...summarizeTransactions(transactionsForEmployee(state.transactions, employee.id))
  }));
  const outstanding = summaries.reduce((total, item) => total + Math.max(item.balance, 0), 0);
  const totals = summarizeTransactions(state.transactions);

  $("#total-balance").textContent = money(outstanding);
  $("#total-debts").textContent = money(totals.debts);
  $("#total-payments").textContent = money(totals.payments);
  $("#employee-count").textContent = pluralEmployees(state.employees.length);
}

function renderEmployees() {
  const query = $("#employee-search").value.trim().toLocaleLowerCase("ar");
  const employees = [...state.employees]
    .filter(employee => employee.name.toLocaleLowerCase("ar").includes(query))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));

  $("#visible-count").textContent = `${formatAmount(employees.length)} حساب`;
  $("#employees-empty").hidden = state.employees.length !== 0 || Boolean(query);

  if (query && employees.length === 0) {
    $("#employees-list").innerHTML = `<div class="empty-state empty-state--compact"><h2>لا يوجد اسم مطابق</h2><p>جرّب جزءاً آخر من اسم الموظف.</p></div>`;
    return;
  }

  $("#employees-list").innerHTML = employees.map(employee => {
    const transactions = transactionsForEmployee(state.transactions, employee.id);
    const summary = summarizeTransactions(transactions);
    const balanceClass = summary.balance > 0 ? "has-debt" : "is-clear";
    const balanceLabel = summary.balance > 0 ? "عليه" : summary.balance < 0 ? "له رصيد" : "مسدد";
    const detail = transactions.length ? pluralTransactions(transactions.length) : "لا توجد حركات";

    return `<button class="employee-row" type="button" data-employee-id="${escapeHTML(employee.id)}" aria-label="فتح حساب ${escapeHTML(employee.name)}">
      <span class="employee-avatar">${escapeHTML(initials(employee.name))}</span>
      <span class="employee-info"><strong>${escapeHTML(employee.name)}</strong><small>${detail}</small></span>
      <span class="employee-balance ${balanceClass}"><strong>${money(summary.balance)} <small>د.ع</small></strong><small>${balanceLabel}</small></span>
      <svg class="employee-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
    </button>`;
  }).join("");
}

function activityIcon(type) {
  return type === "debt"
    ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`
    : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>`;
}

function renderActivity() {
  const filtered = state.transactions
    .filter(transaction => state.activityFilter === "all" || transaction.type === state.activityFilter)
    .sort((a, b) => compareTransactionsAscending(b, a));
  const visible = filtered.slice(0, state.activityLimit);
  $("#activity-empty").hidden = filtered.length !== 0;

  $("#activity-list").innerHTML = visible.map(transaction => {
    const employee = employeeById(transaction.employeeId);
    const typeLabel = transaction.type === "debt" ? "دين" : "تسديد";
    return `<button class="activity-item" type="button" data-employee-id="${escapeHTML(transaction.employeeId)}" ${employee ? "" : "disabled"}>
      <span class="activity-item__icon activity-item__icon--${transaction.type}">${activityIcon(transaction.type)}</span>
      <span class="activity-item__info"><strong>${escapeHTML(employee?.name ?? "حساب غير موجود")}</strong><small>${escapeHTML(shortDate(transaction.date))} · ${escapeHTML(weekday(transaction.date))}</small></span>
      <span class="activity-item__amount activity-item__amount--${transaction.type}"><strong>${transaction.type === "debt" ? "+" : "−"} ${money(transaction.amount)}</strong><small>${typeLabel} · د.ع</small></span>
    </button>`;
  }).join("") + (filtered.length > visible.length ? `<button class="button button--full" type="button" data-more-activity>عرض حركات أقدم</button>` : "");
}

function renderStatement() {
  const employee = employeeById(state.selectedEmployeeId);
  if (!employee) return;
  const transactions = transactionsForEmployee(state.transactions, employee.id);
  const summary = summarizeTransactions(transactions);
  const balances = withRunningBalances(transactions);
  const sorted = [...transactions].sort((a, b) => compareTransactionsAscending(b, a));
  const visible = sorted.slice(0, state.statementLimit);

  $("#statement-name").textContent = employee.name;
  $("#statement-balance").textContent = money(summary.balance);
  $("#statement-debts").textContent = money(summary.debts);
  $("#statement-payments").textContent = money(summary.payments);
  $("#statement-balance-label").textContent = summary.balance > 0 ? "المبلغ المتبقي على الموظف" : summary.balance < 0 ? "رصيد زائد لصالح الموظف" : "الحساب مسدد بالكامل";
  $("#transaction-count").textContent = pluralTransactions(transactions.length);
  $("#statement-empty").hidden = transactions.length !== 0;
  $("#statement-table-wrap").hidden = transactions.length === 0;

  $("#statement-rows").innerHTML = visible.map(transaction => {
    const balance = balances.get(transaction.id) ?? 0;
    const row = `<tr>
      <td class="date-cell"><strong>${escapeHTML(shortDate(transaction.date))}</strong><small>${escapeHTML(weekday(transaction.date))}</small></td>
      <td>${transaction.type === "debt" ? money(transaction.amount) : "—"}</td>
      <td>${transaction.type === "payment" ? money(transaction.amount) : "—"}</td>
      <td>${money(balance)}</td>
    </tr>`;
    const note = transaction.note?.trim()
      ? `<tr class="note-row"><td colspan="4"><span>${escapeHTML(transaction.note)}</span></td></tr>`
      : "";
    return row + note;
  }).join("") + (sorted.length > visible.length
    ? `<tr><td colspan="4"><button class="button button--full" type="button" data-more-statement>عرض حركات أقدم</button></td></tr>`
    : "");
}

function renderAll() {
  renderSummary();
  renderEmployees();
  renderActivity();
  renderStatement();
}

function selectTab(index, smooth = true) {
  state.activeTab = index;
  const viewport = $("#tabs-viewport");
  viewport.scrollTo({ left: index * viewport.clientWidth, behavior: smooth ? "smooth" : "instant" });
  $$("[data-tab]").forEach(button => {
    const active = Number(button.dataset.tab) === index;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
}

function openStatement(employeeId) {
  if (!employeeById(employeeId)) return;
  closeSheets();
  state.selectedEmployeeId = employeeId;
  state.statementLimit = 60;
  renderStatement();
  $("#main-view").hidden = true;
  $("#statement-view").hidden = false;
  $("#statement-view .statement-scroll").scrollTop = 0;
  history.pushState({ statement: employeeId }, "", `#employee=${encodeURIComponent(employeeId)}`);
}

function closeStatement(fromHistory = false) {
  if ($("#statement-view").hidden) return;
  closeSheets();
  $("#statement-view").hidden = true;
  $("#main-view").hidden = false;
  state.selectedEmployeeId = null;
  if (!fromHistory && history.state?.statement) history.back();
  else history.replaceState(null, "", location.pathname + location.search);
}

function openSheet(sheet) {
  closeSheets();
  previousFocus = document.activeElement;
  $("#sheet-backdrop").hidden = false;
  sheet.hidden = false;
  setTimeout(() => sheet.querySelector("input")?.focus(), 120);
}

function closeSheets() {
  $("#sheet-backdrop").hidden = true;
  $("#employee-sheet").hidden = true;
  $("#transaction-sheet").hidden = true;
  $("#employee-error").textContent = "";
  $("#transaction-error").textContent = "";
  previousFocus?.focus?.({ preventScroll: true });
}

function openEmployeeSheet() {
  $("#employee-form").reset();
  openSheet($("#employee-sheet"));
}

function updateTransactionType(type) {
  state.transactionType = type;
  $$("[data-type]").forEach(button => button.classList.toggle("is-active", button.dataset.type === type));
  $("#transaction-sheet-title").textContent = type === "debt" ? "إضافة دين" : "إضافة تسديد";
  const saveButton = $("#save-transaction");
  saveButton.textContent = type === "debt" ? "حفظ الدين" : "حفظ التسديد";
  saveButton.className = `button button--full ${type === "debt" ? "button--debt" : "button--payment"}`;
}

function openTransactionSheet(type) {
  const employee = employeeById(state.selectedEmployeeId);
  if (!employee) return;
  $("#transaction-form").reset();
  $("#transaction-employee-name").textContent = employee.name;
  $("#transaction-date").value = localDateString();
  $("#date-description").textContent = describeDate(localDateString());
  $("#formatted-amount").textContent = "أدخل مبلغاً صحيحاً أكبر من صفر";
  updateTransactionType(type);
  openSheet($("#transaction-sheet"));
  setTimeout(() => $("#transaction-amount").focus(), 120);
}

async function saveEmployee(event) {
  event.preventDefault();
  const input = $("#employee-name");
  const name = input.value.trim().replace(/\s+/g, " ");
  if (name.length < 2) {
    $("#employee-error").textContent = "اكتب اسم الموظف بشكل صحيح.";
    return;
  }
  if (state.employees.some(employee => employee.name.trim().toLocaleLowerCase("ar") === name.toLocaleLowerCase("ar"))) {
    $("#employee-error").textContent = "هذا الموظف لديه حساب مسبقاً.";
    return;
  }

  const submit = event.submitter;
  submit.disabled = true;
  try {
    await store.addEmployee(name);
    closeSheets();
    selectTab(0);
    showToast(store.mode === "cloud" ? "تم حفظ حساب الموظف في السحابة" : "تم حفظ حساب الموظف على هذا الجهاز");
  } catch {
    $("#employee-error").textContent = "تعذر الحفظ. تحقق من الاتصال ثم حاول مجدداً.";
  } finally {
    submit.disabled = false;
  }
}

async function saveTransaction(event) {
  event.preventDefault();
  const amount = parseAmount($("#transaction-amount").value);
  const date = $("#transaction-date").value;
  if (!amount) {
    $("#transaction-error").textContent = "أدخل مبلغاً صحيحاً أكبر من صفر وبدون كسور.";
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    $("#transaction-error").textContent = "اختر تاريخ الحركة.";
    return;
  }

  const submit = event.submitter;
  submit.disabled = true;
  try {
    await store.addTransaction({
      employeeId: state.selectedEmployeeId,
      type: state.transactionType,
      amount,
      date,
      note: $("#transaction-note").value.trim()
    });
    closeSheets();
    showToast(store.mode === "cloud" ? "تم الحفظ ومزامنة الحساب" : "تم حفظ الحركة على هذا الجهاز");
  } catch {
    $("#transaction-error").textContent = "تعذر الحفظ. تحقق من الاتصال ثم حاول مجدداً.";
  } finally {
    submit.disabled = false;
  }
}

function exportStatement() {
  const employee = employeeById(state.selectedEmployeeId);
  if (!employee) return;
  const transactions = transactionsForEmployee(state.transactions, employee.id).sort(compareTransactionsAscending);
  if (!transactions.length) {
    showToast("أضف حركة واحدة على الأقل قبل تصدير كشف الحساب.");
    return;
  }
  const summary = summarizeTransactions(transactions);
  const balances = withRunningBalances(transactions);
  const rows = transactions.map(transaction => `<tr>
    <td>${escapeHTML(shortDate(transaction.date))}<br><small>${escapeHTML(weekday(transaction.date))}</small>${transaction.note ? `<span class="print-note">${escapeHTML(transaction.note)}</span>` : ""}</td>
    <td class="print-debt">${transaction.type === "debt" ? money(transaction.amount) : "—"}</td>
    <td class="print-payment">${transaction.type === "payment" ? money(transaction.amount) : "—"}</td>
    <td>${money(balances.get(transaction.id) ?? 0)}</td>
  </tr>`).join("");

  $("#print-report").innerHTML = `<header class="print-header">
    <div><h1>صيدلية الأم</h1><p>كشف حساب ديون الموظفين</p></div><span class="print-logo">+</span>
  </header>
  <section class="print-employee"><div><h2>${escapeHTML(employee.name)}</h2><p>تاريخ إصدار الكشف: ${escapeHTML(describeDate(localDateString()))}</p></div><div class="print-balance">الرصيد المتبقي <strong>${money(summary.balance)} د.ع</strong></div></section>
  <table><thead><tr><th>التاريخ والملاحظة</th><th>دين (د.ع)</th><th>تسديد (د.ع)</th><th>الرصيد (د.ع)</th></tr></thead><tbody>${rows}</tbody></table>
  <footer class="print-footer"><span>مجموع الدين: ${money(summary.debts)} د.ع</span><span>مجموع التسديد: ${money(summary.payments)} د.ع</span></footer>`;
  document.title = `كشف حساب ${employee.name} - صيدلية الأم`;
  requestAnimationFrame(() => window.print());
}

function bindEvents() {
  $("#add-employee-button").addEventListener("click", openEmployeeSheet);
  $("[data-action='add-employee']").addEventListener("click", openEmployeeSheet);
  $("#employee-form").addEventListener("submit", saveEmployee);
  $("#transaction-form").addEventListener("submit", saveTransaction);
  $("#employee-search").addEventListener("input", renderEmployees);
  $("#statement-back").addEventListener("click", () => closeStatement());
  $("#export-pdf").addEventListener("click", exportStatement);
  $("#sheet-backdrop").addEventListener("click", closeSheets);
  $$("[data-close-sheet]").forEach(button => button.addEventListener("click", closeSheets));
  $$("[data-transaction]").forEach(button => button.addEventListener("click", () => openTransactionSheet(button.dataset.transaction)));
  $$("[data-type]").forEach(button => button.addEventListener("click", () => updateTransactionType(button.dataset.type)));
  $$("[data-tab]").forEach(button => button.addEventListener("click", () => selectTab(Number(button.dataset.tab))));

  $$("[data-filter]").forEach(button => button.addEventListener("click", () => {
    state.activityFilter = button.dataset.filter;
    state.activityLimit = 50;
    $$("[data-filter]").forEach(item => item.classList.toggle("is-active", item === button));
    renderActivity();
  }));

  $("#employees-list").addEventListener("click", event => {
    const row = event.target.closest("[data-employee-id]");
    if (row) openStatement(row.dataset.employeeId);
  });
  $("#activity-list").addEventListener("click", event => {
    if (event.target.closest("[data-more-activity]")) {
      state.activityLimit += 50;
      renderActivity();
      return;
    }
    const row = event.target.closest("[data-employee-id]");
    if (row) openStatement(row.dataset.employeeId);
  });
  $("#statement-rows").addEventListener("click", event => {
    if (event.target.closest("[data-more-statement]")) {
      state.statementLimit += 60;
      renderStatement();
    }
  });

  $("#transaction-amount").addEventListener("input", event => {
    const amount = parseAmount(event.target.value);
    $("#formatted-amount").textContent = amount ? `${formatAmount(amount)} دينار عراقي` : "أدخل مبلغاً صحيحاً أكبر من صفر";
    $("#transaction-error").textContent = "";
  });
  $("#transaction-date").addEventListener("change", event => {
    $("#date-description").textContent = describeDate(event.target.value);
  });

  $("#tabs-viewport").addEventListener("scroll", event => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      const viewport = event.target;
      const index = Math.round(viewport.scrollLeft / viewport.clientWidth);
      if (index !== state.activeTab) selectTab(index, false);
      scrollFrame = null;
    });
  }, { passive: true });

  window.addEventListener("popstate", () => closeStatement(true));
  window.addEventListener("afterprint", () => { document.title = "ديون موظفين صيدلية الأم"; });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeSheets();
  });
  const updateNetworkStatus = () => {
    const status = $("#sync-status");
    status.classList.toggle("is-offline", !navigator.onLine);
    status.title = navigator.onLine ? (store.mode === "cloud" ? "الحفظ السحابي مفعّل" : "وضع المعاينة على هذا الجهاز") : "لا يوجد اتصال حالياً";
  };
  window.addEventListener("online", updateNetworkStatus);
  window.addEventListener("offline", updateNetworkStatus);
}

async function start() {
  bindEvents();
  const status = $("#sync-status");
  status.classList.toggle("is-cloud", store.mode === "cloud");
  status.title = store.mode === "cloud" ? "الحفظ السحابي مفعّل" : "وضع المعاينة على هذا الجهاز";
  $("#loader-status").textContent = store.mode === "cloud" ? "جاري تحميل الحسابات من السحابة…" : "جاري تجهيز دفتر الحسابات…";

  try {
    await store.start({
      onEmployees(employees) {
        state.employees = employees;
        renderAll();
      },
      onTransactions(transactions) {
        state.transactions = transactions;
        renderAll();
      },
      onError() {
        showToast("تعذر الاتصال بقاعدة البيانات.");
      }
    });
    $("#app").hidden = false;
    selectTab(0, false);
    $("#loader").classList.add("is-leaving");
    setTimeout(() => { $("#loader").hidden = true; }, 300);
    if (store.mode === "local") {
      setTimeout(() => showToast("وضع المعاينة: تُحفظ البيانات على هذا الجهاز حتى ربط فايربيس."), 500);
    }
    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  } catch {
    $("#loader-status").textContent = "تعذر فتح قاعدة البيانات. راجع إعدادات فايربيس والاتصال ثم أعد فتح التطبيق.";
  }
}

start();
