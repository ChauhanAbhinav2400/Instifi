import { test, expect, runtimeOffers, requireLocalStack } from "./fixtures.ts";
import { createRequest } from "./flows.ts";

test("borrower cancels an open request", async ({ page, wallet }) => {
  wallet.role = "borrower";
  const requestId = await createRequest(page, { principal: "50", months: "1", maxApr: "18", maxInstallment: "60", collateral: "0.5" });
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: `Request #${requestId}` })).toBeVisible();
  await main.getByRole("button", { name: "Cancel request" }).click();
  await expect(main.getByText("CANCELLED").first()).toBeVisible({ timeout: 30_000 });
  await expect(main.getByRole("button", { name: "Cancel request" })).toHaveCount(0);
});

test("borrower rejects a lender offer", async ({ page, wallet }) => {
  requireLocalStack("needs the local reference runtime to make an offer");
  wallet.role = "borrower";
  const requestId = await createRequest(page, { principal: "60", months: "1", maxApr: "18", maxInstallment: "70", collateral: "0.5" });
  await runtimeOffers(requestId);

  await page.goto(`/marketplace/${requestId}`);
  const offer = page.getByRole("article", { name: "E2E Lender" }).first();
  await expect(offer).toContainText("RESERVED", { timeout: 30_000 });
  await offer.getByRole("button", { name: "Reject" }).click();
  await expect(offer).toContainText("REJECTED", { timeout: 30_000 });
  await expect(offer.getByRole("button", { name: "Reject" })).toHaveCount(0);
  await expect(offer.getByRole("button", { name: "Review this offer" })).toBeDisabled();
});
