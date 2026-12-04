// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface ILiquidationPool {
    function loanToken() external view returns (IERC20);
    function collateralToken() external view returns (IERC20);
    function availableLiquidity() external view returns (uint256);

    function fund(uint256 amount) external;
    function withdraw(uint256 amount) external;
    function claimSurplus() external;
    function sweepCollateral(address to, uint256 amount) external;

    function liquidate(
        address vault,
        address borrower,
        uint256 collateralAmount,
        uint256 obligation
    ) external returns (uint256 recovery);
}
