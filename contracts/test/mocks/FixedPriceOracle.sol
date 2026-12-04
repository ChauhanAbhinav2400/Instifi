// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IInstiFiOracle} from "../../src/interfaces/IInstiFiOracle.sol";

contract FixedPriceOracle is IInstiFiOracle {
    uint256 public price6;
    uint256 public updatedAt;
    uint256 public maxAge;

    error Oracle__Stale(uint256 updatedAt, uint256 age, uint256 maxAge);
    error Oracle__ZeroPrice();

    constructor(uint256 price6_, uint256 maxAge_) {
        price6 = price6_;
        maxAge = maxAge_;
        updatedAt = block.timestamp;
    }

    function setPrice(uint256 price6_) external {
        price6 = price6_;
        updatedAt = block.timestamp;
    }

    function setUpdatedAt(uint256 updatedAt_) external {
        updatedAt = updatedAt_;
    }

    function price() external view returns (uint256) {
        return freshPrice();
    }

    function freshPrice() public view returns (uint256) {
        if (price6 == 0) revert Oracle__ZeroPrice();
        uint256 age = block.timestamp > updatedAt ? block.timestamp - updatedAt : 0;
        if (age > maxAge) revert Oracle__Stale(updatedAt, age, maxAge);
        return price6;
    }

    function value(uint256 collateralAmount) external view returns (uint256) {
        return (collateralAmount * freshPrice()) / 1e18;
    }
}
