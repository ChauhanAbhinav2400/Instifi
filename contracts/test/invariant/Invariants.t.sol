// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { BaseTest } from "../BaseTest.sol";
import { Handlers } from "./Handlers.sol";
import { LenderVault } from "../../src/lending/LenderVault.sol";
import { Loan } from "../../src/types/ProtocolTypes.sol";

/// @title InvariantsTest
/// @notice Stateful invariant suite for the InstiFi lending stack.
/// @dev CI runs 200 sequences with a depth of 250 calls (50,000 handler calls, the plan's
///      acceptance target). To run deeper locally:
///        forge test --match-contract Invariant --invariant-depth 500
///      and raise runs by editing the forge-config comment below.
///      Handler reverts are tolerated (fail_on_revert = false) because every handler action returns
///      early when inapplicable; a revert therefore only removes one fuzz step, it never hides a
///      partial state transition.
///
/// forge-config: default.invariant.runs = 200
/// forge-config: default.invariant.depth = 250
/// forge-config: default.invariant.fail_on_revert = false
contract InvariantsTest is BaseTest {
    LenderVault internal vault;
    Handlers internal handler;
    uint64 internal agentId;

    function setUp() public override {
        super.setUp();

        vault = _vault();
        agentId = _agent(vault);

        // Deep actor balances so long fuzz sequences can accept, collateralise and repay loans.
        iUSDC.mint(borrower, 10_000_000e6);
        tWETH.mint(borrower, 1_000_000e18);

        handler = new Handlers(
            address(iUSDC),
            address(tWETH),
            address(oracle),
            address(vault),
            address(market),
            address(loans),
            address(escrow),
            operator,
            runtime,
            borrower,
            agentId
        );

        targetContract(address(handler));
        excludeSender(address(handler));
        excludeSender(address(this));
    }

    /// @notice INV-F03: the vault balance is exactly the token flow implied by its accounting.
    function invariant_INV_F03_vaultSolvency() public view {
        uint256 inflows = vault.totalDeposited() + vault.principalRepaid()
            + vault.interestReceived() + vault.principalRecovered() + vault.interestRecovered();
        uint256 outflows = vault.totalWithdrawn() + vault.totalDisbursed();
        assertGe(inflows, outflows, "INV-F03: outflows exceed inflows");
        assertEq(
            iUSDC.balanceOf(address(vault)),
            inflows - outflows,
            "INV-F03: vault balance does not match accounting"
        );
    }

    /// @notice INV-F04: totalReserved equals the sum of the per-offer reservations.
    function invariant_INV_F04_reservationAtomicity() public view {
        uint256 sum;
        uint64 offerCount = market.offerCount();
        for (uint64 offerId = 1; offerId <= offerCount; offerId++) {
            sum += vault.reservationOf(offerId);
        }

        assertEq(vault.totalReserved(), sum, "INV-F04: totalReserved != sum of live reservations");
        assertEq(
            vault.totalReserved(),
            handler.ghostTotalReserved(),
            "INV-F04: totalReserved != handler ghost reservations"
        );
    }

    /// @notice INV-F10: neither the marketplace nor the loan manager may custody tokens.
    function invariant_INV_F10_noFundsStuck() public view {
        assertEq(iUSDC.balanceOf(address(market)), 0, "INV-F10: marketplace holds iUSDC");
        assertEq(tWETH.balanceOf(address(market)), 0, "INV-F10: marketplace holds tWETH");
        assertEq(iUSDC.balanceOf(address(loans)), 0, "INV-F10: loan manager holds iUSDC");
        assertEq(tWETH.balanceOf(address(loans)), 0, "INV-F10: loan manager holds tWETH");
    }

    /// @notice Escrow custody: the tWETH balance is exactly the sum of open locks.
    function invariant_escrowCustody() public view {
        uint256 locked;
        uint64 loanCount = loans.loanCount();
        for (uint64 loanId = 1; loanId <= loanCount; loanId++) {
            locked += escrow.lockedOf(loanId);
        }

        assertEq(tWETH.balanceOf(address(escrow)), locked, "escrow balance != sum of open locks");
        assertEq(locked, handler.ghostOpenLocks(), "escrow locks != handler ghost locks");
    }

    /// @notice INV-F01/F02: no loan can pay more principal or more total than it booked.
    function invariant_INV_F01_F02_loanConservation() public view {
        uint64 loanCount = loans.loanCount();
        for (uint64 loanId = 1; loanId <= loanCount; loanId++) {
            Loan memory loan = loans.getLoan(loanId);
            assertLe(loan.principalPaid, loan.principal, "INV-F01: principalPaid > principal");
            assertLe(loan.paid, loan.totalRepayment, "INV-F02: paid > totalRepayment");
            assertEq(
                loan.paid,
                loan.principalPaid + loan.interestPaid,
                "INV-F01/F02: paid != principalPaid + interestPaid"
            );
        }
    }

    /// @notice Handler ghost counters must track the vault's own counters one-for-one.
    function invariant_ghostCountersMatchVault() public view {
        assertEq(
            vault.totalDeposited(), handler.ghostTotalDeposited(), "ghost deposit counter drift"
        );
        assertEq(
            vault.totalWithdrawn(), handler.ghostTotalWithdrawn(), "ghost withdrawal counter drift"
        );
        assertEq(
            vault.totalDisbursed(),
            handler.ghostTotalDisbursed(),
            "ghost disbursement counter drift"
        );
        assertEq(
            vault.principalRepaid(), handler.ghostPrincipalPaid(), "ghost principal-paid drift"
        );
        assertEq(
            vault.interestReceived(), handler.ghostInterestPaid(), "ghost interest-received drift"
        );
    }
}
