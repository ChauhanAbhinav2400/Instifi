// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface ILenderVault {
    function operator() external view returns (address);
    function token() external view returns (IERC20);
    function marketplace() external view returns (address);
    function loanManager() external view returns (address);
    function paused() external view returns (bool);
    function availableLiquidity() external view returns (uint256);

    function reserve(uint64 offerId, uint256 amount) external;
    function releaseReservation(uint64 offerId) external;
    function disburse(uint64 offerId, address borrower) external;

    function receiveRepayment(uint256 principal, uint256 interest) external;
    function recordLiquidation(
        uint256 principalRecovered,
        uint256 interestRecovered,
        uint256 principalWrittenOff,
        uint256 interestWrittenOff
    ) external;
}
