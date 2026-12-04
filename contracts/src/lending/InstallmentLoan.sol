// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IInstiFiOracle} from "../interfaces/IInstiFiOracle.sol";
import {ILenderVault} from "../interfaces/ILenderVault.sol";
import {ICollateralEscrow} from "../interfaces/ICollateralEscrow.sol";
import {ILiquidationPool} from "../interfaces/ILiquidationPool.sol";
import {Loan, Installment, LoanStatus} from "../types/ProtocolTypes.sol";
import {Finance} from "../libraries/Finance.sol";
import {CollateralEscrow} from "./CollateralEscrow.sol";
import {LiquidationPool} from "./LiquidationPool.sol";

contract InstallmentLoan is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;
    uint16 public constant LIQUIDATION_THRESHOLD_BPS = 8500;

    IERC20 public immutable loanToken;
    IERC20 public immutable collateralToken;
    IInstiFiOracle public immutable oracle;
    ICollateralEscrow public immutable escrow;
    ILiquidationPool public immutable pool;
    address public immutable governor;
    uint64 public immutable interval;
    uint64 public immutable grace;

    address public marketplace;
    uint64 public loanCount;

    mapping(uint64 => Loan) private _loans;
    mapping(uint64 => Installment[]) private _schedules;
    mapping(uint64 => bytes32) public loanTermsHash;

    event MarketplaceInstalled(address marketplace);
    event LoanCreated(
        uint64 indexed loanId,
        uint64 indexed requestId,
        address indexed borrower,
        address vault,
        uint256 principal,
        uint256 totalRepayment,
        uint256 collateralAmount,
        bytes32 termsHash
    );
    event InstallmentPaid(
        uint64 indexed loanId,
        uint32 paidCount,
        uint256 amount,
        uint256 principal,
        uint256 interest,
        uint64 paidAt
    );
    event LoanStatusChanged(uint64 indexed loanId, LoanStatus status);
    event LoanLiquidated(
        uint64 indexed loanId,
        uint256 recovery,
        uint256 badDebt,
        uint256 principalRecovered,
        uint256 interestRecovered,
        uint256 principalWrittenOff,
        uint256 interestWrittenOff
    );

    error Loan__GovernorOnly(address caller);
    error Loan__MarketplaceOnly(address caller);
    error Loan__MarketplaceAlreadyInstalled(address marketplace);
    error Loan__InvalidMarketplace(address marketplace);
    error Loan__InvalidTokenDecimals(address token, uint8 decimals);
    error Loan__InvalidInterval(uint64 interval);
    error Loan__InvalidGrace(uint64 grace);
    error Loan__InvalidBorrower();
    error Loan__InvalidVault(address vault);
    error Loan__InvalidCollateral(uint256 amount);
    error Loan__UnknownLoan(uint64 loanId);
    error Loan__NotActive(uint64 loanId, LoanStatus status);
    error Loan__NotBorrower(uint64 loanId, address caller);
    error Loan__PaymentWindowClosed(uint64 loanId, uint64 dueAt, uint64 grace);
    error Loan__NotOverdue(uint64 loanId, uint64 dueAt, uint64 grace);
    error Loan__NotLiquidatable(uint64 loanId, LoanStatus status);
    error Loan__CollateralHealthy(uint64 loanId, uint256 obligation, uint256 collateralValue);

    constructor(
        address loanToken_,
        address collateralToken_,
        address oracle_,
        address governor_,
        uint64 interval_,
        uint64 grace_
    ) {
        if (loanToken_ == address(0) || loanToken_.code.length == 0) {
            revert Loan__InvalidMarketplace(loanToken_);
        }
        if (collateralToken_ == address(0) || collateralToken_.code.length == 0) {
            revert Loan__InvalidMarketplace(collateralToken_);
        }
        uint8 loanDecimals = IERC20Metadata(loanToken_).decimals();
        if (loanDecimals != 6) revert Loan__InvalidTokenDecimals(loanToken_, loanDecimals);
        uint8 collateralDecimals = IERC20Metadata(collateralToken_).decimals();
        if (collateralDecimals != 18) {
            revert Loan__InvalidTokenDecimals(collateralToken_, collateralDecimals);
        }
        if (interval_ < 1 minutes || interval_ > 31 days) revert Loan__InvalidInterval(interval_);
        if (grace_ > 30 days) revert Loan__InvalidGrace(grace_);
        if (governor_ == address(0)) revert Loan__InvalidBorrower();

        loanToken = IERC20(loanToken_);
        collateralToken = IERC20(collateralToken_);
        oracle = IInstiFiOracle(oracle_);
        governor = governor_;
        interval = interval_;
        grace = grace_;
        escrow = new CollateralEscrow(collateralToken_, address(this));
        pool = new LiquidationPool(loanToken_, collateralToken_, oracle_, address(this), governor_, 1000);
    }

    modifier onlyGovernor() {
        if (msg.sender != governor) revert Loan__GovernorOnly(msg.sender);
        _;
    }

    modifier onlyMarket() {
        if (msg.sender != marketplace) revert Loan__MarketplaceOnly(msg.sender);
        _;
    }

    function installMarketplace(address marketplace_) external onlyGovernor {
        if (marketplace != address(0)) revert Loan__MarketplaceAlreadyInstalled(marketplace);
        if (marketplace_ == address(0) || marketplace_.code.length == 0) {
            revert Loan__InvalidMarketplace(marketplace_);
        }
        marketplace = marketplace_;
        emit MarketplaceInstalled(marketplace_);
    }

    function createLoan(
        uint64 requestId,
        address borrower,
        address vault,
        uint256 principal,
        uint16 aprBps,
        uint8 installmentCount,
        uint256 collateralAmount
    ) external onlyMarket returns (uint64 loanId) {
        if (borrower == address(0)) revert Loan__InvalidBorrower();
        if (vault == address(0) || vault.code.length == 0) revert Loan__InvalidVault(vault);
        if (collateralAmount == 0) revert Loan__InvalidCollateral(0);

        (uint256 emi, uint256 total,) = Finance.terms(principal, aprBps, installmentCount);
        (uint256[] memory principalParts, uint256[] memory interestParts,,,) =
            Finance.schedule(principal, aprBps, installmentCount);

        loanId = ++loanCount;
        _loans[loanId] = Loan({
            borrower: borrower,
            aprBps: aprBps,
            installmentCount: installmentCount,
            status: LoanStatus.ACTIVE,
            startedAt: uint64(block.timestamp),
            vault: vault,
            paidCount: 0,
            requestId: requestId,
            principal: principal,
            emiAmount: emi,
            totalRepayment: total,
            collateralAmount: collateralAmount,
            principalPaid: 0,
            interestPaid: 0,
            paid: 0,
            recovery: 0,
            badDebt: 0
        });

        for (uint256 i = 0; i < installmentCount; i++) {
            _schedules[loanId].push(
                Installment({
                    principal: principalParts[i],
                    interest: interestParts[i],
                    dueAt: uint64(block.timestamp) + uint64(i + 1) * interval,
                    paidAt: 0
                })
            );
        }
        bytes32 termsHash = keccak256(
            abi.encode(
                block.chainid,
                address(this),
                requestId,
                borrower,
                vault,
                principal,
                aprBps,
                installmentCount,
                collateralAmount,
                total
            )
        );
        loanTermsHash[loanId] = termsHash;
        escrow.lock(loanId, borrower, collateralAmount);
        emit LoanCreated(loanId, requestId, borrower, vault, principal, total, collateralAmount, termsHash);
    }

    function payInstallment(uint64 loanId) external nonReentrant {
        Loan storage loan = _loans[loanId];
        if (loan.status != LoanStatus.ACTIVE) revert Loan__NotActive(loanId, loan.status);
        if (msg.sender != loan.borrower) revert Loan__NotBorrower(loanId, msg.sender);

        Installment storage installment = _schedules[loanId][loan.paidCount];
        if (block.timestamp > uint256(installment.dueAt) + grace) {
            revert Loan__PaymentWindowClosed(loanId, installment.dueAt, grace);
        }

        uint256 amount = installment.principal + installment.interest;
        uint64 paidAt = uint64(block.timestamp);
        installment.paidAt = paidAt;
        loan.principalPaid += installment.principal;
        loan.interestPaid += installment.interest;
        loan.paid += amount;
        loan.paidCount += 1;

        ILenderVault(loan.vault).receiveRepayment(installment.principal, installment.interest);
        uint256 before = loanToken.balanceOf(loan.vault);
        loanToken.safeTransferFrom(loan.borrower, loan.vault, amount);
        uint256 actual = loanToken.balanceOf(loan.vault) - before;
        if (actual != amount) revert Loan__InvalidCollateral(actual);

        emit InstallmentPaid(
            loanId,
            loan.paidCount,
            amount,
            installment.principal,
            installment.interest,
            paidAt
        );

        if (loan.paidCount == loan.installmentCount) {
            loan.status = LoanStatus.REPAID;
            escrow.release(loanId);
            emit LoanStatusChanged(loanId, LoanStatus.REPAID);
        }
    }

    function markDefault(uint64 loanId) external {
        Loan storage loan = _loans[loanId];
        if (loan.status != LoanStatus.ACTIVE) revert Loan__NotActive(loanId, loan.status);
        uint64 dueAt = nextDue(loanId);
        if (block.timestamp <= uint256(dueAt) + grace) {
            revert Loan__NotOverdue(loanId, dueAt, grace);
        }
        loan.status = LoanStatus.DEFAULTED;
        emit LoanStatusChanged(loanId, LoanStatus.DEFAULTED);
    }

    function liquidate(uint64 loanId) external nonReentrant returns (uint256 recovery, uint256 badDebt) {
        Loan storage loan = _loans[loanId];
        if (loan.status != LoanStatus.ACTIVE && loan.status != LoanStatus.DEFAULTED) {
            revert Loan__NotLiquidatable(loanId, loan.status);
        }
        uint256 obligation = loan.totalRepayment - loan.paid;
        if (loan.status == LoanStatus.ACTIVE) {
            uint256 collateralValue = oracle.value(loan.collateralAmount);
            if (obligation * BPS <= collateralValue * LIQUIDATION_THRESHOLD_BPS) {
                revert Loan__CollateralHealthy(loanId, obligation, collateralValue);
            }
        }

        loan.status = LoanStatus.LIQUIDATED;
        escrow.seize(loanId, address(pool));
        recovery = pool.liquidate(loan.vault, loan.borrower, loan.collateralAmount, obligation);
        badDebt = obligation - recovery;
        loan.recovery = recovery;
        loan.badDebt = badDebt;

        uint256 principalRemaining = loan.principal - loan.principalPaid;
        uint256 interestRemaining = obligation - principalRemaining;
        uint256 principalRecovered = recovery < principalRemaining ? recovery : principalRemaining;
        uint256 interestRecovered = recovery - principalRecovered;
        uint256 principalWrittenOff = principalRemaining - principalRecovered;
        uint256 interestWrittenOff = interestRemaining - interestRecovered;
        ILenderVault(loan.vault).recordLiquidation(
            principalRecovered, interestRecovered, principalWrittenOff, interestWrittenOff
        );

        emit LoanStatusChanged(loanId, LoanStatus.LIQUIDATED);
        emit LoanLiquidated(
            loanId,
            recovery,
            badDebt,
            principalRecovered,
            interestRecovered,
            principalWrittenOff,
            interestWrittenOff
        );
    }

    function getLoan(uint64 loanId) external view returns (Loan memory) {
        return _loans[loanId];
    }

    function getSchedule(uint64 loanId) external view returns (Installment[] memory) {
        return _schedules[loanId];
    }

    function getInstallment(uint64 loanId, uint256 index) external view returns (Installment memory) {
        return _schedules[loanId][index];
    }

    function scheduleLength(uint64 loanId) external view returns (uint256) {
        return _schedules[loanId].length;
    }

    function nextDue(uint64 loanId) public view returns (uint64) {
        Loan storage loan = _loans[loanId];
        return loan.startedAt + uint64(loan.paidCount + 1) * interval;
    }

    function amountDue(uint64 loanId) public view returns (uint256) {
        Loan storage loan = _loans[loanId];
        if (loan.status != LoanStatus.ACTIVE || loan.paidCount >= loan.installmentCount) return 0;
        Installment storage installment = _schedules[loanId][loan.paidCount];
        return installment.principal + installment.interest;
    }

    function outstanding(uint64 loanId) public view returns (uint256) {
        Loan storage loan = _loans[loanId];
        if (loan.status == LoanStatus.REPAID || loan.status == LoanStatus.LIQUIDATED) return 0;
        return loan.totalRepayment - loan.paid;
    }

    function isOverdue(uint64 loanId) public view returns (bool) {
        Loan storage loan = _loans[loanId];
        if (loan.status != LoanStatus.ACTIVE) return false;
        return block.timestamp > uint256(nextDue(loanId)) + grace;
    }

    function health(uint64 loanId)
        external
        view
        returns (uint256 collateralValue, uint256 obligation, bool liquidatable)
    {
        Loan storage loan = _loans[loanId];
        collateralValue = oracle.value(loan.collateralAmount);
        obligation = loan.totalRepayment - loan.paid;
        liquidatable = loan.status == LoanStatus.DEFAULTED
            || (loan.status == LoanStatus.ACTIVE && obligation * BPS > collateralValue * LIQUIDATION_THRESHOLD_BPS);
    }
}
