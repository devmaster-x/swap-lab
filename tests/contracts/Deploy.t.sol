// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {DemoToken} from "../../contracts/DemoToken.sol";
import {Faucet} from "../../contracts/Faucet.sol";
import {SwapPool} from "../../contracts/SwapPool.sol";
import {Deploy} from "../../scripts/Deploy.s.sol";
import {DeployConfig} from "../../scripts/DeployConfig.sol";

/// @notice The deployment script with the node's answer set by the test, as tests have no node.
contract DeployWithNode is Deploy {
    uint256 private nodeId;

    function setNodeId(uint256 id) external {
        nodeId = id;
    }

    function toNumber(bytes memory answer) external pure returns (uint256) {
        return _toNumber(answer);
    }

    function _nodeChainId() internal view override returns (uint256) {
        return nodeId;
    }
}

contract DeployTest is Test {
    function test_deploy_fillsThePoolAndSetsTheRights() public {
        (DemoToken base, DemoToken quote, SwapPool pool, Faucet faucet) = _script(DeployConfig.LOCAL_CHAIN).run();

        address deployer = pool.owner();
        assertEq(pool.baseReserve(), DeployConfig.POOL_BASE);
        assertEq(pool.quoteReserve(), DeployConfig.POOL_QUOTE);
        assertEq(pool.maxTradeBps(), DeployConfig.MAX_TRADE_BPS);
        assertEq(base.totalSupply(), DeployConfig.POOL_BASE + DeployConfig.REPAIR_BASE);
        assertEq(quote.totalSupply(), DeployConfig.POOL_QUOTE + DeployConfig.REPAIR_QUOTE);
        assertEq(base.balanceOf(deployer), DeployConfig.REPAIR_BASE);
        assertEq(quote.balanceOf(deployer), DeployConfig.REPAIR_QUOTE);
        assertTrue(base.hasRole(base.MINTER_ROLE(), address(faucet)));
        assertTrue(quote.hasRole(quote.MINTER_ROLE(), address(faucet)));
        _assertNoRights(base, deployer);
        _assertNoRights(quote, deployer);

        vm.prank(makeAddr("visitor"));
        faucet.claim();
    }

    function test_deploy_leavesNobodyAbleToAllowNewMinters() public {
        (DemoToken base, DemoToken quote, SwapPool pool,) = _script(DeployConfig.LOCAL_CHAIN).run();
        address deployer = pool.owner();
        DemoToken[2] memory tokens = [base, quote];
        for (uint256 i = 0; i < tokens.length; i++) {
            bytes32 minter = tokens[i].MINTER_ROLE();
            bytes32 admin = tokens[i].DEFAULT_ADMIN_ROLE();
            vm.expectRevert(
                abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, deployer, admin)
            );
            vm.prank(deployer);
            tokens[i].grantRole(minter, deployer);
        }
    }

    /// @dev Roles cannot be listed on the chain, so every grant and removal made during the deployment is followed.
    function test_deploy_leavesOnlyTheFaucetAbleToCreateTokens() public {
        DeployWithNode script = _script(DeployConfig.LOCAL_CHAIN);
        vm.recordLogs();
        (DemoToken base, DemoToken quote,, Faucet faucet) = script.run();
        Vm.Log[] memory logs = vm.getRecordedLogs();

        address[2] memory tokens = [address(base), address(quote)];
        for (uint256 t = 0; t < tokens.length; t++) {
            uint256 holders;
            for (uint256 i = 0; i < logs.length; i++) {
                if (logs[i].emitter != tokens[t]) continue;
                bytes32 kind = logs[i].topics[0];
                if (kind != IAccessControl.RoleGranted.selector && kind != IAccessControl.RoleRevoked.selector) {
                    continue;
                }
                bytes32 role = logs[i].topics[1];
                address account = address(uint160(uint256(logs[i].topics[2])));
                // Whoever was ever given a role either lost it again or is the faucet holding the right to create.
                if (DemoToken(tokens[t]).hasRole(role, account)) {
                    assertEq(account, address(faucet));
                    assertEq(role, base.MINTER_ROLE());
                    holders++;
                }
            }
            assertEq(holders, 1);
        }
    }

    function test_owner_canBringThePriceBackDownAfterRepeatedPurchases() public {
        _assertPriceCanBeRestored(true);
    }

    function test_owner_canBringThePriceBackUpAfterRepeatedSales() public {
        _assertPriceCanBeRestored(false);
    }

    function test_toNumber_readsTheNodesAnswer() public {
        DeployWithNode script = new DeployWithNode();
        assertEq(script.toNumber(hex"7a69"), 31_337);
        assertEq(script.toNumber(hex"014a34"), 84_532);
        assertEq(script.toNumber(hex"2105"), 8453);
        assertEq(script.toNumber(hex"01"), 1);
        assertEq(script.toNumber(hex""), 0);
    }

    function test_deploy_allowsTheTestNetwork() public {
        _script(DeployConfig.BASE_SEPOLIA).run();
    }

    function test_deploy_refusesKnownMainNetworks() public {
        DeployWithNode script = new DeployWithNode();
        uint256[12] memory refused = _otherChains();
        for (uint256 i = 0; i < refused.length; i++) {
            vm.chainId(refused[i]);
            script.setNodeId(refused[i]);
            vm.expectRevert(abi.encodeWithSelector(Deploy.ChainNotAllowed.selector, refused[i]));
            script.run();
        }
    }

    function test_deploy_refusesWhenOnlyTheNodeIsOnAnotherChain() public {
        DeployWithNode script = _script(DeployConfig.BASE_SEPOLIA);
        script.setNodeId(8453);
        vm.expectRevert(abi.encodeWithSelector(Deploy.ChainNotAllowed.selector, 8453));
        script.run();
    }

    function test_deploy_refusesWhenOnlyTheToolIsOnAnotherChain() public {
        DeployWithNode script = _script(DeployConfig.BASE_SEPOLIA);
        vm.chainId(8453);
        vm.expectRevert(abi.encodeWithSelector(Deploy.ChainNotAllowed.selector, 8453));
        script.run();
    }

    function test_allowedChains_excludeKnownMainNetworks() public pure {
        uint256[12] memory refused = _otherChains();
        for (uint256 i = 0; i < refused.length; i++) {
            assertFalse(DeployConfig.isAllowedChain(refused[i]));
        }
    }

    /// @dev Many runs: the numbers written in the code are among the ones tried, so an added chain is found.
    /// forge-config: default.fuzz.runs = 20000
    function testFuzz_onlyTheTwoListedChainsAreAllowed(uint256 chainId) public pure {
        bool listed = chainId == 31_337 || chainId == 84_532;
        assertEq(DeployConfig.isAllowedChain(chainId), listed);
    }

    /// @dev Forty wallets claim and trade one way until their funds are gone, then the owner adds to the pool.
    function _assertPriceCanBeRestored(bool attackerBuys) private {
        (DemoToken base, DemoToken quote, SwapPool pool, Faucet faucet) = _script(DeployConfig.LOCAL_CHAIN).run();
        DemoToken paid = attackerBuys ? quote : base;
        uint256 startPrice = _price(pool);

        for (uint256 i = 0; i < 40; i++) {
            address wallet = vm.addr(1_000 + i);
            vm.startPrank(wallet);
            faucet.claim();
            paid.approve(address(pool), type(uint256).max);
            while (paid.balanceOf(wallet) > 1 ether) {
                uint256 amount = pool.maxAmountIn(address(paid));
                if (paid.balanceOf(wallet) < amount) amount = paid.balanceOf(wallet);
                pool.swap(address(paid), amount, 1, block.timestamp);
            }
            vm.stopPrank();
        }
        uint256 movedPrice = _price(pool);
        // A claim holds far more quote tokens than base tokens by value, so purchases move the price further.
        if (attackerBuys) assertGt(movedPrice, startPrice * 2);
        else assertLt(movedPrice, startPrice * 3 / 4);

        // One side gets what is missing for the old ratio, the other the smallest unit the pool accepts.
        uint256 addBase = 1;
        uint256 addQuote = 1;
        if (attackerBuys) addBase = pool.quoteReserve() * 1 ether / startPrice - pool.baseReserve();
        else addQuote = pool.baseReserve() * startPrice / 1 ether - pool.quoteReserve();

        vm.startPrank(pool.owner());
        base.approve(address(pool), addBase);
        quote.approve(address(pool), addQuote);
        pool.addLiquidity(addBase, addQuote);
        vm.stopPrank();
        assertApproxEqRel(_price(pool), startPrice, 1e12);
    }

    /// @dev Quote tokens for one base token, with eighteen decimals.
    function _price(SwapPool pool) private view returns (uint256) {
        return pool.quoteReserve() * 1 ether / pool.baseReserve();
    }

    function _script(uint256 chainId) private returns (DeployWithNode script) {
        script = new DeployWithNode();
        vm.chainId(chainId);
        script.setNodeId(chainId);
    }

    function _assertNoRights(DemoToken token, address account) private view {
        assertFalse(token.hasRole(token.MINTER_ROLE(), account));
        assertFalse(token.hasRole(token.DEFAULT_ADMIN_ROLE(), account));
    }

    /// @dev Ethereum, Optimism, BNB Chain, Gnosis, Polygon, Fantom, zkSync, Base, Arbitrum One,
    ///      Avalanche, Linea, and the Ethereum test network the project does not use.
    function _otherChains() private pure returns (uint256[12] memory) {
        return [uint256(1), 10, 56, 100, 137, 250, 324, 8453, 42161, 43114, 59144, 11155111];
    }
}
