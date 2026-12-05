// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseTest} from "../BaseTest.sol";
import {Loan, LoanStatus} from "../../src/types/ProtocolTypes.sol";

/**
 * Evidence for the undercollateral path: an ACTIVE loan that is still paying on
 * time is liquidated because the price dropped, not because a payment was
 * missed. The default path lives in Group10Lifecycle.
 */
contract UndercollateralLiquidationTest is BaseTest {
    function test_undercollateral_liquidation_of_active_loan() public {
        (uint64 loanId,) = _fullStack();
        Loan memory before = loans.getLoan(loanId);
        uint256 obligation = before.totalRepayment - before.paid;

        uint256 healthyValue = oracle.value(1e18);
        assertLe(obligation * 10_000, healthyValue * 8_500, "loan must start above the threshold");

        // A 1 WETH collateral at $3,000 is worth 3,000 iUSDC; a $500 price leaves
        // the loan at ~90% LTV, past the 85% liquidation threshold.
        oracle.setPrice(500e6);
        uint256 collateralValue = oracle.value(1e18);
        assertGt(obligation * 10_000, collateralValue * 8_500, "loan must be undercollateralized");

        uint256 proceeds = (collateralValue * 9_000) / 10_000; // 10% pool haircut
        uint256 expectedRecovery = proceeds < obligation ? proceeds : obligation;
        uint256 expectedBadDebt = obligation - expectedRecovery;
        uint256 vaultBefore = iUSDC.balanceOf(before.vault);

        // Permissionless: any keeper, not the borrower or the operator.
        vm.prank(keeper);
        (uint256 recovery, uint256 badDebt) = loans.liquidate(loanId);

        Loan memory afterLoan = loans.getLoan(loanId);
        assertEq(uint8(afterLoan.status), uint8(LoanStatus.LIQUIDATED));
        assertEq(recovery, expectedRecovery);
        assertEq(badDebt, expectedBadDebt);
        assertEq(afterLoan.recovery, recovery);
        assertEq(afterLoan.badDebt, badDebt);
        assertEq(iUSDC.balanceOf(before.vault), vaultBefore + recovery);
        assertEq(escrow.lockedOf(loanId), 0, "collateral must leave escrow");
        assertEq(tWETH.balanceOf(address(pool)), 1e18, "collateral must reach the pool");
    }

    function test_healthy_loan_cannot_be_liquidated_early() public {
        (uint64 loanId,) = _fullStack();
        vm.prank(keeper);
        vm.expectRevert();
        loans.liquidate(loanId);
    }
}
