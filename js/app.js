import { createStore } from "./store.js";
import {
  parseAmount, formatAmount, summarizeTransactions, transactionsForEmployee,
  withRunningBalances, compareTransactionsAscending, localDateString, describeDate,
  shortDate, weekday
} from "./accounting.js";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[ch]));

function plural(n, one, two, few, many) {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n % 100 >= 3 && n % 100 <= 10) return `${fmt(n)} ${few}`;
  return `${fmt(n)} ${many}`;
}
const fmt = n => formatAmount(n);
const normalizeName = v => String(v || "").trim().replace(/\s+/g, " ").toLowerCase();

const state = {
  employees: [],
  transactions: [],
  filter: "all",
  search: "",
  employeeId: null,
  txType: "debt"
};

/* ---------------- swipe engine (reference physics) ---------------- */
const VP = $("tabs-viewport");
const TK = $("tabs-track");
const IND = document.querySelector(".tb .ind");
const BT = [...document.querySelectorAll(".tb button")];
const PGS = [...document.querySelectorAll(".tab")];
const N = PGS.length;
const SLOT = 100; // track is one viewport wide; tabs overflow to the left in RTL, so one tab = 100% of track
let cur = 0;
let pos = 0;
let drag = null;
let suppressUntil = 0;

const clamp = x => Math.max(0, Math.min(N - 1, x));

function paint(x) {
  pos = x;
  TK.style.transform = `translate3d(${clamp(x) * SLOT}%,0,0)`;
  IND.style.transform = `translate3d(${-clamp(x) * 100}%,0,0)`;
}

let springRaf = 0;
function go(target) {
  target = Math.max(0, Math.min(N - 1, target));
  cur = target;
  BT.forEach((b, i) => b.classList.toggle("on", i === target));
  PGS.forEach((p, i) => { p.classList.toggle("on", i === target); p.toggleAttribute("inert", i !== target); });
  cancelAnimationFrame(springRaf);
  const w = 15, damp = 0.82;
  let d = pos - target, v = 0, last = performance.now();
  if (Math.abs(d) < 0.001) { paint(target); return; }
  (function step() {
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.034);
    last = now;
    const a = -(w * w) * d - 2 * w * damp * v;
    v += a * dt;
    d += v * dt;
    if (Math.abs(d) < 0.0006 && Math.abs(v) < 0.012) { paint(target); return; }
    paint(target + d);
    springRaf = requestAnimationFrame(step);
  })();
}

VP.addEventListener("touchstart", e => {
  if (topSheet() || e.touches.length > 1) return;
  const t = e.touches[0];
  drag = { x: t.clientX, y: t.clientY, lk: 0, hs: [{ x: t.clientX, t: performance.now() }] };
}, { passive: true });

VP.addEventListener("touchmove", e => {
  if (!drag) return;
  const t = e.touches[0];
  const dx = t.clientX - drag.x;
  const dy = t.clientY - drag.y;
  if (!drag.lk) {
    if (Math.abs(dx) > 9 || Math.abs(dy) > 9) drag.lk = Math.abs(dx) > Math.abs(dy) ? 1 : 2;
    if (drag.lk === 1) cancelAnimationFrame(springRaf);
  }
  if (drag.lk !== 1) return;
  e.preventDefault();
  drag.hs.push({ x: t.clientX, t: performance.now() });
  if (drag.hs.length > 6) drag.hs.shift();
  paint(cur + dx / VP.clientWidth);
}, { passive: false });

function endDrag() {
  if (!drag) return;
  const wasLock = drag.lk;
  const hs = drag.hs;
  drag = null;
  if (wasLock !== 1) return;
  const last = hs[hs.length - 1];
  const first = hs.find(h => last.t - h.t <= 110) || hs[0];
  const dt = last.t - first.t;
  const v = dt > 0 ? (last.x - first.x) / dt : 0;
  let target = Math.round(pos + v * 0.55);
  target = Math.max(0, Math.min(N - 1, target));
  suppressUntil = performance.now() + 350;
  go(target);
}
VP.addEventListener("touchend", endDrag);
VP.addEventListener("touchcancel", () => { drag = null; if (!topSheet()) go(cur); });

BT.forEach((b, i) => b.addEventListener("click", () => {
  if (performance.now() < suppressUntil) return;
  go(i);
}));

