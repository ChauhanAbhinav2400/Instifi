import { test, expect, runtimeOffers, requireLocalStack } from "./fixtures.ts";
import { createRequest } from "./flows.ts";

test("borrower publishes a request, the runtime offers, and the offer shows on the marketplace", async ({ page, wallet }) => {
  requireLocalStack("needs the local reference runtime to make an offer");
  wallet.role = "borrower";

  const requestId = await createRequest(page, { principal: "300", months: "3", maxApr: "18", maxInstallment: "120", collateral: "1" });

  await runtimeOffers(requestId);

  await page.goto(`/marketplace/${requestId}`);
  const offers = page.getByRole("main").locator("article, li").filter({ hasText: "E2E Lender" });
  await expect(offers.first()).toBeVisible({ timeout: 30_000 });
});
