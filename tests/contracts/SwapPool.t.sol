// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SwapPool} from "../../contracts/SwapPool.sol";
import {DeployConfig} from "../../scripts/DeployConfig.sol";
import {ReentrantToken} from "./mocks/ReentrantToken.sol";
import {PoolFixture} from "./PoolFixture.sol";

contract SwapPoolTest is PoolFixture {
    // Worked out apart from the contract, with the same pool sizes and the 0.3% fee.
    uint256 private constant OUT_FOR_250_QUOTE = 121_847337629562095089;
    uint256 private constant OUT_FOR_100_BASE = 203_494186296262626161;
    uint256 private constant LARGEST_QUOTE = 4_086.2 ether;
    uint256 private constant LARGEST_BASE = 2_000 ether;

    /* Setup */

    function test_constructor_storesTokensLimitAndOwner() public view {
        assertEq(address(pool.baseToken()), address(base));
        assertEq(address(pool.quoteToken()), address(quote));
        assertEq(pool.maxTradeBps(), DeployConfig.MAX_TRADE_BPS);
        assertEq(pool.owner(), owner);
    }

    function test_constructor_refusesZeroOrEqualTokens() public {
        vm.expectRevert(SwapPool.InvalidTokens.selector);
        new SwapPool(IERC20(address(0)), quote, 200, owner);
        vm.expectRevert(SwapPool.InvalidTokens.selector);
        new SwapPool(base, IERC20(address(0)), 200, owner);
        vm.expectRevert(SwapPool.InvalidTokens.selector);
        new SwapPool(base, base, 200, owner);
    }

    function test_constructor_refusesBadLimit() public {
        vm.expectRevert(abi.encodeWithSelector(SwapPool.InvalidLimit.selector, 0));
        new SwapPool(base, quote, 0, owner);
        vm.expectRevert(abi.encodeWithSelector(SwapPool.InvalidLimit.selector, 1_001));
        new SwapPool(base, quote, 1_001, owner);
    }

    /* Liquidity */

    function test_addLiquidity_updatesReservesAndEmits() public {
        vm.expectEmit(address(pool));
        emit SwapPool.LiquidityAdded(10 ether, 20 ether, 100_010 ether, 204_330 ether);
        vm.prank(owner);
        pool.addLiquidity(10 ether, 20 ether);
        assertEq(pool.baseReserve(), 100_010 ether);
        assertEq(pool.quoteReserve(), 204_330 ether);
        _assertReservesMatchBalances();
    }

    function test_addLiquidity_onlyOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        pool.addLiquidity(1 ether, 1 ether);
    }

    function test_addLiquidity_refusesZeroOnEitherSide() public {
        vm.startPrank(owner);
        vm.expectRevert(SwapPool.ZeroAmount.selector);
        pool.addLiquidity(0, 1 ether);
        vm.expectRevert(SwapPool.ZeroAmount.selector);
        pool.addLiquidity(1 ether, 0);
        vm.stopPrank();
    }

    /* Trading */

    function test_swap_buyPaysExactAmount() public {
        uint256 baseBefore = base.balanceOf(alice);
        uint256 out = _swap(alice, quote, 250 ether);
        assertEq(out, OUT_FOR_250_QUOTE);
        assertEq(base.balanceOf(alice), baseBefore + out);
        assertEq(quote.balanceOf(alice), FUNDS - 250 ether);
        assertEq(pool.quoteReserve(), DeployConfig.POOL_QUOTE + 250 ether);
        assertEq(pool.baseReserve(), DeployConfig.POOL_BASE - out);
        _assertReservesMatchBalances();
    }

    function test_swap_sellPaysExactAmount() public {
        uint256 quoteBefore = quote.balanceOf(alice);
        uint256 out = _swap(alice, base, 100 ether);
        assertEq(out, OUT_FOR_100_BASE);
        assertEq(quote.balanceOf(alice), quoteBefore + out);
        assertEq(pool.baseReserve(), DeployConfig.POOL_BASE + 100 ether);
        assertEq(pool.quoteReserve(), DeployConfig.POOL_QUOTE - out);
        _assertReservesMatchBalances();
    }

    function test_swap_emitsTradeAndNewReserves() public {
        vm.expectEmit(address(pool));
        emit SwapPool.Swap(
            alice,
            address(quote),
            250 ether,
            OUT_FOR_250_QUOTE,
            DeployConfig.POOL_BASE - OUT_FOR_250_QUOTE,
            DeployConfig.POOL_QUOTE + 250 ether
        );
        _swap(alice, quote, 250 ether);
    }

    /* Refusals */

    function test_swap_refusesAfterDeadline() public {
        vm.expectRevert(abi.encodeWithSelector(SwapPool.Expired.selector, START - 1));
        vm.prank(alice);
        pool.swap(address(quote), 1 ether, 1, START - 1);
    }

    function test_swap_acceptsAtDeadline() public {
        vm.prank(alice);
        assertGt(pool.swap(address(quote), 1 ether, 1, START), 0);
    }

    function test_swap_refusesZeroMinimum() public {
        vm.expectRevert(SwapPool.MinimumRequired.selector);
        vm.prank(alice);
        pool.swap(address(quote), 1 ether, 0, START);
    }

    function test_swap_refusesUnknownToken() public {
        vm.expectRevert(abi.encodeWithSelector(SwapPool.UnknownToken.selector, address(0xBEEF)));
        vm.prank(alice);
        pool.swap(address(0xBEEF), 1 ether, 1, START);
    }

    function test_swap_refusesZeroAmount() public {
        vm.expectRevert(SwapPool.ZeroAmount.selector);
        vm.prank(alice);
        pool.swap(address(quote), 0, 1, START);
    }

    function test_swap_refusesEmptyPool() public {
        SwapPool empty = new SwapPool(base, quote, 200, owner);
        vm.expectRevert(SwapPool.EmptyPool.selector);
        vm.prank(alice);
        empty.swap(address(quote), 1 ether, 1, START);
    }

    function test_swap_acceptsExactlyTheLargestTradeBothWays() public {
        assertEq(pool.maxAmountIn(address(quote)), LARGEST_QUOTE);
        assertEq(pool.maxAmountIn(address(base)), LARGEST_BASE);
        _swap(alice, quote, LARGEST_QUOTE);
        _swap(bob, base, pool.maxAmountIn(address(base)));
    }

    function test_swap_refusesOneUnitAboveTheLargestBuy() public {
        _expectTooLarge(LARGEST_QUOTE + 1, LARGEST_QUOTE);
        vm.prank(alice);
        pool.swap(address(quote), LARGEST_QUOTE + 1, 1, START);
    }

    function test_swap_refusesOneUnitAboveTheLargestSale() public {
        _expectTooLarge(LARGEST_BASE + 1, LARGEST_BASE);
        vm.prank(alice);
        pool.swap(address(base), LARGEST_BASE + 1, 1, START);
    }

    function test_swap_givesTheSizeReasonForAHugeAmount() public {
        _expectTooLarge(type(uint256).max, LARGEST_QUOTE);
        vm.prank(alice);
        pool.swap(address(quote), type(uint256).max, 1, START);
    }

    function test_swap_acceptsExactMinimum() public {
        vm.prank(alice);
        assertEq(pool.swap(address(quote), 250 ether, OUT_FOR_250_QUOTE, START), OUT_FOR_250_QUOTE);
    }

    function test_swap_refusesOutputBelowMinimum() public {
        vm.expectRevert(
            abi.encodeWithSelector(SwapPool.OutputTooLow.selector, OUT_FOR_250_QUOTE, OUT_FOR_250_QUOTE + 1)
        );
        vm.prank(alice);
        pool.swap(address(quote), 250 ether, OUT_FOR_250_QUOTE + 1, START);
    }

    function test_swap_refusesWhenAnotherTradeMovedThePrice() public {
        uint256 quoted = pool.getAmountOut(address(quote), 250 ether);
        _swap(bob, quote, 1_000 ether);
        uint256 now_ = pool.getAmountOut(address(quote), 250 ether);
        vm.expectRevert(abi.encodeWithSelector(SwapPool.OutputTooLow.selector, now_, quoted));
        vm.prank(alice);
        pool.swap(address(quote), 250 ether, quoted, START);
    }

    function test_swap_refusesAPayoutRoundedToNothing() public {
        vm.expectRevert(abi.encodeWithSelector(SwapPool.OutputTooLow.selector, 0, 1));
        vm.prank(alice);
        pool.swap(address(quote), 1, 1, START);
    }

    function test_preview_refusesAPayoutRoundedToNothing() public {
        vm.expectRevert(abi.encodeWithSelector(SwapPool.OutputTooLow.selector, 0, 1));
        pool.getAmountOut(address(quote), 1);
    }

    /* Which reason comes first, for a page that shows it before signing */

    function test_swap_namesTheDeadlineFirst() public {
        vm.expectRevert(abi.encodeWithSelector(SwapPool.Expired.selector, START - 1));
        vm.prank(alice);
        pool.swap(address(quote), 0, 0, START - 1);
    }

    function test_swap_namesTheSizeBeforeTheMissingMinimum() public {
        _expectTooLarge(LARGEST_QUOTE + 1, LARGEST_QUOTE);
        vm.prank(alice);
        pool.swap(address(quote), LARGEST_QUOTE + 1, 0, START);
    }

    function test_swap_namesThePauseBeforeAnyOtherReason() public {
        vm.prank(owner);
        pool.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vm.prank(alice);
        pool.swap(address(quote), 0, 0, START - 1);
    }

    function test_preview_namesAnUnknownTokenBeforeAZeroAmount() public {
        vm.expectRevert(abi.encodeWithSelector(SwapPool.UnknownToken.selector, address(0xBEEF)));
        pool.getAmountOut(address(0xBEEF), 0);
    }

    function test_preview_namesAZeroAmountBeforeAnEmptyPool() public {
        SwapPool empty = new SwapPool(base, quote, 200, owner);
        vm.expectRevert(SwapPool.ZeroAmount.selector);
        empty.getAmountOut(address(quote), 0);
    }

    function test_swap_sellEmitsTradeAndNewReserves() public {
        vm.expectEmit(address(pool));
        emit SwapPool.Swap(
            alice,
            address(base),
            100 ether,
            OUT_FOR_100_BASE,
            DeployConfig.POOL_BASE + 100 ether,
            DeployConfig.POOL_QUOTE - OUT_FOR_100_BASE
        );
        _swap(alice, base, 100 ether);
    }

    function test_swap_withoutApprovalChangesNothing() public {
        vm.startPrank(alice);
        quote.approve(address(pool), 0);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(pool), 0, 1 ether)
        );
        pool.swap(address(quote), 1 ether, 1, START);
        vm.stopPrank();
        assertEq(pool.quoteReserve(), DeployConfig.POOL_QUOTE);
        assertEq(pool.baseReserve(), DeployConfig.POOL_BASE);
    }

    function test_swap_refusesReentry() public {
        (ReentrantToken hostile, SwapPool target) = _hostilePool();
        vm.prank(alice);
        hostile.approve(address(target), type(uint256).max);
        hostile.attack(target);

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(alice);
        target.swap(address(hostile), 1 ether, 1, START);
    }

    function test_addLiquidity_refusesATradeFromInsideIt() public {
        (ReentrantToken hostile, SwapPool target) = _hostilePool();
        hostile.attack(target);

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(owner);
        target.addLiquidity(1 ether, 1 ether);
    }

    /* Owner controls */

    function test_pause_stopsTradingUntilUnpaused() public {
        vm.prank(owner);
        pool.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        vm.prank(alice);
        pool.swap(address(quote), 1 ether, 1, START);

        vm.prank(owner);
        pool.unpause();
        assertGt(_swap(alice, quote, 1 ether), 0);
    }

    function test_pause_onlyOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        pool.pause();
    }

    function test_unpause_onlyOwner() public {
        vm.prank(owner);
        pool.pause();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        pool.unpause();
    }

    function test_setMaxTrade_changesTheLimitAndEmits() public {
        vm.expectEmit(address(pool));
        emit SwapPool.MaxTradeChanged(200, 100);
        vm.prank(owner);
        pool.setMaxTradeBps(100);
        assertEq(pool.maxAmountIn(address(quote)), LARGEST_QUOTE / 2);
    }

    function test_setMaxTrade_staysWithinItsBounds() public {
        vm.startPrank(owner);
        pool.setMaxTradeBps(1);
        pool.setMaxTradeBps(1_000);
        vm.expectRevert(abi.encodeWithSelector(SwapPool.InvalidLimit.selector, 0));
        pool.setMaxTradeBps(0);
        vm.expectRevert(abi.encodeWithSelector(SwapPool.InvalidLimit.selector, 1_001));
        pool.setMaxTradeBps(1_001);
        vm.stopPrank();
    }

    function test_setMaxTrade_onlyOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        pool.setMaxTradeBps(1_000);
    }

    function test_ownership_movesOnlyAfterTheNewOwnerAccepts() public {
        vm.prank(owner);
        pool.transferOwnership(bob);
        assertEq(pool.owner(), owner);
        vm.prank(bob);
        pool.acceptOwnership();
        assertEq(pool.owner(), bob);
    }

    function test_ownership_cannotBeGivenUp() public {
        vm.expectRevert(SwapPool.OwnerRequired.selector);
        vm.prank(owner);
        pool.renounceOwnership();
        assertEq(pool.owner(), owner);
    }

    function test_tokensSentStraightToThePoolChangeNothing() public {
        uint256 quoted = pool.getAmountOut(address(quote), 250 ether);
        vm.prank(bob);
        assertTrue(base.transfer(address(pool), 50_000 ether));
        assertEq(pool.getAmountOut(address(quote), 250 ether), quoted);
        assertEq(pool.baseReserve(), DeployConfig.POOL_BASE);
    }

    /// @dev A filled pool whose base token is hostile; the hostile token holds funds to trade with.
    function _hostilePool() private returns (ReentrantToken hostile, SwapPool target) {
        hostile = new ReentrantToken();
        target = new SwapPool(hostile, quote, 200, owner);
        hostile.mint(owner, 1_000 ether);
        vm.startPrank(owner);
        hostile.approve(address(target), type(uint256).max);
        quote.approve(address(target), type(uint256).max);
        target.addLiquidity(900 ether, 900 ether);
        vm.stopPrank();
        hostile.mint(alice, 10 ether);
        hostile.mint(address(hostile), 10 ether);
    }

    function _expectTooLarge(uint256 amountIn, uint256 maximum) private {
        vm.expectRevert(abi.encodeWithSelector(SwapPool.TradeTooLarge.selector, amountIn, maximum));
    }

    function _assertReservesMatchBalances() private view {
        assertEq(pool.baseReserve(), base.balanceOf(address(pool)));
        assertEq(pool.quoteReserve(), quote.balanceOf(address(pool)));
    }
}
