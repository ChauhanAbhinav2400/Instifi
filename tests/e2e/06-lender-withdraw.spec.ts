import { test, expect, requireLocalStack } from "./fixtures.ts";
import { operatorVaultFree } from "./chain.ts";

function amount(text: string): number {
  return Number(text.replace(/[^\d.]/g, ""));
}

test("operator withdraws free liquidity and the overview's available lending capital drops", async ({ page, wallet }) => {
  requireLocalStack("reads the e2e deployment's vault from the stack manifest");
  wallet.role = "operator";
  const chainFree = () => operatorVaultFree(wallet.address);

  const capital = page
    .getByRole("region", { name: "Market summary" })
    .locator("p", { hasText: /^Available lending capital$/ })
    .locator("xpath=following-sibling::p[1]");
  const freeBefore = await chainFree();
  // The overview polls every 30 s and the API caches vault reads for 3 s, so a
  // freshly loaded page converges on the chain value within a reload or two.
  const overviewCapital = async () => {
    await page.goto("/");
    await expect(capital).toHaveText(/\d/);
    return amount(await capital.innerText());
  };
  await expect.poll(overviewCapital, { timeout: 30_000, intervals: [1_000, 2_000, 4_000] }).toBeCloseTo(freeBefore, 1);

  await page.goto("/lender");
  const panel = page.getByRole("region").filter({ has: page.getByRole("heading", { name: "Vault accounting" }) }).first();
  const free = panel.locator("p", { hasText: /^Free iUSDC$/ }).locator("xpath=following-sibling::p[1]");
  await panel.getByRole("textbox", { name: /^Amount/ }).fill("100");
  await panel.getByRole("button", { name: "Withdraw free liquidity" }).click();
  await expect.poll(chainFree, { timeout: 30_000 }).toBeCloseTo(freeBefore - 100, 2);
  await expect.poll(async () => amount(await free.innerText()), { timeout: 30_000 }).toBeCloseTo(freeBefore - 100, 1);

  await expect.poll(overviewCapital, { timeout: 30_000, intervals: [1_000, 2_000, 4_000] }).toBeCloseTo(freeBefore - 100, 1);
});
