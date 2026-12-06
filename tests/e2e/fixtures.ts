import { spawn } from "node:child_process";
import path from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import { MODE, REPO_ROOT, readState } from "./env.ts";
import { TestWallet, hasRole, type Role } from "./wallet.ts";

type Fixtures = {
  wallet: TestWallet;
  /** console.error / pageerror messages seen by the page. */
  consoleErrors: string[];
};

export const test = base.extend<Fixtures>({
  wallet: async ({ context }, use) => {
    const wallet = new TestWallet({ role: "borrower", autoConnect: true });
    await wallet.attach(context);
    await use(wallet);
  },
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const url = message.location()?.url;
      errors.push(url ? `${message.text()} [${url}]` : message.text());
    });
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await use(errors);
  },
  page: async ({ page, wallet }, use) => {
    wallet.track(page);
    await use(page);
  },
});

export { expect };

export const isAnvil = MODE === "anvil";

/** Skips the current test unless the wallet can act as every role listed. */
export function requireRoles(...roles: Role[]): void {
  const missing = roles.filter((role) => !hasRole(role));
  test.skip(missing.length > 0, `needs keys for: ${missing.join(", ")}`);
}

/** Skips unless the local stack (anvil + reference runtime) is running. */
export function requireLocalStack(reason = "needs the local anvil stack"): void {
  test.skip(!isAnvil, reason);
}

export function stack() {
  const state = readState();
  if (!state) throw new Error("e2e stack state is missing; run through `pnpm e2e`");
  return state;
}

/** Runs the reference lender runtime CLI (`pnpm agent ...`) against the stack. */
export function agentCli(args: string[], timeoutMs = 240_000): Promise<{ code: number; output: string }> {
  const runtime = stack().runtime;
  if (!runtime) throw new Error("no runtime workspace in the stack state");
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(REPO_ROOT, "node_modules/.bin/tsx"), ["apps/agent/src/main.ts", ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...runtime.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`agent ${args.join(" ")} timed out:\n${output}`));
    }, timeoutMs);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, output });
    });
  });
}

/** Navigates and waits until the app shell rendered. */
export async function open(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(page.locator("main")).toBeVisible();
}

/** Runs one runtime pass and asserts it broadcast an offer for the request. */
export async function runtimeOffers(requestId: string): Promise<void> {
  const once = await agentCli(["once", "--json"]);
  expect(once.code, once.output).toBe(0);
  expect(once.output, once.output).toMatch(
    new RegExp(`"event":"offer\\.broadcast"[^\\n]*"requestId":"${requestId}"`),
  );
}
