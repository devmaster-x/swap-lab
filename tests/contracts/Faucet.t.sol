// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {DemoToken} from "../../contracts/DemoToken.sol";
import {Faucet} from "../../contracts/Faucet.sol";
import {DeployConfig} from "../../scripts/DeployConfig.sol";
import {PoolFixture} from "./PoolFixture.sol";

contract FaucetTest is PoolFixture {
    address private visitor = makeAddr("visitor");

    function test_claim_givesBothTokensAndEmits() public {
        assertEq(faucet.nextClaimAt(visitor), 0);
        vm.expectEmit(address(faucet));
        emit Faucet.Claimed(visitor, DeployConfig.FAUCET_BASE, DeployConfig.FAUCET_QUOTE);
        vm.prank(visitor);
        faucet.claim();
        assertEq(base.balanceOf(visitor), DeployConfig.FAUCET_BASE);
        assertEq(quote.balanceOf(visitor), DeployConfig.FAUCET_QUOTE);
        assertEq(faucet.nextClaimAt(visitor), START + 1 days);
    }

    function test_claim_refusedUntilTheDayHasPassed() public {
        vm.startPrank(visitor);
        faucet.claim();
        vm.warp(START + 1 days - 1);
        vm.expectRevert(abi.encodeWithSelector(Faucet.ClaimTooSoon.selector, START + 1 days));
        faucet.claim();
        vm.warp(START + 1 days);
        faucet.claim();
        vm.stopPrank();
        assertEq(base.balanceOf(visitor), 2 * DeployConfig.FAUCET_BASE);
    }

    function test_claim_isCountedPerWallet() public {
        vm.prank(visitor);
        faucet.claim();
        vm.prank(makeAddr("second"));
        faucet.claim();
    }

    function test_claim_failsWithoutTheMinterRole() public {
        Faucet stranger = new Faucet(base, quote, 1 ether, 1 ether);
        vm.expectRevert(_missingRole(address(stranger)));
        vm.prank(visitor);
        stranger.claim();
    }

    function test_constructor_refusesBadSettings() public {
        vm.expectRevert(Faucet.InvalidSetup.selector);
        new Faucet(DemoToken(address(0)), quote, 1, 1);
        vm.expectRevert(Faucet.InvalidSetup.selector);
        new Faucet(base, DemoToken(address(0)), 1, 1);
        vm.expectRevert(Faucet.InvalidSetup.selector);
        new Faucet(base, base, 1, 1);
        vm.expectRevert(Faucet.InvalidSetup.selector);
        new Faucet(base, quote, 0, 1);
        vm.expectRevert(Faucet.InvalidSetup.selector);
        new Faucet(base, quote, 1, 0);
    }

    function test_mint_onlyWithTheMinterRole() public {
        vm.expectRevert(_missingRole(visitor));
        vm.prank(visitor);
        base.mint(visitor, 1 ether);
    }

    function test_mint_stopsWhenTheRoleIsTakenAway() public {
        bytes32 role = base.MINTER_ROLE();
        vm.prank(owner);
        base.revokeRole(role, address(faucet));
        vm.expectRevert(_missingRole(address(faucet)));
        vm.prank(visitor);
        faucet.claim();
    }

    function test_token_refusesZeroAdmin() public {
        vm.expectRevert(DemoToken.ZeroAdmin.selector);
        new DemoToken("Name", "SYM", address(0));
    }

    function _missingRole(address account) private view returns (bytes memory) {
        return
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, account, base.MINTER_ROLE()
            );
    }
}