/* zoom kill — iOS Safari gestures + Android pinch */
document.addEventListener("gesturestart", e => e.preventDefault());
document.addEventListener("gesturechange", e => e.preventDefault());
document.addEventListener("gestureend", e => e.preventDefault());
document.addEventListener("touchmove", e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

/* installed-app mode: bottom bar hugs the screen edge; browser mode stays above the toolbar */
if (window.matchMedia("(display-mode: standalone)").matches || navigator.standalone) {
  document.documentElement.classList.add("standalone");
}

/* lock displayed text against selection/copy (inputs stay editable) */
const editable = el => el && el.closest && el.closest("input,textarea");
document.addEventListener("contextmenu", e => { if (!editable(e.target)) e.preventDefault(); });
document.addEventListener("selectstart", e => { if (!editable(e.target)) e.preventDefault(); });

/* ---------------- connection UI ---------------- */
const connDot = $("conn-dot");
const connText = $("conn-text");
const banner = $("cloud-banner");
const loaderStatus = $("loader-status");
let storeMode = "cloud";

function setConn(s) {
  connDot.className = "dot" + (s === "online" ? " on" : s === "local" ? " off" : " sync");
  const labels = { connecting: "جارٍ الربط…", online: "متصل", syncing: "مزامنة…", local: storeMode === "cloud" ? "دون اتصال" : "تجريبي" };
  connText.textContent = labels[s] || labels.connecting;
  const loader = $("loader");
  if (loader && !loader.classList.contains("fd")) loaderStatus.textContent = labels[s] || labels.connecting;
  if (!banner) return;
  banner.hidden = !(storeMode === "cloud" && s === "local");
}

$("cloud-retry").addEventListener("click", () => {
  $("cloud-retry").disabled = true;
  $("cloud-retry").textContent = "جارٍ…";
  const done = () => {
    $("cloud-retry").disabled = false;
    $("cloud-retry").textContent = "إعادة المحاولة";
  };
  Promise.resolve(store.retryNow?.()).then(done, done);
});

/* ---------------- toast ---------------- */
const toastEl = $("toast");
let toastTimer = 0;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2600);
}

/* ---------------- sheets ---------------- */
const backdrop = $("sheet-backdrop");
const sheetStack = [];
let closingViaHistory = false;
const topSheet = () => sheetStack[sheetStack.length - 1] || null;

function showSheet(el) {
  if (topSheet() === el) return;
  sheetStack.push(el);
  el.hidden = false;
  el.style.transition = "";
  el.style.transform = "";
  requestAnimationFrame(() => {
    el.classList.add("is-open");
    backdrop.classList.add("show");
  });
}

function closeSheetVisual(el) {
  el.classList.remove("is-open");
  el.style.transform = "";
  el.style.transition = "";
  setTimeout(() => { if (!el.classList.contains("is-open")) el.hidden = true; }, 420);
}

function hideSheet() {
  const el = sheetStack.pop();
  if (el) closeSheetVisual(el);
  if (!sheetStack.length) backdrop.classList.remove("show");
}

function closeStatement() {
  if (closingViaHistory) return;
  if (history.state && history.state.sheet === "statement") {
    closingViaHistory = true;
    while (topSheet() && topSheet().id === "statement-sheet") hideSheet();
    history.back();
  } else {
    while (topSheet() && topSheet().id === "statement-sheet") hideSheet();
  }
}

window.addEventListener("popstate", () => {
  closingViaHistory = false;
  if (topSheet()?.id === "statement-sheet") hideSheet();
});

backdrop.addEventListener("click", () => {
  if (topSheet()?.id === "statement-sheet") closeStatement();
  else hideSheet();
});

document.querySelectorAll("[data-close-sheet]").forEach(b => b.addEventListener("click", hideSheet));
document.addEventListener("keydown", e => { if (e.key === "Escape") { if (topSheet()?.id === "statement-sheet") closeStatement(); else hideSheet(); } });

document.querySelectorAll(".sheet-hd").forEach(hd => {
  const sh = hd.closest(".sheet");
  let st = null;
  hd.addEventListener("touchstart", e => {
    if (e.touches.length > 1 || topSheet() !== sh) return;
    st = { y: e.touches[0].clientY, dy: 0, hs: [{ y: e.touches[0].clientY, t: performance.now() }] };
    sh.style.transition = "none";
  }, { passive: true });
  hd.addEventListener("touchmove", e => {
    if (!st) return;
    const y = e.touches[0].clientY;
    st.dy = Math.max(0, y - st.y);
    st.hs.push({ y, t: performance.now() });
    if (st.hs.length > 6) st.hs.shift();
    sh.style.transform = `translate(-50%,${st.dy}px)`;
    if (st.dy > 4) e.preventDefault();
  }, { passive: false });
  const finish = () => {
    if (!st) return;
    sh.style.transition = "";
    sh.style.transform = "";
    const hs = st.hs;
    const last = hs[hs.length - 1], first = hs.find(h => last.t - h.t <= 110) || hs[0];
    const v = last.t > first.t ? (last.y - first.y) / (last.t - first.t) : 0;
    const shouldClose = st.dy > 90 || v > 0.6;
    const wasStatement = sh.id === "statement-sheet";
    st = null;
    if (shouldClose) { wasStatement ? closeStatement() : hideSheet(); }
  };
  hd.addEventListener("touchend", finish);
  hd.addEventListener("touchcancel", finish);
});

