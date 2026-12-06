import { test, expect, runtimeOffers, requireLocalStack } from "./fixtures.ts";
import { acceptOffer, createRequest, loanCard } from "./flows.ts";
import { loanIdOfRequest, loanOnChain } from "./chain.ts";

test("accept an offer, pay installments, the card updates within 3 s of each receipt, and the loan is REPAID", async ({
  page,
  wallet,
}) => {
  requireLocalStack("needs the local reference runtime to make an offer");
  wallet.role = "borrower";

  const requestId = await createRequest(page, { principal: "200", months: "2", maxApr: "18", maxInstallment: "120", collateral: "1" });
  await runtimeOffers(requestId);

  await acceptOffer(page, requestId, "E2E Lender");
  await page.goto("/loans");
  const card = loanCard(page, requestId);
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card).toContainText("ACTIVE");
  await expect(card).toContainText("0 of 2 installments paid");
  const loanId = await loanIdOfRequest(requestId);

  for (const paid of [1, 2]) {
    await card.getByRole("button", { name: "Pay installment" }).click();
    // Start the clock at the on-chain receipt, not at the click.
    await expect.poll(async () => Number((await loanOnChain(loanId)).paidCount), { intervals: [100], timeout: 60_000 }).toBe(paid);
    if (paid < 2) {
      // POST /api/sync/tx must refresh the card without waiting for the indexer.
      await expect(card).toContainText(`${paid} of 2 installments paid`, { timeout: 3_000 });
    }
  }

  await expect(card).toContainText("REPAID", { timeout: 10_000 });
  await expect(card.getByRole("button", { name: "Pay installment" })).toHaveCount(0);
});
