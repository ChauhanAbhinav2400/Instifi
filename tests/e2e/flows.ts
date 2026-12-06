import type { Page } from "@playwright/test";
import { expect } from "./fixtures.ts";

export type RequestTerms = {
  principal: string;
  months: string;
  maxApr: string;
  maxInstallment: string;
  collateral: string;
};

/** Publishes a financing request through the dialog and returns its id. */
export async function createRequest(page: Page, terms: RequestTerms): Promise<string> {
  await page.goto("/marketplace");
  await page.getByRole("button", { name: "New financing request" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New financing request" });
  await dialog.getByRole("textbox", { name: /^Principal/ }).fill(terms.principal);
  await dialog.getByRole("textbox", { name: /^Term \(months\)/ }).fill(terms.months);
  await dialog.getByRole("textbox", { name: /^Maximum APR/ }).fill(terms.maxApr);
  await dialog.getByRole("textbox", { name: /^Maximum installment/ }).fill(terms.maxInstallment);
  await dialog.getByRole("textbox", { name: /^Maximum collateral/ }).fill(terms.collateral);
  await dialog.getByRole("button", { name: /create request/i }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  await page.waitForURL(/\/marketplace\/\d+/, { timeout: 30_000 });
  return /\/marketplace\/(\d+)/.exec(page.url())![1];
}

/** Accepts the named lender's first executable offer on a request; returns the loan card. */
export async function acceptOffer(page: Page, requestId: string, lender: string) {
  await page.goto(`/marketplace/${requestId}`);
  const offer = page.getByRole("article", { name: lender }).first();
  await expect(offer).toBeVisible({ timeout: 30_000 });
  await offer.getByRole("button", { name: "Review this offer" }).click();
  const dialog = page.getByRole("dialog", { name: "Review offer" });
  await dialog.getByRole("button", { name: "Accept offer" }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
}

/** The loan card for a request on /loans. */
export function loanCard(page: Page, requestId: string) {
  return page.getByRole("main").locator("article").filter({ hasText: new RegExp(`request #${requestId}\\b`) });
}
