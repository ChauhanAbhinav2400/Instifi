// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import { Test } from "forge-std/Test.sol";
import { MockToken } from "../mocks/MockToken.sol";
import { FixedPriceOracle } from "../mocks/FixedPriceOracle.sol";
import { LenderVault } from "../../src/lending/LenderVault.sol";
import { CreditMarketplace } from "../../src/market/CreditMarketplace.sol";
import { InstallmentLoan } from "../../src/lending/InstallmentLoan.sol";
import { CollateralEscrow } from "../../src/lending/CollateralEscrow.sol";
import {
    Request,
    Offer,
    Loan,
    Installment,
    RequestStatus,
    OfferStatus,
    LoanStatus
} from "../../src/types/ProtocolTypes.sol";

/// @title Handlers
/// @notice Stateful invariant handler for the InstiFi lending stack.
/// @dev Every action is bound() and routed through vm.prank so the fuzzer can call the handler
///      from an arbitrary sender. Actions return early only when the precondition is genuinely
///      inapplicable (no live object, insufficient liquidity, no eligible collateral).
///      Ghost counters mirror the vault accounting so INV-F03/F04 can be checked from both the
///      protocol side and the action side.
contract Handlers is Test {
    uint256 internal constant MIN_PRINCIPAL = 1e6;
    uint256 internal constant MAX_REQUEST_PRINCIPAL = 100_000e6;
    uint64 internal constant MIN_REQUEST_DURATION = 5 minutes;
    uint64 internal constant MAX_REQUEST_DURATION = 7 days;
    uint64 internal constant OFFER_DURATION = 1 hours;

    MockToken internal immutable iUSDC;
    MockToken internal immutable tWETH;
    FixedPriceOracle internal immutable oracle;
    LenderVault internal immutable vault;
    CreditMarketplace internal immutable market;
    InstallmentLoan internal immutable loans;
    CollateralEscrow internal immutable escrow;

    address internal immutable operator;
    address internal immutable runtime;
    address internal immutable borrower;
    uint64 internal immutable agentId;

    /// @notice Ghost mirror of LenderVault.totalDeposited.
    uint256 public ghostTotalDeposited;
    /// @notice Ghost mirror of LenderVault.totalWithdrawn.
    uint256 public ghostTotalWithdrawn;
    /// @notice Ghost sum of reservations created through this handler.
    uint256 public ghostTotalReserved;
    /// @notice Ghost mirror of LenderVault.totalDisbursed.
    uint256 public ghostTotalDisbursed;
    /// @notice Ghost sum of installments' principal parts paid through this handler.
    uint256 public ghostPrincipalPaid;
    /// @notice Ghost sum of installments' interest parts paid through this handler.
    uint256 public ghostInterestPaid;
    /// @notice Ghost sum of collateral currently locked in the escrow.
    uint256 public ghostOpenLocks;

    uint64[] internal _openRequests;
    uint64[] internal _liveOffers;
    uint64[] internal _activeLoans;

    constructor(
        address iUSDC_,
        address tWETH_,
        address oracle_,
        address vault_,
        address market_,
        address loans_,
        address escrow_,
        address operator_,
        address runtime_,
        address borrower_,
        uint64 agentId_
    ) {
        iUSDC = MockToken(iUSDC_);
        tWETH = MockToken(tWETH_);
        oracle = FixedPriceOracle(oracle_);
        vault = LenderVault(vault_);
        market = CreditMarketplace(market_);
        loans = InstallmentLoan(loans_);
        escrow = CollateralEscrow(escrow_);

        operator = operator_;
        runtime = runtime_;
        borrower = borrower_;
        agentId = agentId_;

        // Adopt any accounting that was seeded before the handler was deployed (for example the
        // initial operator deposit made by the test harness) so the ghosts mirror the vault from
        // block zero of the invariant campaign.
        ghostTotalDeposited = vault.totalDeposited();
        ghostTotalWithdrawn = vault.totalWithdrawn();
        ghostTotalReserved = vault.totalReserved();
        ghostTotalDisbursed = vault.totalDisbursed();
        ghostPrincipalPaid = vault.principalRepaid();
        ghostInterestPaid = vault.interestReceived();

        uint64 initialLoanCount = loans.loanCount();
        for (uint64 loanId = 1; loanId <= initialLoanCount; loanId++) {
            ghostOpenLocks += escrow.lockedOf(loanId);
        }
    }

    // ---------------------------------------------------------------------
    // Vault actions
    // ---------------------------------------------------------------------

    function deposit(uint256 amountSeed) external {
        uint256 balance = iUSDC.balanceOf(operator);
        if (balance == 0) return;
        uint256 amount = bound(amountSeed, 1, balance);

        vm.prank(operator);
        vault.deposit(amount);
        ghostTotalDeposited += amount;
    }

    function withdrawFreeLiquidity(uint256 amountSeed) external {
        uint256 free = vault.availableLiquidity();
        if (free == 0) return;
        uint256 amount = bound(amountSeed, 1, free);

        vm.prank(operator);
        vault.withdrawFreeLiquidity(amount);
        ghostTotalWithdrawn += amount;
    }

    // ---------------------------------------------------------------------
    // Marketplace actions
    // ---------------------------------------------------------------------

    function createRequest(
        uint256 principalSeed,
        uint8 durationMonthsSeed,
        uint16 maxAprSeed,
        uint256 maxMonthlyPaymentSeed,
        uint256 maxCollateralSeed,
        uint256 expirySeed
    ) external {
        uint256 principal = bound(principalSeed, MIN_PRINCIPAL, MAX_REQUEST_PRINCIPAL);
        uint8 durationMonths = uint8(bound(durationMonthsSeed, 1, 36));
        uint16 maxAprBps = uint16(bound(maxAprSeed, 0, 10_000));
        uint256 maxMonthlyPayment = bound(maxMonthlyPaymentSeed, 1, 2e18);
        uint256 maxCollateral = bound(maxCollateralSeed, 1, 1e24);
        uint64 expiresAt =
            uint64(block.timestamp + bound(expirySeed, MIN_REQUEST_DURATION, MAX_REQUEST_DURATION));

        vm.prank(borrower);
        uint64 requestId = market.createRequest(
            principal, durationMonths, maxAprBps, maxMonthlyPayment, maxCollateral, expiresAt
        );
        _openRequests.push(requestId);
    }

    function submitOffer(uint256 requestSeed, uint16 aprSeed, uint256 collateralSeed) external {
        uint256 len = _openRequests.length;
        if (len == 0) return;
        uint256 index = bound(requestSeed, 0, len - 1);
        uint64 requestId = _openRequests[index];
        Request memory request = market.getRequest(requestId);
        if (request.status != RequestStatus.OPEN || block.timestamp >= request.expiresAt) {
            _remove(_openRequests, index);
            return;
        }

        if (vault.availableLiquidity() < request.principal) return;
        if (market.activeOffer(requestId, agentId) != 0) return;

        uint16 aprBps = uint16(bound(aprSeed, 0, request.maxAprBps));
        (uint256 emi, uint256 total, uint256 finalAmount) = _quote(request, aprBps);
        if (emi == 0 || emi > request.maxMonthlyPayment || finalAmount > request.maxMonthlyPayment)
        {
            return;
        }

        uint256 minimum = _minimumCollateral(total, oracle.price(), market.maxLtvBps());
        if (minimum == 0 || minimum > request.maxCollateralAmount) return;
        uint256 collateralAmount = bound(collateralSeed, minimum, request.maxCollateralAmount);

        vm.prank(runtime);
        uint64 offerId = market.submitOffer(
            requestId, aprBps, collateralAmount, _offerExpiry(request.expiresAt)
        );
        _liveOffers.push(offerId);
        ghostTotalReserved += request.principal;
    }

    function replaceOffer(uint256 offerSeed, uint16 aprSeed, uint256 collateralSeed) external {
        uint256 len = _liveOffers.length;
        if (len == 0) return;
        uint256 index = bound(offerSeed, 0, len - 1);
        uint64 offerId = _liveOffers[index];
        Offer memory previous = market.getOffer(offerId);
        if (previous.status != OfferStatus.RESERVED) {
            _remove(_liveOffers, index);
            return;
        }

        Request memory request = market.getRequest(previous.requestId);
        if (request.status != RequestStatus.OPEN || block.timestamp >= request.expiresAt) return;

        uint16 aprBps = uint16(bound(aprSeed, 0, request.maxAprBps));
        (uint256 emi, uint256 total, uint256 finalAmount) = _quote(request, aprBps);
        if (emi == 0 || emi > request.maxMonthlyPayment || finalAmount > request.maxMonthlyPayment)
        {
            return;
        }

        uint256 minimum = _minimumCollateral(total, oracle.price(), market.maxLtvBps());
        if (minimum == 0 || minimum > request.maxCollateralAmount) return;
        uint256 collateralAmount = bound(collateralSeed, minimum, request.maxCollateralAmount);

        // A replacement releases the old reservation before reserving the same principal again.
        if (vault.availableLiquidity() + vault.reservationOf(offerId) < request.principal) return;

        vm.prank(runtime);
        uint64 replacement =
            market.replaceOffer(offerId, aprBps, collateralAmount, _offerExpiry(request.expiresAt));
        // The old reservation is released and the identical principal is reserved again in the
        // same transaction, so the ghost total is unchanged.
        _liveOffers[index] = replacement;
    }

    function cancelOffer(uint256 offerSeed) external {
        uint256 len = _liveOffers.length;
        if (len == 0) return;
        uint256 index = bound(offerSeed, 0, len - 1);
        uint64 offerId = _liveOffers[index];
        Offer memory offer = market.getOffer(offerId);
        if (offer.status != OfferStatus.RESERVED) {
            _remove(_liveOffers, index);
            return;
        }

        uint256 reserved = vault.reservationOf(offerId);
        vm.prank(runtime);
        market.cancelOffer(offerId);
        ghostTotalReserved -= reserved;
        _remove(_liveOffers, index);
    }

    function acceptOffer(uint256 offerSeed) external {
        uint256 len = _liveOffers.length;
        if (len == 0) return;
        uint256 index = bound(offerSeed, 0, len - 1);
        uint64 offerId = _liveOffers[index];
        Offer memory offer = market.getOffer(offerId);
        if (offer.status != OfferStatus.RESERVED) {
            _remove(_liveOffers, index);
            return;
        }

        Request memory request = market.getRequest(offer.requestId);
        if (request.status != RequestStatus.OPEN || block.timestamp >= request.expiresAt) return;
        if (block.timestamp >= offer.expiresAt) return;
        if (tWETH.balanceOf(borrower) < offer.collateralAmountRequired) return;

        uint256 reserved = vault.reservationOf(offerId);
        vm.prank(borrower);
        uint64 loanId = market.acceptOffer(offerId);

        ghostTotalReserved -= reserved;
        ghostTotalDisbursed += reserved;
        ghostOpenLocks += offer.collateralAmountRequired;
        _remove(_liveOffers, index);
        _removeRequest(offer.requestId);
        _activeLoans.push(loanId);
    }

    // ---------------------------------------------------------------------
    // Loan actions
    // ---------------------------------------------------------------------

    function payInstallment(uint256 loanSeed) external {
        uint256 len = _activeLoans.length;
        if (len == 0) return;
        uint256 index = bound(loanSeed, 0, len - 1);
        uint64 loanId = _activeLoans[index];
        Loan memory loan = loans.getLoan(loanId);
        if (loan.status != LoanStatus.ACTIVE || loan.paidCount >= loan.installmentCount) {
            _remove(_activeLoans, index);
            return;
        }

        Installment memory installment = loans.getInstallment(loanId, loan.paidCount);
        uint256 amount = installment.principal + installment.interest;
        if (iUSDC.balanceOf(borrower) < amount) return;

        vm.prank(borrower);
        loans.payInstallment(loanId);

        ghostPrincipalPaid += installment.principal;
        ghostInterestPaid += installment.interest;
        if (loan.paidCount + 1 == loan.installmentCount) {
            ghostOpenLocks -= loan.collateralAmount;
            _remove(_activeLoans, index);
        }
    }

    // ---------------------------------------------------------------------
    // Internal helpers
    // ---------------------------------------------------------------------

    /// @dev Quotes the request terms; zero values mean the term set is not bookable by Finance.
    function _quote(Request memory request, uint16 aprBps)
        internal
        view
        returns (uint256 emi, uint256 total, uint256 finalAmount)
    {
        try market.quote(request.principal, aprBps, uint8(request.durationMonths)) returns (
            uint256 emi_, uint256 total_, uint256 finalAmount_
        ) {
            return (emi_, total_, finalAmount_);
        } catch {
            return (0, 0, 0);
        }
    }

    /// @dev Offer expiry cannot outlive the request it prices.
    function _offerExpiry(uint64 requestExpiresAt) internal view returns (uint64) {
        uint64 offerExpiresAt = uint64(block.timestamp + OFFER_DURATION);
        return offerExpiresAt < requestExpiresAt ? offerExpiresAt : requestExpiresAt;
    }

    /// @dev Minimum tWETH collateral that satisfies `total * BPS <= value(collateral) * maxLtv`.
    ///      `value()` truncates, so the collateral is rounded up in value units first.
    function _minimumCollateral(uint256 total, uint256 price, uint256 maxLtvBps)
        internal
        pure
        returns (uint256)
    {
        if (maxLtvBps == 0 || price == 0) return type(uint256).max;
        uint256 requiredValue = (total * 10_000 + maxLtvBps - 1) / maxLtvBps;
        return (requiredValue * 1e18 + price - 1) / price;
    }

    function _removeRequest(uint64 requestId) private {
        uint256 len = _openRequests.length;
        for (uint256 i = 0; i < len; i++) {
            if (_openRequests[i] == requestId) {
                _remove(_openRequests, i);
                return;
            }
        }
    }

    function _remove(uint64[] storage ids, uint256 index) private {
        uint256 last = ids.length - 1;
        if (index != last) ids[index] = ids[last];
        ids.pop();
    }
}
