// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {DemoToken} from "./DemoToken.sol";

/// @title Hands out both demo tokens, once per cooldown for each wallet.
/// @notice Needs the minter role on both tokens. New wallets are not limited: the tokens have no value.
contract Faucet {
    uint256 public constant COOLDOWN = 1 days;

    DemoToken public immutable baseToken;
    DemoToken public immutable quoteToken;
    uint256 public immutable baseAmount;
    uint256 public immutable quoteAmount;

    mapping(address account => uint256 timestamp) public lastClaim;

    event Claimed(address indexed account, uint256 baseAmount, uint256 quoteAmount);

    error InvalidSetup();
    error ClaimTooSoon(uint256 availableAt);

    constructor(DemoToken base_, DemoToken quote_, uint256 baseAmount_, uint256 quoteAmount_) {
        if (address(base_) == address(0) || address(quote_) == address(0) || address(base_) == address(quote_)) {
            revert InvalidSetup();
        }
        if (baseAmount_ == 0 || quoteAmount_ == 0) revert InvalidSetup();
        baseToken = base_;
        quoteToken = quote_;
        baseAmount = baseAmount_;
        quoteAmount = quoteAmount_;
    }

    /// @return The time from which `account` may claim; zero if it never claimed.
    function nextClaimAt(address account) public view returns (uint256) {
        uint256 last = lastClaim[account];
        return last == 0 ? 0 : last + COOLDOWN;
    }

    function claim() external {
        uint256 availableAt = nextClaimAt(msg.sender);
        // A block time a few seconds off is acceptable for a cooldown of a day.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < availableAt) revert ClaimTooSoon(availableAt);
        lastClaim[msg.sender] = block.timestamp;
        emit Claimed(msg.sender, baseAmount, quoteAmount);
        baseToken.mint(msg.sender, baseAmount);
        quoteToken.mint(msg.sender, quoteAmount);
    }
}
