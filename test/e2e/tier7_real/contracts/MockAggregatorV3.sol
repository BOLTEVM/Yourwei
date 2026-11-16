// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

/**
 * TEST CONTRACT (tier7 e2e only, never deployed outside anvil).
 * A Chainlink AggregatorV3 stand-in whose round the test sets explicitly,
 * so it can serve a fresh price or a stale one.
 */
contract MockAggregatorV3 {
    uint8 public immutable decimals;
    uint80 private _roundId;
    int256 private _answer;
    uint256 private _updatedAt;

    constructor(uint8 decimals_) {
        decimals = decimals_;
    }

    function setRound(int256 answer, uint256 updatedAt) external {
        _roundId += 1;
        _answer = answer;
        _updatedAt = updatedAt;
    }

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        return (_roundId, _answer, _updatedAt, _updatedAt, _roundId);
    }
}
