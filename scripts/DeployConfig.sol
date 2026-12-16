// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

/// @notice Every setting of a deployment, in one place.
library DeployConfig {
    uint256 internal constant LOCAL_CHAIN = 31_337;
    uint256 internal constant BASE_SEPOLIA = 84_532;

    string internal constant BASE_NAME = "Demo Coin";
    string internal constant BASE_SYMBOL = "DEMO";
    string internal constant QUOTE_NAME = "Demo Dollar";
    string internal constant QUOTE_SYMBOL = "DUSD";

    uint256 internal constant POOL_BASE = 100_000 ether;
    uint256 internal constant POOL_QUOTE = 204_310 ether;
    /// @dev Left with the owner to bring the price back after misuse, ten times the pool. It cannot be created later.
    uint256 internal constant REPAIR_BASE = 10 * POOL_BASE;
    uint256 internal constant REPAIR_QUOTE = 10 * POOL_QUOTE;
    uint256 internal constant MAX_TRADE_BPS = 200;
    uint256 internal constant FAUCET_BASE = 500 ether;
    uint256 internal constant FAUCET_QUOTE = 10_000 ether;

    /// @dev A list of what is allowed, so every main network is refused.
    function isAllowedChain(uint256 chainId) internal pure returns (bool) {
        return chainId == LOCAL_CHAIN || chainId == BASE_SEPOLIA;
    }
}
