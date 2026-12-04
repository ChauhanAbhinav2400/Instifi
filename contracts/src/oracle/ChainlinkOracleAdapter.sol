// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IInstiFiOracle} from "../interfaces/IInstiFiOracle.sol";

interface IAggregatorV3 {
    function decimals() external view returns (uint8);
    function description() external view returns (string memory);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @notice Converts a Chainlink ETH/USD round into six-decimal iUSDC units per 1e18 tWETH.
contract ChainlinkOracleAdapter is IInstiFiOracle {
    uint8 public constant PRICE_DECIMALS = 6;

    IAggregatorV3 public immutable feed;
    uint8 public immutable feedDecimals;
    uint256 public immutable maxAge;

    error Oracle__InvalidFeed(address feed);
    error Oracle__InvalidMaxAge(uint256 maxAge);
    error Oracle__UnsupportedFeedDecimals(uint8 decimals);
    error Oracle__InvalidRound(
        uint80 roundId, int256 answer, uint256 updatedAt, uint80 answeredInRound
    );
    error Oracle__FutureRound(uint256 updatedAt, uint256 nowTimestamp);
    error Oracle__Stale(uint256 updatedAt, uint256 age, uint256 maxAge);
    error Oracle__ZeroPrice();

    constructor(address feed_, uint256 maxAge_) {
        if (feed_ == address(0) || feed_.code.length == 0) revert Oracle__InvalidFeed(feed_);
        if (maxAge_ == 0 || maxAge_ > 7 days) revert Oracle__InvalidMaxAge(maxAge_);

        feed = IAggregatorV3(feed_);
        uint8 decimals_ = IAggregatorV3(feed_).decimals();
        if (decimals_ > 18) revert Oracle__UnsupportedFeedDecimals(decimals_);
        feedDecimals = decimals_;
        maxAge = maxAge_;

        freshPrice();
    }

    function latestRound()
        public
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt_, uint80 answeredInRound)
    {
        (roundId, answer, startedAt, updatedAt_, answeredInRound) = feed.latestRoundData();
    }

    function price() external view returns (uint256) {
        return freshPrice();
    }

    function updatedAt() external view returns (uint256 timestamp) {
        (,,, timestamp,) = feed.latestRoundData();
    }

    function freshPrice() public view returns (uint256 price6) {
        (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt_, uint80 answeredInRound) =
            feed.latestRoundData();

        if (
            roundId == 0 || answer <= 0 || updatedAt_ == 0 || answeredInRound < roundId
                || startedAt > updatedAt_
        ) {
            revert Oracle__InvalidRound(roundId, answer, updatedAt_, answeredInRound);
        }
        if (updatedAt_ > block.timestamp) revert Oracle__FutureRound(updatedAt_, block.timestamp);

        uint256 age = block.timestamp - updatedAt_;
        if (age > maxAge) revert Oracle__Stale(updatedAt_, age, maxAge);

        if (feedDecimals > PRICE_DECIMALS) {
            price6 = uint256(answer) / (10 ** (feedDecimals - PRICE_DECIMALS));
        } else {
            price6 = uint256(answer) * (10 ** (PRICE_DECIMALS - feedDecimals));
        }
        if (price6 == 0) revert Oracle__ZeroPrice();
    }

    function value(uint256 collateralAmount) external view returns (uint256) {
        return (collateralAmount * freshPrice()) / 1e18;
    }
}
