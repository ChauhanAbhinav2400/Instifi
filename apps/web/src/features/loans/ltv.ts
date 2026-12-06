/**
 * Loan-to-value as a percentage, for display only (liquidation is decided
 * on-chain).
 *
 * Every amount arrives in its own atomic units: the obligation in loan-asset
 * decimals (iUSDC, 6), the collateral in collateral decimals (tWETH, 18) and
 * the oracle price in its feed decimals (Chainlink, 8). The collateral value is
 * converted into loan-asset units before dividing; comparing a 6-decimal debt
 * with an 18-decimal value rounds every ratio to 0%. The loan asset is treated
 * as one dollar.
 */
export function loanToValuePercent(input: {
  obligation: string;
  loanDecimals: number;
  collateral: string;
  collateralDecimals: number;
  price: string;
  priceDecimals: number;
}): number | null {
  try {
    const obligation = BigInt(input.obligation);
    const collateral = BigInt(input.collateral);
    const price = BigInt(input.price);
    if (price <= 0n || collateral <= 0n || obligation < 0n) return null;
    const value =
      (collateral * price * 10n ** BigInt(input.loanDecimals)) /
      10n ** BigInt(input.collateralDecimals + input.priceDecimals);
    if (value <= 0n) return null;
    // Basis points keep two decimals of precision through integer math.
    return Number((obligation * 10_000n) / value) / 100;
  } catch {
    return null;
  }
}
