// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {DemoToken} from "../../contracts/DemoToken.sol";
import {SwapPool} from "../../contracts/SwapPool.sol";
import {PoolFixture} from "./PoolFixture.sol";

/// @notice Random trade sizes in both directions.
contract SwapPoolFuzzTest is PoolFixture {
    /// @dev Below this the payout can round to nothing, which the pool refuses.
    uint256 private constant SMALLEST = 1_000;

    function testFuzz_tradeNeverLowersThePoolProduct(bool buy, uint256 amountIn) public {
        DemoToken tokenIn = buy ? quote : base;
        amountIn = bound(amountIn, SMALLEST, pool.maxAmountIn(address(tokenIn)));
        uint256 before = pool.baseReserve() * pool.quoteReserve();
        _swap(alice, tokenIn, amountIn);
        assertGt(pool.baseReserve() * pool.quoteReserve(), before);
    }

    function testFuzz_previewEqualsTheTrade(bool buy, uint256 amountIn) public {
        DemoToken tokenIn = buy ? quote : base;
        amountIn = bound(amountIn, SMALLEST, pool.maxAmountIn(address(tokenIn)));
        uint256 preview = pool.getAmountOut(address(tokenIn), amountIn);
        assertEq(_swap(alice, tokenIn, amountIn), preview);
    }

    function testFuzz_buyingAndSellingBackNeverPays(uint256 amountIn) public {
        // The bought amount must itself fit under the largest sale.
        amountIn = bound(amountIn, SMALLEST, pool.maxAmountIn(address(quote)) / 2);
        uint256 bought = _swap(alice, quote, amountIn);
        uint256 returned = _swap(alice, base, bought);
        assertLt(returned, amountIn);
    }

    function testFuzz_anythingAboveTheLargestTradeIsRefused(bool buy, uint256 amountIn) public {
        DemoToken tokenIn = buy ? quote : base;
        uint256 maximum = pool.maxAmountIn(address(tokenIn));
        amountIn = bound(amountIn, maximum + 1, type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(SwapPool.TradeTooLarge.selector, amountIn, maximum));
        vm.prank(alice);
        pool.swap(address(tokenIn), amountIn, 1, START);
    }
}
