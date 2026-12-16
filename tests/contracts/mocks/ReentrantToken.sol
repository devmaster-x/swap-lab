// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {SwapPool} from "../../../contracts/SwapPool.sol";

/// @notice A hostile token: while the pool pulls it, it calls the pool again.
contract ReentrantToken is ERC20 {
    SwapPool private target;

    constructor() ERC20("Hostile", "BAD") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function attack(SwapPool pool) external {
        target = pool;
        _approve(address(this), address(pool), type(uint256).max);
    }

    function transferFrom(address from, address to, uint256 amount) public override returns (bool) {
        if (address(target) != address(0) && from != address(this)) {
            target.swap(address(this), 1 ether, 1, block.timestamp);
        }
        return super.transferFrom(from, to, amount);
    }
}
