import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.js",
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4173",
    locale: "ar-IQ",
    timezoneId: "Asia/Baghdad",
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1
  },
  projects: [
    { name: "small-phone", use: { viewport: { width: 320, height: 568 } } },
    { name: "standard-phone", use: { viewport: { width: 390, height: 844 } } }
  ]
});
