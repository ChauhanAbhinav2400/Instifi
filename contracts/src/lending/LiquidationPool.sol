// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IInstiFiOracle} from "../interfaces/IInstiFiOracle.sol";
import {ILiquidationPool} from "../interfaces/ILiquidationPool.sol";
import {HtsAssociation} from "../oracle/HtsAssociation.sol";

contract LiquidationPool is ILiquidationPool, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;
    uint16 public constant MAX_HAIRCUT_BPS = 5000;

    IERC20 public immutable loanToken;
    IERC20 public immutable collateralToken;
    IInstiFiOracle public immutable oracle;
    address public immutable loans;
    address public immutable governor;
    uint16 public immutable haircutBps;

    uint256 public totalFunded;
    uint256 public totalWithdrawn;
    uint256 public totalRecoveryPaid;
    uint256 public totalSurplusCredited;
    uint256 public totalSurplusClaimed;
    uint256 public collateralInventory;
    mapping(address => uint256) public surplusOf;

    event Funded(address indexed funder, uint256 amount);
    event Withdrawn(address indexed governor, uint256 amount);
    event LiquidationPaid(
        address indexed vault, address indexed borrower, uint256 recovery, uint256 surplus
    );
    event SurplusClaimed(address indexed borrower, uint256 amount);
    event CollateralSwept(address indexed to, uint256 amount);

    error Pool__LoansOnly(address caller);
    error Pool__GovernorOnly(address caller);
    error Pool__ZeroAmount();
    error Pool__ZeroProceeds();
    error Pool__InsufficientLiquidity(uint256 available, uint256 required);
    error Pool__InvalidHaircut(uint16 haircutBps);
    error Pool__InsufficientCollateral(uint256 available, uint256 requested);
    error Pool__NoSurplus(address borrower);

    constructor(
        address loanToken_,
        address collateralToken_,
        address oracle_,
        address loans_,
        address governor_,
        uint16 haircutBps_
    ) {
        if (haircutBps_ > MAX_HAIRCUT_BPS) revert Pool__InvalidHaircut(haircutBps_);
        loanToken = IERC20(loanToken_);
        collateralToken = IERC20(collateralToken_);
        oracle = IInstiFiOracle(oracle_);
        loans = loans_;
        governor = governor_;
        haircutBps = haircutBps_;
    }

    modifier onlyLoans() {
        if (msg.sender != loans) revert Pool__LoansOnly(msg.sender);
        _;
    }

    modifier onlyGovernor() {
        if (msg.sender != governor) revert Pool__GovernorOnly(msg.sender);
        _;
    }

    function associate() external {
        HtsAssociation.associate(address(loanToken));
    }

    function availableLiquidity() public view returns (uint256) {
        uint256 balance = loanToken.balanceOf(address(this));
        uint256 credited = totalSurplusCredited - totalSurplusClaimed;
        return balance > credited ? balance - credited : 0;
    }

    function fund(uint256 amount) external nonReentrant {
        if (amount == 0) revert Pool__ZeroAmount();
        uint256 before = loanToken.balanceOf(address(this));
        loanToken.safeTransferFrom(msg.sender, address(this), amount);
        if (loanToken.balanceOf(address(this)) - before != amount) {
            revert Pool__InsufficientLiquidity(before, amount);
        }
        totalFunded += amount;
        emit Funded(msg.sender, amount);
    }

    function withdraw(uint256 amount) external onlyGovernor nonReentrant {
        if (amount == 0) revert Pool__ZeroAmount();
        uint256 free = availableLiquidity();
        if (amount > free) revert Pool__InsufficientLiquidity(free, amount);
        totalWithdrawn += amount;
        loanToken.safeTransfer(governor, amount);
        emit Withdrawn(governor, amount);
    }

    function liquidate(address vault, address borrower, uint256 collateralAmount, uint256 obligation)
        external
        onlyLoans
        nonReentrant
        returns (uint256 recovery)
    {
        if (collateralAmount == 0 || obligation == 0) revert Pool__ZeroAmount();
        uint256 proceeds = (oracle.value(collateralAmount) * (BPS - haircutBps)) / BPS;
        if (proceeds == 0) revert Pool__ZeroProceeds();
        uint256 free = availableLiquidity();
        if (proceeds > free) revert Pool__InsufficientLiquidity(free, proceeds);

        recovery = proceeds < obligation ? proceeds : obligation;
        uint256 surplus = proceeds - recovery;
        collateralInventory += collateralAmount;
        totalRecoveryPaid += recovery;
        totalSurplusCredited += surplus;
        if (surplus > 0) surplusOf[borrower] += surplus;

        loanToken.safeTransfer(vault, recovery);
        emit LiquidationPaid(vault, borrower, recovery, surplus);
    }

    function claimSurplus() external nonReentrant {
        uint256 amount = surplusOf[msg.sender];
        if (amount == 0) revert Pool__NoSurplus(msg.sender);
        surplusOf[msg.sender] = 0;
        totalSurplusClaimed += amount;
        loanToken.safeTransfer(msg.sender, amount);
        emit SurplusClaimed(msg.sender, amount);
    }

    function sweepCollateral(address to, uint256 amount) external onlyGovernor {
        if (amount == 0) revert Pool__ZeroAmount();
        if (amount > collateralInventory) {
            revert Pool__InsufficientCollateral(collateralInventory, amount);
        }
        collateralInventory -= amount;
        collateralToken.safeTransfer(to, amount);
        emit CollateralSwept(to, amount);
    }
}
