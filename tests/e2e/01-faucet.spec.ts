import { test, expect, requireRoles } from "./fixtures.ts";

test("connect a fresh wallet, use the faucet, and see the balance strip update", async ({ page, wallet }) => {
  requireRoles("operator");
  // The operator starts with no iUSDC on anvil; the faucet funds its deposits later.
  wallet.role = "operator";
  wallet.authorized = false;

  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  const dialog = page.getByRole("dialog", { name: "Connect a wallet" });
  await dialog.getByRole("button", { name: "Connect wallet" }).click();
  await expect(page.getByRole("button", { name: /^Wallet 0x.*open wallet menu$/ })).toBeVisible();
  // The dialog turns into the wallet summary; close it.
  const summary = page.getByRole("dialog", { name: "Wallet" });
  await expect(summary).toContainText(wallet.address.slice(0, 8));
  await summary.getByRole("button", { name: "Close dialog" }).click();
  await expect(summary).toBeHidden();

  const strip = page.locator(".balance-strip");
  const item = (label: string) => strip.locator(".balance-item").filter({ hasText: label });
  const amount = async (label: string) => {
    const text = await item(label).locator(".balance-label + *").first().innerText();
    return Number(text.replace(/[^\d.]/g, ""));
  };
  await expect(item("iUSDC")).toContainText(/\d/);
  const loanBefore = await amount("iUSDC");
  const collateralBefore = await amount("tWETH");

  await strip.getByRole("button", { name: "Faucet" }).click();

  // The strip must reflect the drip without a reload.
  await expect.poll(() => amount("iUSDC"), { timeout: 30_000 }).toBeGreaterThan(loanBefore);
  await expect.poll(() => amount("tWETH"), { timeout: 30_000 }).toBeGreaterThan(collateralBefore);
});
