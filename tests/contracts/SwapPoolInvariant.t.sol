// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {DemoToken} from "../../contracts/DemoToken.sol";
import {SwapPool} from "../../contracts/SwapPool.sol";
import {PoolFixture} from "./PoolFixture.sol";

/// @notice Makes random trades and owner actions, and remembers whether the pool product ever fell.
contract PoolHandler is Test {
    SwapPool private immutable pool;
    DemoToken private immutable base;
    DemoToken private immutable quote;
    address private immutable owner;
    address[2] private traders;

    uint256 public trades;
    bool public productFell;

    constructor(SwapPool pool_, DemoToken base_, DemoToken quote_, address owner_, address[2] memory traders_) {
        pool = pool_;
        base = base_;
        quote = quote_;
        owner = owner_;
        traders = traders_;
    }

    function trade(bool buy, uint256 who, uint256 amountIn) external {
        DemoToken tokenIn = buy ? quote : base;
        address trader = traders[who % 2];
        uint256 largest = pool.maxAmountIn(address(tokenIn));
        uint256 held = tokenIn.balanceOf(trader);
        if (held < largest) largest = held;
        if (largest < 1_000) return;
        amountIn = bound(amountIn, 1_000, largest);

        uint256 before = _product();
        vm.prank(trader);
        pool.swap(address(tokenIn), amountIn, 1, block.timestamp);
        if (_product() < before) productFell = true;
        trades++;
    }

    function addLiquidity(uint256 baseAmount, uint256 quoteAmount) external {
        baseAmount = bound(baseAmount, 1, 100 ether);
        quoteAmount = bound(quoteAmount, 1, 100 ether);
        if (base.balanceOf(owner) < baseAmount || quote.balanceOf(owner) < quoteAmount) return;
        vm.prank(owner);
        pool.addLiquidity(baseAmount, quoteAmount);
    }

    function changeLimit(uint256 bps) external {
        vm.prank(owner);
        pool.setMaxTradeBps(bound(bps, 1, 1_000));
    }

    function _product() private view returns (uint256) {
        return pool.baseReserve() * pool.quoteReserve();
    }
}

contract SwapPoolInvariantTest is PoolFixture {
    PoolHandler private handler;

    function setUp() public override {
        super.setUp();
        handler = new PoolHandler(pool, base, quote, owner, [alice, bob]);
        targetContract(address(handler));
    }

    function invariant_poolHoldsItsReserves() public view {
        assertEq(base.balanceOf(address(pool)), pool.baseReserve());
        assertEq(quote.balanceOf(address(pool)), pool.quoteReserve());
    }

    function invariant_productNeverFalls() public view {
        assertFalse(handler.productFell());
    }

    function invariant_poolIsNeverEmptied() public view {
        assertGt(pool.baseReserve(), 0);
        assertGt(pool.quoteReserve(), 0);
    }

    /// @dev Guards the checks above: a run in which no trade happened would prove nothing.
    function afterInvariant() public view {
        assertGt(handler.trades(), 0);
    }
}
