import { test, expect, isAnvil, requireRoles } from "./fixtures.ts";
import { rpc } from "./wallet.ts";

test("operator deposits into the vault and sends gas to the runtime", async ({ page, wallet }) => {
  requireRoles("operator");
  wallet.role = "operator";

  await page.goto("/lender");
  const panel = page.getByRole("region").filter({ has: page.getByRole("heading", { name: "Vault accounting" }) }).first();
  await expect(panel).toBeVisible();
  const stat = (label: string) => panel.locator("p", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::p[1]");

  // Keep testnet spends small; the local operator has the faucet's 10,000 iUSDC.
  const deposit = isAnvil ? 2000 : 5;
  const gas = isAnvil ? "1" : "0.1";
  const amount = async () => Number((await stat("Free iUSDC").innerText()).replace(/[^\d.]/g, ""));
  await expect(stat("Free iUSDC")).toHaveText(/\d/);
  const freeBefore = await amount();
  await panel.getByRole("textbox", { name: /^Amount/ }).fill(String(deposit));
  await panel.getByRole("button", { name: /^Deposit/ }).click();
  await expect.poll(amount, { timeout: 60_000 }).toBeCloseTo(freeBefore + deposit, 2);

  // Runtime gas: a native transfer to the registry runtime, never a typed address.
  await panel.getByRole("button", { name: /^Send .* to runtime$/ }).click();
  const dialog = page.getByRole("dialog", { name: /^Send .* to runtime$/ });
  const runtime = (await dialog.locator("dt", { hasText: "Runtime address" }).locator("xpath=following-sibling::dd[1]").innerText()).trim();
  const before = BigInt((await rpc("eth_getBalance", [runtime, "latest"])) as string);

  await dialog.getByRole("textbox", { name: /^Runtime gas/ }).fill(gas);
  await dialog.getByRole("button", { name: "Estimate gas with 30% buffer" }).click();
  await expect(dialog.getByText("Buffered limit (+30%)")).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm transfer" }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });

  await expect
    .poll(async () => BigInt((await rpc("eth_getBalance", [runtime, "latest"])) as string) - before)
    .toBe(BigInt(Math.round(Number(gas) * 1e6)) * 10n ** 12n);
});
