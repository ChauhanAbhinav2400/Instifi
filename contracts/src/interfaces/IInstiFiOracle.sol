// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IInstiFiOracle {
    /// @return price Six-decimal iUSDC units per 1e18 tWETH.
    function price() external view returns (uint256 price);

    /// @return timestamp The feed round timestamp.
    function updatedAt() external view returns (uint256 timestamp);

    /// @return seconds_ Maximum accepted age of a round.
    function maxAge() external view returns (uint256 seconds_);

    /// @notice Reverts when the latest round is stale or invalid.
    function freshPrice() external view returns (uint256 price);

    /// @notice Nominal six-decimal iUSDC value of `collateralAmount` tWETH.
    function value(uint256 collateralAmount) external view returns (uint256 value6);
}
