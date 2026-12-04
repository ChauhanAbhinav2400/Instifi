// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ICollateralEscrow} from "../interfaces/ICollateralEscrow.sol";

contract CollateralEscrow is ICollateralEscrow, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Lock {
        address borrower;
        uint64 lockedAt;
        uint256 amount;
    }

    IERC20 public immutable collateralToken;
    address public immutable loans;
    mapping(uint64 => Lock) private _locks;

    event CollateralLocked(uint64 indexed loanId, address indexed borrower, uint256 amount);
    event CollateralReleased(uint64 indexed loanId, address indexed borrower, uint256 amount);
    event CollateralSeized(uint64 indexed loanId, address indexed pool, uint256 amount);

    error Escrow__LoansOnly(address caller);
    error Escrow__InvalidBorrower();
    error Escrow__ZeroAmount();
    error Escrow__AlreadyLocked(uint64 loanId);
    error Escrow__NotLocked(uint64 loanId);
    error Escrow__InexactTransfer(uint256 expected, uint256 actual);

    constructor(address collateralToken_, address loans_) {
        if (collateralToken_ == address(0) || collateralToken_.code.length == 0) {
            revert Escrow__InvalidBorrower();
        }
        collateralToken = IERC20(collateralToken_);
        loans = loans_;
    }

    modifier onlyLoans() {
        if (msg.sender != loans) revert Escrow__LoansOnly(msg.sender);
        _;
    }

    function lockedOf(uint64 loanId) external view returns (uint256) {
        return _locks[loanId].amount;
    }

    function lockOf(uint64 loanId) external view returns (Lock memory) {
        return _locks[loanId];
    }

    function lock(uint64 loanId, address borrower, uint256 amount)
        external
        onlyLoans
        nonReentrant
    {
        if (borrower == address(0)) revert Escrow__InvalidBorrower();
        if (amount == 0) revert Escrow__ZeroAmount();
        if (_locks[loanId].amount != 0) revert Escrow__AlreadyLocked(loanId);

        uint256 before = collateralToken.balanceOf(address(this));
        collateralToken.safeTransferFrom(borrower, address(this), amount);
        uint256 actual = collateralToken.balanceOf(address(this)) - before;
        if (actual != amount) revert Escrow__InexactTransfer(amount, actual);

        _locks[loanId] = Lock({borrower: borrower, lockedAt: uint64(block.timestamp), amount: amount});
        emit CollateralLocked(loanId, borrower, amount);
    }

    function release(uint64 loanId) external onlyLoans nonReentrant {
        Lock memory entry = _locks[loanId];
        if (entry.amount == 0) revert Escrow__NotLocked(loanId);
        delete _locks[loanId];
        collateralToken.safeTransfer(entry.borrower, entry.amount);
        emit CollateralReleased(loanId, entry.borrower, entry.amount);
    }

    function seize(uint64 loanId, address recipient) external onlyLoans nonReentrant {
        Lock memory entry = _locks[loanId];
        if (entry.amount == 0) revert Escrow__NotLocked(loanId);
        delete _locks[loanId];
        collateralToken.safeTransfer(recipient, entry.amount);
        emit CollateralSeized(loanId, recipient, entry.amount);
    }
}
