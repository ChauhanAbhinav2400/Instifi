// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ILenderVault} from "../interfaces/ILenderVault.sol";
import {HtsAssociation} from "../oracle/HtsAssociation.sol";

contract LenderVault is ILenderVault, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    address public immutable operator;
    address public immutable marketplace;
    address public immutable loanManager;

    bool public paused;
    uint256 public totalDeposited;
    uint256 public totalWithdrawn;
    uint256 public totalReserved;
    uint256 public totalDisbursed;
    uint256 public principalRepaid;
    uint256 public interestReceived;
    uint256 public principalRecovered;
    uint256 public interestRecovered;
    uint256 public principalWrittenOff;
    uint256 public interestWrittenOff;

    mapping(uint64 => uint256) public reservations;

    event Deposited(address indexed operator, uint256 amount);
    event Withdrew(address indexed operator, uint256 amount);
    event PausedChanged(bool paused);
    event Reserved(uint64 indexed offerId, uint256 amount);
    event ReservationReleased(uint64 indexed offerId, uint256 amount);
    event Disbursed(uint64 indexed offerId, address indexed borrower, uint256 amount);
    event RepaymentReceived(uint256 principal, uint256 interest);
    event LiquidationRecorded(
        uint256 principalRecovered,
        uint256 interestRecovered,
        uint256 principalWrittenOff,
        uint256 interestWrittenOff
    );

    error Vault__OperatorOnly(address caller);
    error Vault__MarketplaceOnly(address caller);
    error Vault__LoanManagerOnly(address caller);
    error Vault__ZeroAmount();
    error Vault__InsufficientLiquidity(uint256 available, uint256 requested);
    error Vault__ReservationExists(uint64 offerId);
    error Vault__NoReservation(uint64 offerId);
    error Vault__Paused();
    error Vault__InexactTransfer(uint256 expected, uint256 actual);
    error Vault__Insolvent(uint256 balance, uint256 reserved);

    constructor(address token_, address operator_, address marketplace_, address loanManager_) {
        token = IERC20(address(token_));
        operator = operator_;
        marketplace = marketplace_;
        loanManager = loanManager_;
    }

    modifier onlyOperator() {
        if (msg.sender != operator) revert Vault__OperatorOnly(msg.sender);
        _;
    }

    modifier onlyMarket() {
        if (msg.sender != marketplace) revert Vault__MarketplaceOnly(msg.sender);
        _;
    }

    modifier onlyLoanManager() {
        if (msg.sender != loanManager) revert Vault__LoanManagerOnly(msg.sender);
        _;
    }

    function associate() external {
        HtsAssociation.associate(address(token));
    }

    function availableLiquidity() public view returns (uint256) {
        uint256 balance = token.balanceOf(address(this));
        if (balance < totalReserved) revert Vault__Insolvent(balance, totalReserved);
        return balance - totalReserved;
    }

    function reservationOf(uint64 offerId) external view returns (uint256) {
        return reservations[offerId];
    }

    function accounting()
        external
        view
        returns (
            uint256 available,
            uint256 reserved,
            uint256 disbursed,
            uint256 principalRepaid_,
            uint256 interestReceived_
        )
    {
        return (availableLiquidity(), totalReserved, totalDisbursed, principalRepaid, interestReceived);
    }

    function deposit(uint256 amount) external onlyOperator nonReentrant {
        if (amount == 0) revert Vault__ZeroAmount();
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(operator, address(this), amount);
        uint256 actual = token.balanceOf(address(this)) - before;
        if (actual != amount) revert Vault__InexactTransfer(amount, actual);
        totalDeposited += amount;
        emit Deposited(operator, amount);
    }

    function withdrawFreeLiquidity(uint256 amount) external onlyOperator nonReentrant {
        if (amount == 0) revert Vault__ZeroAmount();
        uint256 free = availableLiquidity();
        if (amount > free) revert Vault__InsufficientLiquidity(free, amount);
        totalWithdrawn += amount;
        token.safeTransfer(operator, amount);
        emit Withdrew(operator, amount);
    }

    function setPaused(bool paused_) external onlyOperator {
        paused = paused_;
        emit PausedChanged(paused_);
    }

    function reserve(uint64 offerId, uint256 amount) external onlyMarket {
        if (paused) revert Vault__Paused();
        if (amount == 0) revert Vault__ZeroAmount();
        if (reservations[offerId] != 0) revert Vault__ReservationExists(offerId);
        uint256 free = availableLiquidity();
        if (amount > free) revert Vault__InsufficientLiquidity(free, amount);
        reservations[offerId] = amount;
        totalReserved += amount;
        emit Reserved(offerId, amount);
    }

    function releaseReservation(uint64 offerId) external onlyMarket {
        uint256 amount = reservations[offerId];
        if (amount == 0) revert Vault__NoReservation(offerId);
        delete reservations[offerId];
        totalReserved -= amount;
        emit ReservationReleased(offerId, amount);
    }

    function disburse(uint64 offerId, address borrower) external onlyMarket nonReentrant {
        uint256 amount = reservations[offerId];
        if (amount == 0) revert Vault__NoReservation(offerId);
        delete reservations[offerId];
        totalReserved -= amount;
        totalDisbursed += amount;
        uint256 before = token.balanceOf(borrower);
        token.safeTransfer(borrower, amount);
        uint256 actual = token.balanceOf(borrower) - before;
        if (actual != amount) revert Vault__InexactTransfer(amount, actual);
        emit Disbursed(offerId, borrower, amount);
    }

    function receiveRepayment(uint256 principal, uint256 interest) external onlyLoanManager {
        if (principal + interest == 0) revert Vault__ZeroAmount();
        principalRepaid += principal;
        interestReceived += interest;
        emit RepaymentReceived(principal, interest);
    }

    function recordLiquidation(
        uint256 principalRecovered_,
        uint256 interestRecovered_,
        uint256 principalWrittenOff_,
        uint256 interestWrittenOff_
    ) external onlyLoanManager {
        principalRecovered += principalRecovered_;
        interestRecovered += interestRecovered_;
        principalWrittenOff += principalWrittenOff_;
        interestWrittenOff += interestWrittenOff_;
        emit LiquidationRecorded(
            principalRecovered_, interestRecovered_, principalWrittenOff_, interestWrittenOff_
        );
    }
}
