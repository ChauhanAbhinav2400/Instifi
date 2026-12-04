// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface ICollateralEscrow {
    function collateralToken() external view returns (IERC20);
    function loans() external view returns (address);
    function lockedOf(uint64 loanId) external view returns (uint256);

    function lock(uint64 loanId, address borrower, uint256 amount) external;
    function release(uint64 loanId) external;
    function seize(uint64 loanId, address recipient) external;
}