/* ---------------- rendering ---------------- */
const employeesList = $("employees-list");
const activityList = $("activity-list");

function balanceOf(id) {
  return summarizeTransactions(transactionsForEmployee(state.transactions, id)).balance;
}

function employeeRow(emp) {
  const bal = summarizeTransactions(transactionsForEmployee(state.transactions, emp.id)).balance;
  const cls = bal > 0 ? "cr" : bal < 0 ? "cg" : "mu";
  const amt = bal < 0 ? `له ${fmt(Math.abs(bal))}` : fmt(bal);
  return `<button class="r emp-row" type="button" data-employee-id="${esc(emp.id)}">
    <span class="emp-name">${esc(emp.name)}</span>
    <span class="emp-amt ${cls}">${amt} <i>د.ع</i></span>
  </button>`;
}

function renderEmployees() {
  const q = normalizeName(state.search);
  const all = [...state.employees].sort((a, b) => a.name.localeCompare(b.name, "ar"));
  const list = q ? all.filter(e => normalizeName(e.name).includes(q)) : all;
  employeesList.innerHTML = list.map(employeeRow).join("");
  $("employees-empty").hidden = state.employees.length > 0;
  if (state.employees.length && !list.length) {
    employeesList.innerHTML = `<div class="r"><span class="b"><span class="mu">لا نتائج مطابقة لـ «${esc(state.search)}»</span></span></div>`;
  }
  $("visible-count").textContent = q ? `${fmt(list.length)} من ${fmt(all.length)}` : "";
  employeesList.querySelectorAll(".emp-row").forEach(row => row.addEventListener("click", () => {
    if (performance.now() < suppressUntil) return;
    openStatement(row.dataset.employeeId);
  }));
}

function renderActivity() {
  const map = new Map(state.employees.map(e => [e.id, e.name]));
  let txs = [...state.transactions].filter(t => map.has(t.employeeId));
  if (state.filter !== "all") txs = txs.filter(t => t.type === state.filter);
  txs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || b.date.localeCompare(a.date));
  txs = txs.slice(0, 40);
  activityList.innerHTML = txs.map(t => {
    const name = map.get(t.employeeId) || "موظف محذوف";
    const isDebt = t.type === "debt";
    return `<div class="r activity-item" data-tx="${esc(t.id)}">
      <span class="act-date"><b>${shortDate(t.date)}</b><small>${weekday(t.date)}</small></span>
      <span class="b"><span class="n">${esc(name)}</span>${t.note ? `<span class="act-note">${esc(t.note)}</span>` : ""}</span>
      <span class="tp ${isDebt ? "debt" : "pay"}">${isDebt ? "دين" : "تسديد"}</span>
      <span class="v ${isDebt ? "cr" : "cg"}">${isDebt ? "+" : "−"}${fmt(t.amount)} <i class="unit">د.ع</i></span>
    </div>`;
  }).join("");
  activityList.querySelectorAll(".activity-item[data-tx]").forEach(el => {
    el.addEventListener("click", () => {
      if (longPressSuppressed()) return;
      const tx = state.transactions.find(t => t.id === el.dataset.tx);
      if (tx) openNote(tx);
    });
    attachLongPress(el, () => openTxMenu(el.dataset.tx));
  });
  $("activity-empty").hidden = txs.length > 0;
}

