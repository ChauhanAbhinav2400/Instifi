import { test } from "node:test";
import assert from "node:assert/strict";
import { loanToValuePercent } from "../apps/web/src/features/loans/ltv.ts";

const base = { loanDecimals: 6, collateralDecimals: 18, priceDecimals: 8 };

test("LTV converts collateral value into loan-asset units", () => {
  // 430.97 iUSDC owed against 0.7838 tWETH at $3,000 ($2,351.40 of collateral).
  const ltv = loanToValuePercent({
    ...base,
    obligation: "430970000",
    collateral: "783800000000000000",
    price: "300000000000",
  });
  assert.ok(ltv !== null);
  assert.equal(ltv, 18.32);
});

test("LTV is null without a usable price or collateral", () => {
  assert.equal(loanToValuePercent({ ...base, obligation: "1", collateral: "1", price: "0" }), null);
  assert.equal(loanToValuePercent({ ...base, obligation: "1", collateral: "0", price: "1" }), null);
  assert.equal(loanToValuePercent({ ...base, obligation: "x", collateral: "1", price: "1" }), null);
});

test("an underwater loan reads above 100%", () => {
  const ltv = loanToValuePercent({
    ...base,
    obligation: "2000000000",
    collateral: "500000000000000000",
    price: "300000000000",
  });
  assert.equal(ltv, 133.33);
});
