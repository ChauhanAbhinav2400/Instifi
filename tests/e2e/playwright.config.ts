import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";
import { BASE_URL } from "./env.ts";

// Use the locally cached Chromium instead of downloading the build this
// @playwright/test version pins. PW_CHROMIUM overrides; an empty value lets
// Playwright use its own managed browser.
const defaultChromium = path.join(os.homedir(), ".cache/ms-playwright/chromium-1248/chrome-linux64/chrome");
const chromium = process.env.PW_CHROMIUM ?? (fs.existsSync(defaultChromium) ? defaultChromium : "");

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts$/,
  // The specs walk one shared chain forward (vault -> agent -> request -> loan),
  // so they run in file order on one worker.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  outputDir: "./.run/results",
  globalSetup: "./stack.ts",
  globalTeardown: "./teardown.ts",
  use: {
    baseURL: BASE_URL,
    headless: true,
    viewport: { width: 1440, height: 1000 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 20_000,
    launchOptions: chromium ? { executablePath: chromium } : {},
  },
});