function renderStatement() {
  if (state.employeeId === null) return;
  const emp = state.employees.find(e => e.id === state.employeeId);
  if (!emp) { closeStatement(); return; }
  const txs = transactionsForEmployee(state.transactions, emp.id)
    .sort(compareTransactionsAscending);
  const sum = summarizeTransactions(txs);
  const balances = withRunningBalances(txs);
  $("statement-name").textContent = emp.name;
  $("transaction-count").textContent = plural(txs.length, "حركة واحدة", "حركتان", "حركات", "حركة");
  const balWrap = $("statement-balance-wrap");
  balWrap.classList.toggle("cr", sum.balance > 0);
  balWrap.classList.toggle("cg", sum.balance < 0);
  $("statement-balance").textContent = fmt(Math.abs(sum.balance));
  $("statement-balance-label").textContent = sum.balance > 0 ? "المبلغ المتبقي عليه" : sum.balance < 0 ? "رصيد له (تسديد زائد)" : "الحساب مسدد بالكامل";
  $("statement-table-wrap").hidden = txs.length === 0;
  $("statement-empty").hidden = txs.length > 0;
  $("statement-rows").innerHTML = txs.map(t => {
    const isDebt = t.type === "debt";
    const rb = balances.get(t.id);
    return `<tr data-tx="${esc(t.id)}">
      <td class="dt"><b>${shortDate(t.date)}</b><small>${weekday(t.date)}</small></td>
      <td><span class="tp ${isDebt ? "debt" : "pay"}">${isDebt ? "دين" : "تسديد"}</span></td>
      <td class="mt ${isDebt ? "cr" : "cg"}">${isDebt ? "+" : "−"}${fmt(t.amount)}</td>
      <td class="mt ${rb > 0 ? "cr" : rb < 0 ? "cg" : ""}">${fmt(rb)}</td>
    </tr>`;
  }).join("");
  $("statement-rows").querySelectorAll("tr[data-tx]").forEach(tr => {
    tr.addEventListener("click", () => {
      if (longPressSuppressed()) return;
      const tx = state.transactions.find(t => t.id === tr.dataset.tx);
      if (tx) openNote(tx);
    });
    attachLongPress(tr, () => openTxMenu(tr.dataset.tx));
  });
}

function renderAll() {
  renderEmployees();
  renderActivity();
  renderStatement();
}

/* ---------------- statement open ---------------- */
function openStatement(id) {
  const alreadyOpen = $("statement-sheet").classList.contains("is-open");
  state.employeeId = id;
  showSheet($("statement-sheet"));
  renderStatement();
  if (!alreadyOpen) {
    try { history.pushState({ sheet: "statement" }, ""); } catch { /* file:// */ }
  }
}
$("statement-back").addEventListener("click", closeStatement);

/* ---------------- note viewer ---------------- */
const noteSheet = $("note-sheet");
const noteView = $("note-view");
const noteMeta = $("note-meta");
const noteEmpty = $("note-empty");

function openNote(tx) {
  const isDebt = tx.type === "debt";
  noteMeta.innerHTML = `<span class="tp ${isDebt ? "debt" : "pay"}">${isDebt ? "دين" : "تسديد"}</span>
    <b>${shortDate(tx.date)} · ${weekday(tx.date)}</b>
    <b class="amt ${isDebt ? "cr" : "cg"}">${isDebt ? "+" : "−"}${fmt(tx.amount)} د.ع</b>`;
  if (tx.note) {
    noteView.hidden = false;
    noteEmpty.hidden = true;
    noteView.value = tx.note;
    noteView.style.height = "auto";
    noteView.style.height = Math.min(320, Math.max(130, noteView.scrollHeight)) + "px";
  } else {
    noteView.hidden = true;
    noteEmpty.hidden = false;
    noteEmpty.textContent = "لا توجد ملاحظة لهذه الحركة";
  }
  showSheet(noteSheet);
  if (tx.note) setTimeout(() => noteView.focus(), 380);
}

/* ---------------- long-press transaction menu ---------------- */
let lpSuppressUntil = 0;
const longPressSuppressed = () => performance.now() < lpSuppressUntil;

function attachLongPress(el, onLongPress) {
  let timer = 0, sx = 0, sy = 0;
  const clear = () => { clearTimeout(timer); timer = 0; el.classList.remove("lp-hold"); };
  el.addEventListener("pointerdown", e => {
    if (e.button) return;
    sx = e.clientX; sy = e.clientY;
    el.classList.add("lp-hold");
    timer = setTimeout(() => {
      clear();
      lpSuppressUntil = performance.now() + 700;
      navigator.vibrate?.(28);
      onLongPress();
    }, 460);
  });
  el.addEventListener("pointermove", e => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 12) clear(); });
  el.addEventListener("pointerup", clear);
  el.addEventListener("pointercancel", clear);
  el.addEventListener("pointerleave", clear);
}

const txMenuSheet = $("tx-menu-sheet");

function openTxMenu(id) {
  const tx = state.transactions.find(t => t.id === id);
  if (!tx) return;
  txMenuSheet.dataset.tx = id;
  const isDebt = tx.type === "debt";
  $("tx-menu-meta").innerHTML = `<span class="tp ${isDebt ? "debt" : "pay"}">${isDebt ? "دين" : "تسديد"}</span>
    <b>${shortDate(tx.date)} · ${weekday(tx.date)}</b>
    <b class="amt ${isDebt ? "cr" : "cg"}">${isDebt ? "+" : "−"}${fmt(tx.amount)} د.ع</b>`;
  $("tx-menu-confirm").hidden = true;
  $("tx-menu-main").hidden = false;
  showSheet(txMenuSheet);
}

