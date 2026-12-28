import { createStore } from "./store.js";
import {
  parseAmount, formatAmount, summarizeTransactions, transactionsForEmployee,
  withRunningBalances, compareTransactionsAscending, localDateString, describeDate,
  shortDate, weekday, initials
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

const AVATAR_COLORS = [
  "linear-gradient(135deg,#0ec2a8,#22c1dd)", "linear-gradient(135deg,#3fd06a,#0ec2a8)",
  "linear-gradient(135deg,#22c1dd,#5f7cf7)", "linear-gradient(135deg,#ff9500,#ff5e57)",
  "linear-gradient(135deg,#8bf7cd,#0ec2a8)", "linear-gradient(135deg,#af52de,#22c1dd)",
  "linear-gradient(135deg,#ff3b30,#ff9500)", "linear-gradient(135deg,#34c759,#22c1dd)"
];
const avatarColor = name => {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
};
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

function renderSummary() {
  const sum = summarizeTransactions(state.transactions);
  $("total-balance").textContent = fmt(sum.balance);
  $("total-debts").textContent = fmt(sum.debts);
  $("total-payments").textContent = fmt(sum.payments);
  $("employee-count").textContent = state.employees.length === 0
    ? "لا يوجد موظفون بعد"
    : plural(state.employees.length, "موظف واحد", "موظفان", "موظفين", "موظفاً");
  const total = sum.debts + sum.payments;
  $("hero-debt-bar").style.width = total ? `${(sum.debts / total) * 100}%` : "100%";
  $("hero-pay-bar").style.width = total ? `${(sum.payments / total) * 100}%` : "0%";
}

function employeeRow(emp) {
  const txs = transactionsForEmployee(state.transactions, emp.id);
  const bal = summarizeTransactions(txs).balance;
  const latest = [...txs].sort((a, b) => a.date.localeCompare(b.date)).pop();
  const detail = txs.length
    ? `${plural(txs.length, "حركة واحدة", "حركتان", "حركات", "حركة")} · آخر ${latest.type === "debt" ? "دين" : "تسديد"} ${shortDate(latest.date)}`
    : "لا حركات بعد";
  const cls = bal > 0 ? "cr" : bal < 0 ? "cg" : "";
  return `<button class="r emp-row" type="button" data-employee-id="${esc(emp.id)}">
    <span class="emp-av" style="--avbg:${avatarColor(emp.name)}">${esc(initials(emp.name))}</span>
    <span class="b"><span class="n">${esc(emp.name)}</span><span class="mu">${detail}</span></span>
    <span class="v ${cls}">${fmt(Math.abs(bal))}<span class="lb">${bal > 0 ? "دين متبقٍ" : bal < 0 ? "رصيد له" : "لا ديون"}</span></span>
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
    return `<div class="r activity-item">
      <span class="act-ic ${isDebt ? "debt" : "payment"}">${isDebt ? "↗" : "↘"}</span>
      <span class="b"><span class="n">${esc(name)}</span><span class="mu">${isDebt ? "دين" : "تسديد"} · ${weekday(t.date)} ${shortDate(t.date)}${t.note ? ` — ${esc(t.note)}` : ""}</span></span>
      <span class="v ${isDebt ? "cr" : "cg"}">${isDebt ? "+" : "−"}${fmt(t.amount)}<span class="lb">د.ع</span></span>
    </div>`;
  }).join("");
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
  $("statement-debts").textContent = fmt(sum.debts);
  $("statement-payments").textContent = fmt(sum.payments);
  $("statement-table-wrap").hidden = txs.length === 0;
  $("statement-empty").hidden = txs.length > 0;
  $("statement-rows").innerHTML = txs.map(t => {
    const isDebt = t.type === "debt";
    return `<tr>
      <td class="dt">${shortDate(t.date)}<small>${weekday(t.date)}</small></td>
      <td class="mt cr">${isDebt ? fmt(t.amount) : "—"}</td>
      <td class="mt cg">${isDebt ? "—" : fmt(t.amount)}</td>
      <td class="mt ${balances.get(t.id) > 0 ? "cr" : "cg"}">${fmt(balances.get(t.id))}</td>
    </tr>${t.note ? `<tr class="note-row"><td colspan="4">📝 ${esc(t.note)}</td></tr>` : ""}`;
  }).join("");
}

function renderAll() {
  renderSummary();
  renderEmployees();
  renderActivity();
  renderStatement();
}

/* ---------------- statement open ---------------- */
function openStatement(id) {
  state.employeeId = id;
  showSheet($("statement-sheet"));
  renderStatement();
  try { history.pushState({ sheet: "statement" }, ""); } catch { /* file:// */ }
}
$("statement-back").addEventListener("click", closeStatement);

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

function setType(type) {
  state.txType = type;
  txSheet.querySelectorAll("[data-type]").forEach(b => b.classList.toggle("on", b.dataset.type === type));
  txTitle.textContent = type === "debt" ? "إضافة دين" : "تسجيل تسديد";
  saveBtn.textContent = type === "debt" ? "حفظ الدين" : "حفظ التسديد";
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
  if (state.employeeId === null) { txError.textContent = "لم يتم تحديد الموظف"; return; }
  txError.textContent = "";
  saveBtn.disabled = true;
  try {
    await store.addTransaction({
      employeeId: state.employeeId,
      type: state.txType,
      amount,
      date: dateInput.value,
      note: noteInput.value.trim() || undefined
    });
  } finally {
    saveBtn.disabled = false;
  }
  hideSheet();
  toast(state.txType === "debt" ? "تم تسجيل الدين" : "تم تسجيل التسديد");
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
$("export-pdf").addEventListener("click", () => {
  const emp = state.employees.find(e => e.id === state.employeeId);
  if (!emp) return;
  const txs = transactionsForEmployee(state.transactions, emp.id).sort(compareTransactionsAscending);
  const balances = withRunningBalances(txs);
  const sum = summarizeTransactions(txs);
  $("print-report").innerHTML = `
    <div class="pr-head">
      <div><h1>صيدلية الأم</h1><div class="ph">كشف حساب موظف — ${esc(emp.name)}</div></div>
      <div class="ph">تاريخ الإصدار: ${describeDate(localDateString())}</div>
    </div>
    <div class="pr-sum">
      <div><div class="l">مجموع الديون</div><div class="v" style="color:#c0392b">${fmt(sum.debts)} د.ع</div></div>
      <div><div class="l">مجموع التسديدات</div><div class="v" style="color:#1e8e3e">${fmt(sum.payments)} د.ع</div></div>
      <div><div class="l">المتبقي</div><div class="v">${fmt(Math.abs(sum.balance))} د.ع</div></div>
    </div>
    <table class="pr-table">
      <thead><tr><th>التاريخ</th><th>بيان</th><th>دين</th><th>تسديد</th><th>الرصيد</th></tr></thead>
      <tbody>${txs.map(t => `<tr>
        <td>${describeDate(t.date)}</td>
        <td>${t.type === "debt" ? "دين" : "تسديد"}${t.note ? ` — ${esc(t.note)}` : ""}</td>
        <td class="r">${t.type === "debt" ? fmt(t.amount) : "—"}</td>
        <td class="g">${t.type === "payment" ? fmt(t.amount) : "—"}</td>
        <td>${fmt(balances.get(t.id))}</td>
      </tr>`).join("")}</tbody>
    </table>
    <div class="pr-foot"><span>صيدلية الأم — ديون الموظفين</span><span>التوقيع: _________</span></div>`;
  window.print();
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
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
  }
  try {
    await store.start(handlers);
  } catch (err) {
    console.error(err);
    setConn("local");
  }
  const wait = Math.max(0, 650 - (performance.now() - t0));
  setTimeout(() => {
    $("app").hidden = false;
    const loader = $("loader");
    setTimeout(() => { loader.classList.add("fd"); setTimeout(() => loader.remove(), 400); }, 120);
    PGS.forEach((p, i) => p.toggleAttribute("inert", i !== cur));
    paint(cur);
  }, wait);
})();
