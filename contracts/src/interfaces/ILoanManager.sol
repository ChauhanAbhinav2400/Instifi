// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ICollateralEscrow} from "./ICollateralEscrow.sol";
import {Loan, Installment} from "../types/ProtocolTypes.sol";

interface ILoanManager {
    function escrow() external view returns (ICollateralEscrow);
    function marketplace() external view returns (address);

    function createLoan(
        uint64 requestId,
        address borrower,
        address vault,
        uint256 principal,
        uint16 aprBps,
        uint8 installmentCount,
        uint256 collateralAmount
    ) external returns (uint64 loanId);

    function getLoan(uint64 loanId) external view returns (Loan memory);
    function getSchedule(uint64 loanId) external view returns (Installment[] memory);
}