$("tx-menu-edit").addEventListener("click", () => {
  const tx = state.transactions.find(t => t.id === txMenuSheet.dataset.tx);
  hideSheet();
  if (tx) openTransactionEdit(tx);
});

$("tx-menu-delete").addEventListener("click", () => {
  $("tx-menu-main").hidden = true;
  $("tx-menu-confirm").hidden = false;
});

$("tx-menu-confirm-no").addEventListener("click", () => {
  $("tx-menu-confirm").hidden = true;
  $("tx-menu-main").hidden = false;
});

$("tx-menu-confirm-yes").addEventListener("click", async e => {
  e.currentTarget.disabled = true;
  try {
    await store.deleteTransaction(txMenuSheet.dataset.tx);
    hideSheet();
    toast("تم حذف الحركة");
  } finally {
    e.currentTarget.disabled = false;
  }
});

function openTransactionEdit(tx) {
  editingTxId = tx.id;
  setType(tx.type);
  amountInput.value = String(tx.amount);
  noteInput.value = tx.note || "";
  txError.textContent = "";
  dateInput.value = tx.date;
  refreshDate();
  refreshAmount();
  const emp = state.employees.find(e => e.id === tx.employeeId);
  $("transaction-employee-name").textContent = emp ? `الحساب: ${emp.name}` : "";
  showSheet(txSheet);
  setTimeout(() => amountInput.focus(), 380);
}

/* ---------------- employee form ---------------- */
const employeeSheet = $("employee-sheet");
const employeeName = $("employee-name");
const employeeError = $("employee-error");

function openEmployeeForm() {
  employeeName.value = "";
  employeeError.textContent = "";
  showSheet(employeeSheet);
  setTimeout(() => employeeName.focus(), 380);
}
$("add-employee-button").addEventListener("click", openEmployeeForm);
document.querySelectorAll('[data-action="add-employee"]').forEach(b => b.addEventListener("click", openEmployeeForm));

$("employee-form").addEventListener("submit", async e => {
  e.preventDefault();
  const name = employeeName.value.trim().replace(/\s+/g, " ");
  if (name.length < 2) { employeeError.textContent = "اكتب اسماً واضحاً (حرفان على الأقل)"; return; }
  if (state.employees.some(emp => normalizeName(emp.name) === normalizeName(name))) {
    employeeError.textContent = "يوجد موظف بنفس الاسم — اختر اسماً مختلفاً";
    return;
  }
  employeeError.textContent = "";
  await store.addEmployee(name);
  hideSheet();
  toast("تمت إضافة الموظف");
});

/* ---------------- transaction form ---------------- */
const txSheet = $("transaction-sheet");
const amountInput = $("transaction-amount");
const formattedAmount = $("formatted-amount");
const dateInput = $("transaction-date");
const dateDescription = $("date-description");
const noteInput = $("transaction-note");
const txError = $("transaction-error");
const saveBtn = $("save-transaction");
const txTitle = $("transaction-sheet-title");

let editingTxId = null;

function applyTxLabels() {
  const isDebt = state.txType === "debt";
  if (editingTxId) {
    txTitle.textContent = isDebt ? "تعديل الدين" : "تعديل التسديد";
    saveBtn.textContent = "حفظ التعديل";
  } else {
    txTitle.textContent = isDebt ? "إضافة دين" : "تسجيل تسديد";
    saveBtn.textContent = isDebt ? "حفظ الدين" : "حفظ التسديد";
  }
}

function setType(type) {
  state.txType = type;
  txSheet.querySelectorAll("[data-type]").forEach(b => b.classList.toggle("on", b.dataset.type === type));
  applyTxLabels();
}

document.querySelectorAll("[data-type]").forEach(b => b.addEventListener("click", () => setType(b.dataset.type)));

function refreshAmount() {
  const n = parseAmount(amountInput.value);
  formattedAmount.textContent = n ? `${fmt(n)} دينار` : "أدخل مبلغاً صحيحاً أكبر من صفر";
}
amountInput.addEventListener("input", refreshAmount);

function refreshDate() {
  dateDescription.textContent = dateInput.value ? describeDate(dateInput.value) : "";
}
dateInput.addEventListener("change", refreshDate);
dateInput.addEventListener("input", refreshDate);

document.querySelectorAll("[data-transaction]").forEach(b => b.addEventListener("click", () => {
  if (state.employeeId === null) return;
  editingTxId = null;
  setType(b.dataset.transaction);
  amountInput.value = "";
  noteInput.value = "";
  txError.textContent = "";
  dateInput.value = localDateString();
  refreshDate();
  refreshAmount();
  const emp = state.employees.find(e => e.id === state.employeeId);
  $("transaction-employee-name").textContent = emp ? `الحساب: ${emp.name}` : "";
  showSheet(txSheet);
  setTimeout(() => amountInput.focus(), 380);
}));

