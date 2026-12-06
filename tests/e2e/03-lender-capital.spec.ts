import { test, expect, requireRoles } from "./fixtures.ts";
import { rpc } from "./wallet.ts";

test("operator deposits into the vault and sends gas to the runtime", async ({ page, wallet }) => {
  requireRoles("operator");
  wallet.role = "operator";

  await page.goto("/lender");
  const panel = page.getByRole("region").filter({ has: page.getByRole("heading", { name: "Vault accounting" }) }).first();
  await expect(panel).toBeVisible();
  const stat = (label: string) => panel.locator("p", { hasText: new RegExp(`^${label}$`) }).locator("xpath=following-sibling::p[1]");

  await panel.getByRole("textbox", { name: /^Amount/ }).fill("2000");
  await panel.getByRole("button", { name: /^Deposit/ }).click();
  await expect(stat("Free iUSDC")).toHaveText(/^2,000(\.\d+)? iUSDC$/, { timeout: 60_000 });

  // Runtime gas: a native transfer to the registry runtime, never a typed address.
  await panel.getByRole("button", { name: /^Send .* to runtime$/ }).click();
  const dialog = page.getByRole("dialog", { name: /^Send .* to runtime$/ });
  const runtime = (await dialog.locator("dt", { hasText: "Runtime address" }).locator("xpath=following-sibling::dd[1]").innerText()).trim();
  const before = BigInt((await rpc("eth_getBalance", [runtime, "latest"])) as string);

  await dialog.getByRole("textbox", { name: /^Runtime gas/ }).fill("1");
  await dialog.getByRole("button", { name: "Estimate gas with 30% buffer" }).click();
  await expect(dialog.getByText("Buffered limit (+30%)")).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm transfer" }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });

  await expect
    .poll(async () => BigInt((await rpc("eth_getBalance", [runtime, "latest"])) as string) - before)
    .toBe(10n ** 18n);
});
