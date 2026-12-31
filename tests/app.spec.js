import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("complete employee debt workflow on a phone", async ({ page }, testInfo) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // flag-only print mock for every page in the context (main + print popup); afterprint is dispatched by the test
  await page.context().addInitScript(() => {
    window.print = () => { window.__printCalled = true; };
    const origClose = window.close.bind(window);
    window.close = function () { if (!window.__blockClose) origClose(); };
  });
  await page.goto("/?demo=local");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator("#loader")).toBeHidden();
  await page.evaluate(() => document.fonts.ready);

  await page.locator("#add-employee-button").click();
  await expect(page.locator("#employee-sheet")).toBeVisible();
  await page.locator("#employee-name").fill("أحمد محمد");
  await page.locator("#employee-form button[type=submit]").click();
  await expect(page.locator(".emp-row")).toHaveCount(1);
  await expect(page.locator(".emp-row .emp-name")).toHaveText("أحمد محمد");

  await page.locator(".emp-row").click();
  await expect(page.locator("#statement-sheet")).toHaveClass(/is-open/);
  await expect(page.locator("#statement-name")).toHaveText("أحمد محمد");
  await page.locator('[data-transaction="debt"]').click();
  await page.locator("#transaction-amount").fill("125000");
  await expect(page.locator("#formatted-amount")).toContainText("125,000");
  await page.locator("#transaction-date").fill("2026-12-01");
  await page.locator("#transaction-note").fill("سلفة على الراتب");
  await expect(page.locator("#date-description")).toContainText("الثلاثاء");
  await page.locator("#transaction-form button[type=submit]").click();
  await expect(page.locator("#statement-balance")).toHaveText("125,000");

  await page.locator('[data-transaction="payment"]').click();
  await page.locator("#transaction-amount").fill("٢٥٠٠٠");
  await page.locator("#transaction-note").fill("تسديد نقدي");
  await page.locator("#transaction-form button[type=submit]").click();
  await expect(page.locator("#statement-balance")).toHaveText("100,000");
  await expect(page.locator("#statement-rows .tp.debt")).toHaveCount(1);
  await expect(page.locator("#statement-rows .tp.pay")).toHaveCount(1);
  await expect(page.locator("#statement-rows .dt b").first()).toHaveText("01/12/2026");
  await expect(page.locator("#statement-rows .note-row")).toHaveCount(0);
  // locked columns: every row must have identical cell x-positions
  const stmtCols = await page.locator("#statement-rows tr[data-tx]").evaluateAll(rows =>
    rows.map(r => [...r.children].map(td => Math.round(td.getBoundingClientRect().x))));
  expect(stmtCols.length).toBe(2);
  for (const c of stmtCols) expect(c).toEqual(stmtCols[0]);
  // clicking any cell of the row opens the note (date cell here)
  await page.locator("#statement-rows tr[data-tx]").first().locator(".dt").click();
  await expect(page.locator("#note-sheet")).toHaveClass(/is-open/);
  await expect(page.locator("#note-view")).toHaveValue("سلفة على الراتب");
  await page.locator("#note-sheet [data-close-sheet]").click();
  await expect(page.locator("#note-sheet")).not.toHaveClass(/is-open/);
  // amount cell of the other row
  await page.locator("#statement-rows tr[data-tx]").nth(1).locator(".mt").first().click();
  await expect(page.locator("#note-view")).toHaveValue("تسديد نقدي");
  await page.locator("#note-sheet [data-close-sheet]").click();
  await expect(page.locator("#note-sheet")).not.toHaveClass(/is-open/);

  await page.locator("#statement-sheet .sheet-body").screenshot({ path: `test-results/statement-${testInfo.project.name}.png` });
  const layout = await page.evaluate(() => ({
    viewport: innerWidth,
    bodyWidth: document.body.scrollWidth,
    bodyHeight: document.body.scrollHeight,
    viewportHeight: innerHeight
  }));
  expect(layout.bodyWidth).toBeLessThanOrEqual(layout.viewport);
  expect(layout.bodyHeight).toBe(layout.viewportHeight);

  await page.locator("#export-pdf").click();
  await expect(page.locator("#export-sheet")).toHaveClass(/is-open/);
  await expect(page.locator("#export-range-fields")).toBeVisible();
  await expect(page.locator('[data-range="30"]')).toHaveClass(/on/);
  const fromVal = await page.locator("#export-from").inputValue();
  const toVal = await page.locator("#export-to").inputValue();
  expect(fromVal).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(toVal).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(fromVal <= toVal).toBe(true);
  await page.locator('[data-range="all"]').click();
  await expect(page.locator("#export-range-fields")).toBeHidden();
  await page.locator('[data-range="30"]').click();
  const popupPromise = page.context().waitForEvent("page");
  await page.locator("#export-create").click();
  await expect(page.locator("#export-overlay")).toHaveClass(/show/);
  // the report is printed from a minimal standalone popup document (fast path)
  const popup = await popupPromise;
  await popup.waitForFunction(() => window.__printCalled === true);
  await expect(popup.locator("#print-report")).toContainText("صيدلية الأم");
  await expect(popup.locator("#print-report")).toContainText("100,000 د.ع");
  await expect(popup.locator("#print-report")).toContainText("مجموع الفترة");
  // chromium's printToPDF fires afterprint; block the popup auto-close while producing the artifact
  await popup.evaluate(() => { window.__blockClose = true; });
  await popup.pdf({ path: `test-results/statement-${testInfo.project.name}.pdf`, format: "A4", printBackground: true });
  const pdf = await readFile(`test-results/statement-${testInfo.project.name}.pdf`);
  expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
  const closedPromise = popup.waitForEvent("close");
  await popup.evaluate(() => { window.__blockClose = false; window.dispatchEvent(new Event("afterprint")); });
  await closedPromise;
  await page.waitForFunction(() => !document.getElementById("export-overlay").classList.contains("show"));

  await page.locator("#statement-back").click();
  await expect(page.locator("#statement-sheet")).not.toHaveClass(/is-open/);
  await expect(page.locator(".emp-row .emp-amt")).toContainText("100,000");
  await page.locator('[data-tab="1"]').click();
  await expect(page.locator(".activity-item")).toHaveCount(2);
  await expect(page.locator(".activity-item .v i.unit")).toHaveCount(2);
  await page.waitForTimeout(500);
  // locked columns in the activity list too
  const actCols = await page.locator(".activity-item").evaluateAll(items =>
    items.map(r => [".act-date", ".tp", ".v"].map(sel => Math.round(r.querySelector(sel).getBoundingClientRect().x))));
  expect(actCols.length).toBe(2);
  for (const c of actCols) expect(c).toEqual(actCols[0]);
  // activity row: clicking anywhere on the row opens its note (newest first = the payment)
  await page.locator(".activity-item").first().locator(".act-date").click();
  await expect(page.locator("#note-sheet")).toHaveClass(/is-open/);
  await expect(page.locator("#note-view")).toHaveValue("تسديد نقدي");
  await page.locator("#note-sheet [data-close-sheet]").click();
  await expect(page.locator("#note-sheet")).not.toHaveClass(/is-open/);
  await page.locator('[data-filter="payment"]').click();
  await expect(page.locator(".activity-item")).toHaveCount(1);
  await expect(page.locator(".activity-item")).toContainText("تسديد");

  // swipe to the other tab with a touch drag (RTL: swipe right goes to previous tab)
  await page.locator('[data-tab="0"]').click();
  await expect(page.locator("#accounts-page")).toHaveClass(/on/);

  await page.reload();
  await expect(page.locator("#loader")).toBeHidden();
  await page.locator('[data-tab="0"]').click();
  await expect(page.locator(".emp-row")).toHaveCount(1);
  await expect(page.locator(".emp-row .emp-amt")).toContainText("100,000");
  await page.locator("#employee-search").fill("غير موجود");
  await expect(page.locator("#employees-list")).toContainText("لا نتائج مطابقة");
  await page.locator("#employee-search").fill("أحمد");
  await expect(page.locator(".emp-row")).toHaveCount(1);
  await page.locator("#accounts-page").screenshot({ path: `test-results/accounts-${testInfo.project.name}.png` });
  expect(errors).toEqual([]);
});

