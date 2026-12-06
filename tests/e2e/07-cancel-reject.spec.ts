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
  // A rejected offer leaves the live list and moves under "Show history".
  const main = page.getByRole("main");
  const history = main.getByRole("button", { name: /Show history \(\d+\)/ });
  await expect(history).toBeVisible({ timeout: 30_000 });
  await history.click();
  const rejected = page.getByRole("article", { name: "E2E Lender" }).filter({ hasText: "REJECTED" }).first();
  await expect(rejected).toBeVisible();
  await expect(rejected.getByRole("button", { name: "Reject" })).toHaveCount(0);
  await expect(rejected.getByRole("button", { name: "Review this offer" })).toBeDisabled();
});
