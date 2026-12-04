// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";
import { Finance } from "../../src/libraries/Finance.sol";

/// @title FinanceFuzzTest
/// @notice Fuzzes the shared installment math over the full documented input domain.
contract FinanceFuzzTest is Test {
    uint256 internal constant MIN_PRINCIPAL = 1e6;
    uint256 internal constant MAX_PRINCIPAL = 1e15;
    uint256 internal constant MAX_APR_BPS = 10_000;
    uint8 internal constant MAX_INSTALLMENTS = 36;

    /// @notice Terms must always conserve the principal, agree with the installment formula and
    ///         never produce a non-positive final installment.
    function testFuzz_terms_conservation(uint256 principalSeed, uint16 aprSeed, uint8 countSeed)
        public
    {
        uint256 principal = bound(principalSeed, MIN_PRINCIPAL, MAX_PRINCIPAL);
        uint16 aprBps = uint16(bound(aprSeed, 0, MAX_APR_BPS));
        uint8 count = uint8(bound(countSeed, 1, MAX_INSTALLMENTS));

        (uint256 emi, uint256 total, uint256 finalAmount) = Finance.terms(principal, aprBps, count);

        assertGt(emi, 0, "terms: emi must be positive");
        assertGt(finalAmount, 0, "terms: finalAmount must be positive");
        assertGe(total, principal, "terms: total below principal");
        assertEq(emi * (count - 1) + finalAmount, total, "terms: total != emi*(n-1)+final");
    }

    /// @notice The schedule must sum to the principal and to the total, and every accepted input
    ///         must be positively amortizing.
    function testFuzz_schedule_conservation(uint256 principalSeed, uint16 aprSeed, uint8 countSeed)
        public
    {
        uint256 principal = bound(principalSeed, MIN_PRINCIPAL, MAX_PRINCIPAL);
        uint16 aprBps = uint16(bound(aprSeed, 0, MAX_APR_BPS));
        uint8 count = uint8(bound(countSeed, 1, MAX_INSTALLMENTS));

        (
            uint256[] memory principalParts,
            uint256[] memory interestParts,
            uint256 emi,
            uint256 total,
            uint256 finalAmount
        ) = Finance.schedule(principal, aprBps, count);

        assertEq(principalParts.length, count, "schedule: wrong length");
        assertEq(interestParts.length, count, "schedule: wrong length");
        assertGt(finalAmount, 0, "schedule: finalAmount must be positive");

        uint256 remaining = principal;
        uint256 principalSum;
        uint256 interestSum;

        for (uint256 i = 0; i < count; i++) {
            assertGt(principalParts[i], 0, "schedule: zero principal part");
            assertLe(principalParts[i], remaining, "schedule: principal part exceeds remaining");

            if (i + 1 < count) {
                assertEq(
                    principalParts[i] + interestParts[i],
                    emi,
                    "schedule: non-final installment != emi"
                );
                // No negative amortization: interest never consumes the whole installment.
                assertLt(interestParts[i], emi, "schedule: negative amortization");
            }

            principalSum += principalParts[i];
            interestSum += interestParts[i];
            remaining -= principalParts[i];
        }

        assertEq(remaining, 0, "schedule: principal not exhausted");
        assertEq(principalSum, principal, "schedule: principal sum != principal");
        assertEq(principalSum + interestSum, total, "schedule: installment sum != total");
        assertEq(
            principalParts[count - 1] + interestParts[count - 1],
            finalAmount,
            "schedule: final installment != finalAmount"
        );
    }
}
