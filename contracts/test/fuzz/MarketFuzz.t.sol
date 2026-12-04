// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { BaseTest } from "../BaseTest.sol";
import { LenderVault } from "../../src/lending/LenderVault.sol";
import { Offer, OfferStatus } from "../../src/types/ProtocolTypes.sol";

/// @title MarketFuzzTest
/// @notice Fuzzes offer APR and collateral around the borrower's documented request limits and
///         asserts that submitOffer either reverts or lands inside those exact bounds.
contract MarketFuzzTest is BaseTest {
    uint256 internal constant PRINCIPAL = 450e6;
    uint8 internal constant MONTHS = 6;
    uint16 internal constant REQUEST_MAX_APR_BPS = 2200;
    uint256 internal constant REQUEST_MAX_MONTHLY = 78e6;
    uint256 internal constant REQUEST_MAX_COLLATERAL = 0.22e18;

    LenderVault internal vault;
    uint64 internal agentId;
    uint64 internal requestId;

    function setUp() public override {
        super.setUp();

        vault = _vault();
        agentId = _agent(vault);

        vm.prank(borrower);
        requestId = market.createRequest(
            PRINCIPAL,
            MONTHS,
            REQUEST_MAX_APR_BPS,
            REQUEST_MAX_MONTHLY,
            REQUEST_MAX_COLLATERAL,
            uint64(block.timestamp + 1 days)
        );
    }

    function testFuzz_submitOffer_bounds(uint16 aprSeed, uint256 collateralSeed) public {
        // Deliberately allow APR above the request cap to exercise the reject branch.
        uint16 aprBps = uint16(bound(aprSeed, 0, 3000));

        bool aprAccepted = aprBps <= REQUEST_MAX_APR_BPS;
        uint256 emi;
        uint256 total;
        uint256 finalAmount;
        if (aprAccepted) {
            (emi, total, finalAmount) = market.quote(PRINCIPAL, aprBps, MONTHS);
        }

        uint256 collateralAmount;
        if (aprAccepted) {
            // 0% .. 150% of the minimum collateral: probes zero, the LTV edge and the request cap.
            uint256 multiplier = bound(collateralSeed, 0, 15_000);
            collateralAmount = (_minimumCollateral(total) * multiplier) / 10_000;
        } else {
            collateralAmount = bound(collateralSeed, 0, REQUEST_MAX_COLLATERAL + 0.1e18);
        }

        bool expected = aprAccepted && emi <= REQUEST_MAX_MONTHLY
            && finalAmount <= REQUEST_MAX_MONTHLY && collateralAmount > 0
            && collateralAmount <= REQUEST_MAX_COLLATERAL
            && total * 10_000 <= oracle.value(collateralAmount) * market.maxLtvBps();

        uint256 reservedBefore = vault.totalReserved();

        vm.prank(runtime);
        try market.submitOffer(
            requestId, aprBps, collateralAmount, uint64(block.timestamp + 1 hours)
        ) returns (
            uint64 offerId
        ) {
            assertTrue(expected, "accepted an offer outside the documented bounds");

            Offer memory offer = market.getOffer(offerId);
            assertEq(uint8(offer.status), uint8(OfferStatus.RESERVED), "offer not reserved");
            assertEq(offer.aprBps, aprBps, "accepted APR differs from fuzzed APR");
            assertEq(
                offer.collateralAmountRequired,
                collateralAmount,
                "accepted collateral differs from fuzzed collateral"
            );
            assertEq(offer.emiAmount, emi, "accepted EMI differs from quote");
            assertEq(offer.totalRepayment, total, "accepted total differs from quote");
            assertEq(market.activeOffer(requestId, agentId), offerId, "active offer not tracked");
            assertEq(
                vault.totalReserved(),
                reservedBefore + PRINCIPAL,
                "reservation does not equal request principal"
            );
        } catch {
            assertFalse(expected, "rejected an offer inside the documented bounds");
            assertEq(vault.totalReserved(), reservedBefore, "reverted offer changed reservations");
            assertEq(
                market.activeOffer(requestId, agentId), 0, "reverted offer changed activeOffer"
            );
        }
    }

    /// @dev Smallest tWETH collateral satisfying `total * 10_000 <= value(collateral) * 8_000`.
    function _minimumCollateral(uint256 total) internal pure returns (uint256) {
        uint256 requiredValue = (total * 10_000 + 8_000 - 1) / 8_000;
        return (requiredValue * 1e18 + PRICE_6 - 1) / PRICE_6;
    }
}
