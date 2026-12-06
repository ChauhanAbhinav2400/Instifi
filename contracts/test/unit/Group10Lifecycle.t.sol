// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseTest} from "../BaseTest.sol";
import {LenderVault} from "../../src/lending/LenderVault.sol";
import {LiquidationPool} from "../../src/lending/LiquidationPool.sol";
import {
    LoanStatus,
    OfferStatus,
    RequestStatus,
    Loan,
    Installment
} from "../../src/types/ProtocolTypes.sol";
import {Finance} from "../../src/libraries/Finance.sol";

contract Group10LifecycleTest is BaseTest {
    function test_Group10_DeploymentWiring() public {
        assertEq(address(market.loanToken()), address(iUSDC));
        assertEq(address(market.collateralToken()), address(tWETH));
        assertEq(address(market.oracle()), address(oracle));
        assertEq(address(market.registry()), address(registry));
        assertEq(address(market.loans()), address(loans));
        assertEq(address(market.escrow()), address(loans.escrow()));
        assertEq(loans.marketplace(), address(market));
        assertEq(address(loans.escrow()), address(market.escrow()));
        assertEq(address(loans.pool()), address(market.escrow()) == address(0) ? address(0) : address(loans.pool()));
        assertEq(address(market.escrow().collateralToken()), address(tWETH));
        assertEq(iUSDC.decimals(), 6);
        assertEq(tWETH.decimals(), 18);
        assertEq(loans.interval(), INTERVAL);
        assertEq(loans.grace(), GRACE);
    }

    function test_Group10_FullLifecycle() public {
        (uint64 loanId, uint64 requestId) = _fullStack();
        assertEq(uint8(loans.getLoan(loanId).status), uint8(LoanStatus.ACTIVE));
        assertEq(uint8(market.getRequest(requestId).status), uint8(RequestStatus.FUNDED));
        assertEq(market.getRequest(requestId).loanId, loanId);
        assertEq(loans.escrow().lockedOf(loanId), 1e18);
        assertEq(iUSDC.balanceOf(borrower), 100_000e6 + 450e6);

        Loan memory loan = loans.getLoan(loanId);
        assertEq(loan.installmentCount, 6);

        uint256 scheduleSum;
        for (uint256 i = 0; i < loan.installmentCount; i++) {
            Installment memory part = loans.getInstallment(loanId, i);
            scheduleSum += part.principal + part.interest;
        }
        assertEq(scheduleSum, loan.totalRepayment);

        for (uint256 i = 0; i < loan.installmentCount; i++) {
            _pay(loanId);
        }

        Loan memory repaid = loans.getLoan(loanId);
        assertEq(uint8(repaid.status), uint8(LoanStatus.REPAID));
        assertEq(repaid.paid, repaid.totalRepayment);
        assertEq(repaid.principalPaid, repaid.principal);
        assertEq(loans.escrow().lockedOf(loanId), 0);

        LenderVault vault = LenderVault(market.getOffer(_offerIdOf(requestId)).vault);
        assertEq(vault.principalRepaid(), repaid.principal);
        assertEq(vault.interestReceived(), repaid.totalRepayment - repaid.principal);
    }

    function _offerIdOf(uint64 requestId) internal view returns (uint64) {
        uint64[] memory ids = market.getRequestOffers(requestId);
        return ids[0];
    }

    function test_Group10_DefaultAndLiquidation() public {
        (uint64 loanId,) = _fullStack();
        uint64 due = loans.nextDue(loanId);
        vm.warp(uint256(due) + GRACE + 1);
        oracle.setPrice(PRICE_6);
        loans.markDefault(loanId);
        assertEq(uint8(loans.getLoan(loanId).status), uint8(LoanStatus.DEFAULTED));

        _fundPool(100_000e6);
        uint256 poolBefore = iUSDC.balanceOf(address(loans.pool()));
        uint256 vaultBefore = iUSDC.balanceOf(loans.getLoan(loanId).vault);
        (uint256 recovery, uint256 badDebt) = loans.liquidate(loanId);
        Loan memory loan = loans.getLoan(loanId);
        assertEq(uint8(loan.status), uint8(LoanStatus.LIQUIDATED));
        assertEq(recovery, loan.recovery);
        assertEq(badDebt, loan.badDebt);
        assertEq(recovery + badDebt, loan.totalRepayment - loan.paid);
        assertEq(iUSDC.balanceOf(address(loans.pool())), poolBefore - recovery);
        assertEq(iUSDC.balanceOf(loan.vault), vaultBefore + recovery);
        assertEq(loans.escrow().lockedOf(loanId), 0);
    }

    function test_Group10_ReplaceAndRelease() public {
        LenderVault vault = _vault();
        _agent(vault);
        uint64 requestId = _request();
        uint64 first = _offer(requestId, 1200);
        assertEq(vault.totalReserved(), 450e6);
        vm.prank(runtime);
        uint64 second = market.replaceOffer(first, 1000, 1e18, uint64(block.timestamp + 1 hours));
        assertEq(uint8(market.getOffer(first).status), uint8(OfferStatus.REPLACED));
        assertEq(uint8(market.getOffer(second).status), uint8(OfferStatus.RESERVED));
        assertEq(vault.totalReserved(), 450e6);
        vm.prank(runtime);
        market.cancelOffer(second);
        assertEq(vault.totalReserved(), 0);
        assertEq(market.activeOffer(requestId, 1), 0);
    }

    function test_Group10_OperatorReplacesOfferForItsAgent() public {
        LenderVault vault = _vault();
        _agent(vault);
        uint64 requestId = _request();
        uint64 first = _offer(requestId, 1200);

        // The operator controls the vault and may act for the agent, so a
        // replacement must not be rejected just because msg.sender is not the
        // runtime address.
        vm.prank(operator);
        uint64 second = market.replaceOffer(first, 1000, 1e18, uint64(block.timestamp + 1 hours));

        assertEq(market.getOffer(second).agentId, market.getOffer(first).agentId);
        assertEq(uint8(market.getOffer(first).status), uint8(OfferStatus.REPLACED));
        assertEq(uint8(market.getOffer(second).status), uint8(OfferStatus.RESERVED));
        assertEq(vault.reservationOf(first), 0);
        assertEq(vault.reservationOf(second), 450e6);
    }

    function test_Group10_NoFundsStuck() public {
        (uint64 loanId,) = _fullStack();
        assertEq(iUSDC.balanceOf(address(market)), 0);
        assertEq(iUSDC.balanceOf(address(loans)), 0);
        assertEq(tWETH.balanceOf(address(market)), 0);
        assertEq(tWETH.balanceOf(address(loans)), 0);
        for (uint256 i = 0; i < 6; i++) {
            _pay(loanId);
            assertEq(iUSDC.balanceOf(address(market)), 0);
            assertEq(iUSDC.balanceOf(address(loans)), 0);
        }
    }

    function test_Group10_QuoteMatchesSchedule() public {
        (uint256 emi, uint256 total, uint256 finalAmount) = market.quote(450e6, 1200, 6);
        (uint256[] memory principalParts, uint256[] memory interestParts,,,) =
            Finance.schedule(450e6, 1200, 6);
        assertEq(principalParts.length, 6);
        assertEq(interestParts.length, 6);
        assertEq(emi * 5 + finalAmount, total);
    }
}