$("transaction-form").addEventListener("submit", async e => {
  e.preventDefault();
  const amount = parseAmount(amountInput.value);
  if (!amount) { txError.textContent = "أدخل مبلغاً صحيحاً أكبر من صفر"; return; }
  if (!dateInput.value) { txError.textContent = "اختر التاريخ"; return; }
  const employeeId = editingTxId
    ? (state.transactions.find(t => t.id === editingTxId)?.employeeId ?? state.employeeId)
    : state.employeeId;
  if (employeeId === null) { txError.textContent = "لم يتم تحديد الموظف"; return; }
  txError.textContent = "";
  saveBtn.disabled = true;
  const note = noteInput.value.trim();
  try {
    if (editingTxId) {
      await store.updateTransaction(editingTxId, { employeeId, type: state.txType, amount, date: dateInput.value, note });
    } else {
      await store.addTransaction({ employeeId, type: state.txType, amount, date: dateInput.value, note: note || undefined });
    }
  } finally {
    saveBtn.disabled = false;
  }
  const wasEdit = Boolean(editingTxId);
  editingTxId = null;
  hideSheet();
  toast(wasEdit ? "تم تعديل الحركة" : state.txType === "debt" ? "تم تسجيل الدين" : "تم تسجيل التسديد");
});

/* ---------------- filters + search ---------------- */
document.querySelectorAll(".g-seg [data-filter]").forEach(b => b.addEventListener("click", () => {
  state.filter = b.dataset.filter;
  document.querySelectorAll(".g-seg [data-filter]").forEach(x => x.classList.toggle("on", x === b));
  renderActivity();
}));
$("employee-search").addEventListener("input", e => {
  state.search = e.target.value;
  renderEmployees();
});

/* ---------------- PDF export ---------------- */
const exportSheet = $("export-sheet");
const exportFrom = $("export-from");
const exportTo = $("export-to");
const exportError = $("export-error");
const exportCreate = $("export-create");
const exportOverlay = $("export-overlay");
const exportFill = $("export-fill");
const exportStep = $("export-step");
let exportRange = "30";

const shiftDate = days => localDateString(new Date(Date.now() - days * 86400000));
const nextFrame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

function setQuickRange(kind) {
  exportRange = kind;
  document.querySelectorAll("[data-range]").forEach(b => b.classList.toggle("on", b.dataset.range === kind));
  $("export-range-fields").hidden = kind === "all";
  if (kind !== "all") {
    exportTo.value = localDateString();
    exportFrom.value = shiftDate(kind === "7" ? 6 : 29);
  }
  exportError.textContent = "";
}
document.querySelectorAll("[data-range]").forEach(b => b.addEventListener("click", () => setQuickRange(b.dataset.range)));
[exportFrom, exportTo].forEach(inp => inp.addEventListener("change", () => {
  exportRange = "custom";
  document.querySelectorAll("[data-range]").forEach(b => b.classList.remove("on"));
  $("export-range-fields").hidden = false;
}));

$("export-pdf").addEventListener("click", () => {
  const emp = state.employees.find(e => e.id === state.employeeId);
  if (!emp) return;
  $("export-employee-name").textContent = `الحساب: ${emp.name}`;
  setQuickRange("30");
  showSheet(exportSheet);
});

