// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Script} from "forge-std/Script.sol";
import {DemoToken} from "../contracts/DemoToken.sol";
import {Faucet} from "../contracts/Faucet.sol";
import {SwapPool} from "../contracts/SwapPool.sol";
import {DeployConfig} from "./DeployConfig.sol";

/// @notice Deploys the tokens, the pool and the faucet, and fills the pool. Test networks only.
/// @dev Each step is its own transaction: send with `--slow`, so a failed step stops the ones after it, some of
///      which cannot be undone. If a run stops part way, finish it with `--resume`, then check the result.
contract Deploy is Script {
    error ChainNotAllowed(uint256 chainId);

    function run() external returns (DemoToken base, DemoToken quote, SwapPool pool, Faucet faucet) {
        _requireAllowed(block.chainid);
        // The tool's settings can change `block.chainid`; the node's own answer decides where transactions go.
        _requireAllowed(_nodeChainId());

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        base = new DemoToken(DeployConfig.BASE_NAME, DeployConfig.BASE_SYMBOL, deployer);
        quote = new DemoToken(DeployConfig.QUOTE_NAME, DeployConfig.QUOTE_SYMBOL, deployer);
        pool = new SwapPool(base, quote, DeployConfig.MAX_TRADE_BPS, deployer);
        faucet = new Faucet(base, quote, DeployConfig.FAUCET_BASE, DeployConfig.FAUCET_QUOTE);

        base.grantRole(base.MINTER_ROLE(), address(faucet));
        quote.grantRole(quote.MINTER_ROLE(), address(faucet));

        // The deployer creates the pool's tokens and a repair reserve, then gives up both rights: to create
        // tokens, and to let others.
        base.grantRole(base.MINTER_ROLE(), deployer);
        quote.grantRole(quote.MINTER_ROLE(), deployer);
        base.mint(deployer, DeployConfig.POOL_BASE + DeployConfig.REPAIR_BASE);
        quote.mint(deployer, DeployConfig.POOL_QUOTE + DeployConfig.REPAIR_QUOTE);
        base.renounceRole(base.MINTER_ROLE(), deployer);
        quote.renounceRole(quote.MINTER_ROLE(), deployer);
        base.renounceRole(base.DEFAULT_ADMIN_ROLE(), deployer);
        quote.renounceRole(quote.DEFAULT_ADMIN_ROLE(), deployer);

        base.approve(address(pool), DeployConfig.POOL_BASE);
        quote.approve(address(pool), DeployConfig.POOL_QUOTE);
        pool.addLiquidity(DeployConfig.POOL_BASE, DeployConfig.POOL_QUOTE);

        vm.stopBroadcast();
    }

    /// @notice The chain id the connected node reports. Without a node the script stops here.
    function _nodeChainId() internal virtual returns (uint256) {
        return _toNumber(vm.rpc("eth_chainId", "[]"));
    }

    /// @dev The node's number arrives as bytes, the highest first.
    function _toNumber(bytes memory answer) internal pure returns (uint256 number) {
        for (uint256 i = 0; i < answer.length; i++) {
            number = (number << 8) | uint8(answer[i]);
        }
    }

    function _requireAllowed(uint256 chainId) private pure {
        if (!DeployConfig.isAllowedChain(chainId)) revert ChainNotAllowed(chainId);
    }
}
