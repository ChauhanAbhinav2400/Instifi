import { encodeFunctionData, parseAbi } from "viem";
import { test, expect, runtimeOffers, isAnvil, stack } from "./fixtures.ts";
import { acceptOffer, createRequest, loanCard } from "./flows.ts";
import { rpc, timeTravel } from "./wallet.ts";
import { anvilAccount, ANVIL_INDEX } from "./env.ts";

test("overdue loan: mark default, price drop, liquidate; the liquidation summary updates", async ({ page, wallet }) => {
  test.skip(!isAnvil, "time travel and the mock oracle exist only on anvil");
  wallet.role = "borrower";

  const requestId = await createRequest(page, { principal: "300", months: "3", maxApr: "18", maxInstallment: "120", collateral: "1" });
  await runtimeOffers(requestId);
  await acceptOffer(page, requestId, "E2E Lender");

  await page.goto("/loans");
  const backstop = page.locator("section").filter({ has: page.getByRole("heading", { name: "Liquidation backstop" }) });
  const term = (label: string) => backstop.locator("dt", { hasText: label }).locator("xpath=following-sibling::dd[1]");
  await expect(term("Liquidated loans")).toHaveText(/\d+/);
  const liquidatedBefore = Number(await term("Liquidated loans").innerText());

  // Skip past the first due date and the grace period on chain and in the page.
  const skip = 300 + 60 + 30;
  await timeTravel(skip);
  await page.clock.install({ time: new Date(Date.now() + skip * 1000) });
  await page.goto("/loans");
  const card = loanCard(page, requestId);
  await expect(card).toContainText("Payment window closed");
  await card.getByRole("button", { name: "Mark loan default" }).click();
  await expect(card).toContainText("DEFAULTED", { timeout: 30_000 });

  // The local FixedPriceOracle is a mock: drop ETH to 200 USD so recovery is short.
  const oracle = stack().contracts!.PriceOracle as `0x${string}`;
  await rpc("eth_sendTransaction", [
    {
      from: anvilAccount(ANVIL_INDEX.keeper).address,
      to: oracle,
      data: encodeFunctionData({ abi: parseAbi(["function setPrice(uint256)"]), functionName: "setPrice", args: [200_000_000n] }),
    },
  ]);

  await card.getByRole("button", { name: "Liquidate collateral" }).click();
  await expect(card).toContainText("LIQUIDATED", { timeout: 30_000 });
  await expect(term("Liquidated loans")).toHaveText(String(liquidatedBefore + 1), { timeout: 30_000 });
  await expect(term("Total bad debt")).not.toHaveText(/^0 iUSDC$/);
});
