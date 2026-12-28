import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("complete employee debt workflow on a phone", async ({ page }, testInfo) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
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
  await expect(page.locator("#employee-count")).toHaveText("موظف واحد");

  await page.locator(".emp-row").click();
  await expect(page.locator("#statement-sheet")).toHaveClass(/is-open/);
  await expect(page.locator("#statement-name")).toHaveText("أحمد محمد");
  await page.locator('[data-transaction="debt"]').click();
  await page.locator("#transaction-amount").fill("125000");
  await expect(page.locator("#formatted-amount")).toContainText("١٢٥٬٠٠٠");
  await page.locator("#transaction-date").fill("2026-12-01");
  await page.locator("#transaction-note").fill("سلفة على الراتب");
  await expect(page.locator("#date-description")).toContainText("الثلاثاء");
  await page.locator("#transaction-form button[type=submit]").click();
  await expect(page.locator("#statement-balance")).toHaveText("١٢٥٬٠٠٠");

  await page.locator('[data-transaction="payment"]').click();
  await page.locator("#transaction-amount").fill("٢٥٠٠٠");
  await page.locator("#transaction-note").fill("تسديد نقدي");
  await page.locator("#transaction-form button[type=submit]").click();
  await expect(page.locator("#statement-balance")).toHaveText("١٠٠٬٠٠٠");
  await expect(page.locator("#statement-debts")).toHaveText("١٢٥٬٠٠٠");
  await expect(page.locator("#statement-payments")).toHaveText("٢٥٬٠٠٠");
  await expect(page.locator("#statement-rows")).toContainText("سلفة على الراتب");
  await expect(page.locator("#statement-rows")).toContainText("تسديد نقدي");

  await page.locator("#statement-sheet .sheet-body").screenshot({ path: `test-results/statement-${testInfo.project.name}.png` });
  const layout = await page.evaluate(() => ({
    viewport: innerWidth,
    bodyWidth: document.body.scrollWidth,
    bodyHeight: document.body.scrollHeight,
    viewportHeight: innerHeight
  }));
  expect(layout.bodyWidth).toBeLessThanOrEqual(layout.viewport);
  expect(layout.bodyHeight).toBe(layout.viewportHeight);

  await page.evaluate(() => { window.print = () => { window.__printCalled = true; }; });
  await page.locator("#export-pdf").click();
  await expect(page.locator("#print-report")).toContainText("صيدلية الأم");
  await expect(page.locator("#print-report")).toContainText("١٠٠٬٠٠٠ د.ع");
  await page.waitForFunction(() => window.__printCalled === true);
  await page.emulateMedia({ media: "print" });
  await page.pdf({ path: `test-results/statement-${testInfo.project.name}.pdf`, format: "A4", printBackground: true });
  const pdf = await readFile(`test-results/statement-${testInfo.project.name}.pdf`);
  expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
  await page.emulateMedia({ media: "screen" });

  await page.locator("#statement-back").click();
  await expect(page.locator("#statement-sheet")).not.toHaveClass(/is-open/);
  await expect(page.locator("#total-balance")).toHaveText("١٠٠٬٠٠٠");
  await page.locator('[data-tab="1"]').click();
  await expect(page.locator(".activity-item")).toHaveCount(2);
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
  await expect(page.locator("#total-balance")).toHaveText("١٠٠٬٠٠٠");
  await page.locator("#employee-search").fill("غير موجود");
  await expect(page.locator("#employees-list")).toContainText("لا نتائج مطابقة");
  await page.locator("#employee-search").fill("أحمد");
  await expect(page.locator(".emp-row")).toHaveCount(1);
  await page.locator("#accounts-page").screenshot({ path: `test-results/accounts-${testInfo.project.name}.png` });
  expect(errors).toEqual([]);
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