function reportHTML({ emp, from, to, txs, balances, opening, totals, finalBal, hasBefore }) {
  const period = from ? `من ${shortDate(from)} إلى ${shortDate(to)}` : "من بداية السجل";
  const colorOf = v => v > 0 ? "#c0392b" : v < 0 ? "#1e8e3e" : "#0a8f83";
  const rows = txs.length ? txs.map(t => {
    const isDebt = t.type === "debt";
    return `<tr>
      <td>${shortDate(t.date)}</td>
      <td class="wd">${weekday(t.date)}</td>
      <td><span class="${isDebt ? "tag-debt" : "tag-pay"}">${isDebt ? "دين" : "تسديد"}</span></td>
      <td class="money ${isDebt ? "pr-neg" : "pr-pos"}">${isDebt ? "+" : "−"}${fmt(t.amount)}</td>
      <td class="balance">${fmt(balances.get(t.id))}</td>
    </tr>`;
  }).join("") : `<tr><td class="pr-empty" colspan="5">لا توجد حركات خلال هذه الفترة</td></tr>`;
  return `
    <div class="pr-head">
      <div><h1>صيدلية الأم</h1><div class="ph2">دفتر ديون الموظفين — كشف حساب</div></div>
      <div class="pr-meta">
        <div>الموظف: <b>${esc(emp.name)}</b></div>
        <div>الفترة: <b>${period}</b></div>
        <div>تاريخ الإصدار: <b>${describeDate(localDateString())}</b></div>
      </div>
    </div>
    <div class="pr-sum">
      <div><div class="l">الرصيد السابق</div><div class="v" style="color:${colorOf(opening)}">${fmt(Math.abs(opening))} د.ع</div></div>
      <div><div class="l">ديون الفترة</div><div class="v" style="color:#c0392b">${fmt(totals.debts)} د.ع</div></div>
      <div><div class="l">تسديدات الفترة</div><div class="v" style="color:#1e8e3e">${fmt(totals.payments)} د.ع</div></div>
      <div><div class="l">الرصيد النهائي ${finalBal > 0 ? "عليه" : finalBal < 0 ? "له" : ""}</div><div class="v" style="color:${colorOf(finalBal)}">${fmt(Math.abs(finalBal))} د.ع</div></div>
    </div>
    <table class="pr-table">
      <colgroup><col style="width:17%"><col style="width:15%"><col style="width:16%"><col style="width:22%"><col style="width:30%"></colgroup>
      <thead><tr><th>التاريخ</th><th>اليوم</th><th>الحركة</th><th>المبلغ</th><th>الرصيد التراكمي</th></tr></thead>
      <tbody>
        ${hasBefore ? `<tr class="opening"><td>—</td><td>—</td><td colspan="2">رصيد افتتاحي قبل الفترة</td><td>${fmt(opening)}</td></tr>` : ""}
        ${rows}
      </tbody>
      <tfoot><tr>
        <td colspan="3">مجموع الفترة</td>
        <td><span class="pr-neg">+${fmt(totals.debts)}</span> · <span class="pr-pos">−${fmt(totals.payments)}</span></td>
        <td>${fmt(finalBal)}</td>
      </tr></tfoot>
    </table>
    <div class="pr-foot"><span>صيدلية الأم — ديون الموظفين · ${period}</span><span>توقيع المستلم: ______________</span></div>`;
}

/* standalone minimal print document — rasterises instantly compared with printing the whole app page */
const REPORT_PRINT_CSS = `@page{size:A4;margin:14mm 12mm}
html,body{margin:0;padding:0;background:#fff}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans Arabic","Helvetica Neue",Arial,sans-serif;direction:rtl}
#print-report{color:#1c1c1e;font-size:12px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.pr-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:3px solid #0aa8a0;padding-bottom:12px;margin-bottom:14px}
.pr-head h1{font-size:26px;color:#0a8f83;margin:0}
.pr-head .ph2{font-size:11.5px;color:#667;margin-top:4px}
.pr-meta{font-size:11.5px;color:#445;line-height:2;white-space:nowrap}
.pr-meta b{color:#1c1c1e}
.pr-sum{display:flex;gap:8px;margin-bottom:14px}
.pr-sum div{flex:1;border:1px solid #cfe8e3;border-radius:10px;padding:9px 6px;text-align:center;background:#f4fbf9}
.pr-sum .l{font-size:10px;color:#667;font-weight:600}
.pr-sum .v{font-size:13.5px;font-weight:800;margin-top:3px;font-variant-numeric:tabular-nums}
table.pr-table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:11.5px;font-variant-numeric:tabular-nums}
.pr-table thead{display:table-header-group}
.pr-table th{background:#e3f8f3;color:#0a7f74;padding:8px 6px;border:1px solid #bfeee4;text-align:center;font-size:11px;font-weight:700}
.pr-table td{padding:7px 6px;border:1px solid #d8e6e3;text-align:center;word-break:break-word;vertical-align:middle}
.pr-table tr{break-inside:avoid}
.pr-table .wd{color:#667;font-size:10.5px}
.pr-table .tag-debt{color:#c0392b;font-weight:800}
.pr-table .tag-pay{color:#1e8e3e;font-weight:800}
.pr-table .money{font-weight:800}
.pr-table .pr-neg{color:#c0392b}.pr-table .pr-pos{color:#1e8e3e}
.pr-table .balance{font-weight:700;background:rgba(14,194,168,.045)}
.pr-table tr.opening td{background:#f2f7f6;font-weight:800}
.pr-table td.pr-empty{padding:26px 8px;color:#778;font-size:12px}
.pr-table tfoot td{background:#eef7f5;font-weight:800;border-top:2px solid #0aa8a0}
.pr-foot{margin-top:20px;font-size:10.5px;color:#667;display:flex;justify-content:space-between;border-top:1px solid #ccc;padding-top:9px}`;

