// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Installment arithmetic for fixed-rate, fixed-term loans.
/// @dev Every value is an atomic token amount. The final installment absorbs rounding.
library Finance {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant RATE_SCALE = 1e18;
    uint256 internal constant MONTHS_PER_YEAR = 12;
    uint256 internal constant MIN_PRINCIPAL = 1e6;
    uint256 internal constant MAX_PRINCIPAL = 1e15;
    uint8 internal constant MAX_INSTALLMENTS = 36;

    error Finance__InvalidPrincipal(uint256 principal);
    error Finance__InvalidApr(uint16 aprBps);
    error Finance__InvalidInstallmentCount(uint8 installmentCount);
    error Finance__NegativeAmortization(uint256 installmentIndex);
    error Finance__ScheduleMismatch(uint256 expected, uint256 actual);

    function ceilDiv(uint256 a, uint256 b) internal pure returns (uint256) {
        if (b == 0) revert Finance__InvalidInstallmentCount(0);
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    function monthlyRate(uint16 aprBps) internal pure returns (uint256) {
        return (uint256(aprBps) * RATE_SCALE) / (MONTHS_PER_YEAR * BPS);
    }

    function validate(uint256 principal, uint16 aprBps, uint8 installmentCount) internal pure {
        if (principal < MIN_PRINCIPAL || principal > MAX_PRINCIPAL) {
            revert Finance__InvalidPrincipal(principal);
        }
        if (aprBps > BPS) revert Finance__InvalidApr(aprBps);
        if (installmentCount == 0 || installmentCount > MAX_INSTALLMENTS) {
            revert Finance__InvalidInstallmentCount(installmentCount);
        }
    }

    function terms(uint256 principal, uint16 aprBps, uint8 installmentCount)
        internal
        pure
        returns (uint256 emi, uint256 total, uint256 finalAmount)
    {
        validate(principal, aprBps, installmentCount);
        uint256 r = monthlyRate(aprBps);

        if (r == 0) {
            emi = ceilDiv(principal, installmentCount);
            total = principal;
            finalAmount = principal - emi * (installmentCount - 1);
            return (emi, total, finalAmount);
        }

        uint256 f = RATE_SCALE;
        for (uint256 i = 0; i < installmentCount; i++) {
            f = (f * (RATE_SCALE + r)) / RATE_SCALE;
        }

        emi = ceilDiv(principal * r * f, RATE_SCALE * (f - RATE_SCALE));

        uint256 remaining = principal;
        for (uint256 i = 0; i + 1 < installmentCount; i++) {
            uint256 interest = ceilDiv(remaining * r, RATE_SCALE);
            if (emi <= interest) revert Finance__NegativeAmortization(i);
            remaining = remaining + interest - emi;
        }

        finalAmount = remaining + ceilDiv(remaining * r, RATE_SCALE);
        total = emi * (installmentCount - 1) + finalAmount;
    }

    function schedule(uint256 principal, uint16 aprBps, uint8 installmentCount)
        internal
        pure
        returns (
            uint256[] memory principalParts,
            uint256[] memory interestParts,
            uint256 emi,
            uint256 total,
            uint256 finalAmount
        )
    {
        (emi, total, finalAmount) = terms(principal, aprBps, installmentCount);
        principalParts = new uint256[](installmentCount);
        interestParts = new uint256[](installmentCount);

        uint256 r = monthlyRate(aprBps);
        uint256 remaining = principal;
        uint256 principalSum;
        uint256 interestSum;

        for (uint256 i = 0; i < installmentCount; i++) {
            uint256 interest = ceilDiv(remaining * r, RATE_SCALE);
            uint256 principalPart = i + 1 == installmentCount ? remaining : emi - interest;
            if (principalPart > remaining) {
                revert Finance__ScheduleMismatch(principalPart, remaining);
            }
            principalParts[i] = principalPart;
            interestParts[i] = interest;
            principalSum += principalPart;
            interestSum += interest;
            remaining -= principalPart;
        }

        if (principalSum != principal) revert Finance__ScheduleMismatch(principal, principalSum);
        if (principalSum + interestSum != total) {
            revert Finance__ScheduleMismatch(total, principalSum + interestSum);
        }
    }
}