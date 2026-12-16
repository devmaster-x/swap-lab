// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {DemoToken} from "../../contracts/DemoToken.sol";
import {Faucet} from "../../contracts/Faucet.sol";
import {SwapPool} from "../../contracts/SwapPool.sol";
import {DeployConfig} from "../../scripts/DeployConfig.sol";

/// @notice A filled pool with the deployment settings and two funded traders.
abstract contract PoolFixture is Test {
    uint256 internal constant START = 1_800_000_000;
    uint256 internal constant FUNDS = 1_000_000 ether;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    DemoToken internal base;
    DemoToken internal quote;
    SwapPool internal pool;
    Faucet internal faucet;

    function setUp() public virtual {
        vm.warp(START);
        vm.startPrank(owner);
        base = new DemoToken(DeployConfig.BASE_NAME, DeployConfig.BASE_SYMBOL, owner);
        quote = new DemoToken(DeployConfig.QUOTE_NAME, DeployConfig.QUOTE_SYMBOL, owner);
        pool = new SwapPool(base, quote, DeployConfig.MAX_TRADE_BPS, owner);
        faucet = new Faucet(base, quote, DeployConfig.FAUCET_BASE, DeployConfig.FAUCET_QUOTE);
        base.grantRole(base.MINTER_ROLE(), owner);
        quote.grantRole(quote.MINTER_ROLE(), owner);
        base.grantRole(base.MINTER_ROLE(), address(faucet));
        quote.grantRole(quote.MINTER_ROLE(), address(faucet));
        base.mint(owner, DeployConfig.POOL_BASE + FUNDS);
        quote.mint(owner, DeployConfig.POOL_QUOTE + FUNDS);
        base.approve(address(pool), type(uint256).max);
        quote.approve(address(pool), type(uint256).max);
        pool.addLiquidity(DeployConfig.POOL_BASE, DeployConfig.POOL_QUOTE);
        vm.stopPrank();
        _fund(alice);
        _fund(bob);
    }

    function _fund(address trader) internal {
        vm.startPrank(owner);
        base.mint(trader, FUNDS);
        quote.mint(trader, FUNDS);
        vm.stopPrank();
        vm.startPrank(trader);
        base.approve(address(pool), type(uint256).max);
        quote.approve(address(pool), type(uint256).max);
        vm.stopPrank();
    }

    function _swap(address trader, DemoToken tokenIn, uint256 amountIn) internal returns (uint256) {
        vm.prank(trader);
        return pool.swap(address(tokenIn), amountIn, 1, block.timestamp);
    }
}