const standaloneReportDoc = (title, body) =>
  `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${esc(title)}</title><style>${REPORT_PRINT_CSS}</style></head>` +
  `<body><div id="print-report">${body}</div></body></html>`;

exportCreate.addEventListener("click", async () => {
  if (exportCreate.disabled) return;
  const emp = state.employees.find(e => e.id === state.employeeId);
  if (!emp) return;
  let from = null, to = null;
  if (exportRange !== "all") {
    from = exportFrom.value;
    to = exportTo.value;
    if (!from || !to) { exportError.textContent = "حدد تاريخ البداية والنهاية"; return; }
    if (from > to) { exportError.textContent = "تاريخ البداية يجب أن يسبق تاريخ النهاية"; return; }
  }
  exportError.textContent = "";
  // open synchronously inside the click gesture so popup blockers allow it
  let win = null;
  try { win = window.open("", "um-report", "width=980,height=1240"); } catch { win = null; }
  exportCreate.disabled = true;
  exportOverlay.classList.add("show");
  exportStep.textContent = "تجميع الحركات";
  exportFill.style.width = "18%";
  await nextFrame();

  const all = transactionsForEmployee(state.transactions, emp.id).slice().sort(compareTransactionsAscending);
  const before = from ? all.filter(t => t.date < from) : [];
  let opening = 0;
  for (const t of before) opening += t.type === "debt" ? t.amount : -t.amount;
  const txs = from ? all.filter(t => t.date >= from && t.date <= to) : all;
  let run = opening;
  const balances = new Map();
  for (const t of txs) {
    run += t.type === "debt" ? t.amount : -t.amount;
    balances.set(t.id, run);
  }
  const totals = summarizeTransactions(txs);

  exportStep.textContent = "بناء جدول الكشف";
  exportFill.style.width = "55%";
  await nextFrame();
  const html = reportHTML({ emp, from, to, txs, balances, opening, totals, finalBal: run, hasBefore: before.length > 0 });

  exportStep.textContent = "فتح نافذة الطباعة";
  exportFill.style.width = "82%";
  await nextFrame();
  const finish = () => {
    clearTimeout(safety);
    window.removeEventListener("afterprint", finish);
    if (win) win.removeEventListener("afterprint", finish);
    exportStep.textContent = "اكتمل الكشف";
    exportFill.style.width = "100%";
    setTimeout(() => {
      exportOverlay.classList.remove("show");
      hideSheet();
      exportCreate.disabled = false;
    }, 450);
  };
  const safety = setTimeout(finish, 20000);
  if (win) {
    win.document.open();
    win.document.write(standaloneReportDoc(`كشف حساب — ${emp.name}`, html));
    win.document.close();
    win.addEventListener("afterprint", () => { try { win.close(); } catch {} });
    win.addEventListener("afterprint", finish);
    win.focus();
    win.print();
  } else {
    $("print-report").innerHTML = html;
    window.addEventListener("afterprint", finish);
    window.print();
  }
});

/* ---------------- boot ---------------- */
const store = createStore();
storeMode = store.mode;

const handlers = {
  onEmployees(list) { state.employees = list; renderAll(); },
  onTransactions(list) { state.transactions = list; renderAll(); },
  onState(s) { setConn(s); },
  onNotice(msg) { toast(msg); },
  onError(err) { console.error(err); toast("حدث خطأ في الاتصال — سيُعاد المحاولة تلقائياً"); }
};

(async function boot() {
  const t0 = performance.now();
  const fill = $("loader-fill");
  const pct = $("loader-pct");
  let p = 0, done = false;
  const render = () => {
    const v = Math.min(100, Math.round(p));
    fill.style.width = v + "%";
    pct.textContent = v + "%";
  };
  render();
  const iv = setInterval(() => {
    p = done ? Math.min(100, p + Math.max((100 - p) * 0.22, 3)) : p + (92 - p) * 0.075;
    render();
  }, 60);
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
  }
  try {
    await store.start(handlers);
  } catch (err) {
    console.error(err);
    setConn("local");
  }
  await new Promise(r => setTimeout(r, Math.max(0, 700 - (performance.now() - t0))));
  done = true;
  await new Promise(r => {
    const ck = setInterval(() => { if (p >= 100) { clearInterval(ck); clearInterval(iv); r(); } }, 60);
  });
  $("app").hidden = false;
  const loader = $("loader");
  setTimeout(() => { loader.classList.add("fd"); setTimeout(() => loader.remove(), 400); }, 120);
  PGS.forEach((pg, i) => pg.toggleAttribute("inert", i !== cur));
  paint(cur);
})();