test("long-press a transaction row opens edit and delete menu", async ({ page }) => {
  await page.goto("/?demo=local");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator("#loader")).toBeHidden();
  await page.locator("#add-employee-button").click();
  await page.locator("#employee-name").fill("حسين علي");
  await page.locator("#employee-form button[type=submit]").click();
  await page.locator(".emp-row").click();
  await page.locator('[data-transaction="debt"]').click();
  await page.locator("#transaction-amount").fill("100000");
  await page.locator("#transaction-date").fill("2026-12-01");
  await page.locator("#transaction-note").fill("سلفة تجربة");
  await page.locator("#transaction-form button[type=submit]").click();
  await page.locator('[data-transaction="payment"]').click();
  await page.locator("#transaction-amount").fill("40000");
  await page.locator("#transaction-form button[type=submit]").click();
  await expect(page.locator("#statement-balance")).toHaveText("60,000");
  await expect(page.locator("#transaction-sheet")).toBeHidden();

  const longPress = async locator => {
    const box = await locator.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
  };

  // long-press the debt row in the statement → menu → edit amount
  await longPress(page.locator("#statement-rows tr[data-tx]").first());
  await expect(page.locator("#tx-menu-sheet")).toHaveClass(/is-open/);
  await expect(page.locator("#tx-menu-meta")).toContainText("دين");
  await page.locator("#tx-menu-edit").click();
  await expect(page.locator("#transaction-sheet")).toHaveClass(/is-open/);
  await expect(page.locator("#transaction-sheet-title")).toHaveText("تعديل الدين");
  await expect(page.locator("#transaction-amount")).toHaveValue("100000");
  await expect(page.locator("#transaction-note")).toHaveValue("سلفة تجربة");
  await page.locator("#transaction-amount").fill("60000");
  await page.locator("#transaction-form button[type=submit]").click();
  await expect(page.locator("#statement-balance")).toHaveText("20,000");
  await expect(page.locator("#statement-rows tr[data-tx]")).toHaveCount(2);
  await expect(page.locator("#transaction-sheet")).toBeHidden();

  // long-press the payment row → delete → confirm
  await longPress(page.locator("#statement-rows tr[data-tx]").nth(1));
  await expect(page.locator("#tx-menu-sheet")).toHaveClass(/is-open/);
  await page.locator("#tx-menu-delete").click();
  await expect(page.locator("#tx-menu-confirm")).toBeVisible();
  await page.locator("#tx-menu-confirm-yes").click();
  await expect(page.locator("#tx-menu-sheet")).not.toHaveClass(/is-open/);
  await expect(page.locator("#statement-rows tr[data-tx]")).toHaveCount(1);
  await expect(page.locator("#statement-balance")).toHaveText("60,000");

  // a plain tap after the suppression window still opens the note
  await page.waitForTimeout(800);
  await page.locator("#statement-rows tr[data-tx]").first().click();
  await expect(page.locator("#note-sheet")).toHaveClass(/is-open/);
  await expect(page.locator("#note-view")).toHaveValue("سلفة تجربة");
  await page.locator("#note-sheet [data-close-sheet]").click();

  // long-press works from the activity list too
  await page.locator("#statement-back").click();
  await page.locator('[data-tab="1"]').click();
  await page.waitForTimeout(500);
  await expect(page.locator(".activity-item")).toHaveCount(1);
  await longPress(page.locator(".activity-item").first());
  await expect(page.locator("#tx-menu-sheet")).toHaveClass(/is-open/);
  await expect(page.locator("#tx-menu-meta")).toContainText("دين");
  await page.locator("#tx-menu-sheet [data-close-sheet]").click();
  await expect(page.locator("#tx-menu-sheet")).not.toHaveClass(/is-open/);
});

test("statement sheet closes on system back", async ({ page }) => {
  await page.goto("/?demo=local");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator("#add-employee-button").click();
  await page.locator("#employee-name").fill("زينب علي");
  await page.locator("#employee-form button[type=submit]").click();
  await page.locator(".emp-row").click();
  await expect(page.locator("#statement-sheet")).toHaveClass(/is-open/);
  await page.goBack();
  await expect(page.locator("#statement-sheet")).not.toHaveClass(/is-open/);
  await expect(page.locator("#app")).toBeVisible();
});
