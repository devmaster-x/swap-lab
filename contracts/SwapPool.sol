// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title One constant-product pool for two demo tokens, with safety limits.
/// @notice Made for test networks and not audited. Only the owner adds liquidity. There is no way to withdraw it:
///         tokens leave the pool only through trades.
/// @dev Prices come from the stored reserves, so tokens sent straight to the pool change nothing.
///      Supports plain ERC-20 tokens only: no transfer fees and no changing balances.
///      The size limit is for one trade. Repeated trades can still move the price a long way.
///      The owner may add the two tokens in any ratio, which changes the price; `LiquidityAdded` shows it.
contract SwapPool is Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;
    /// @notice Kept in the pool on every trade: 0.3%.
    uint256 public constant FEE_BPS = 30;
    /// @notice The owner cannot allow a single trade above 10% of a reserve.
    uint256 public constant MAX_TRADE_CEILING_BPS = 1_000;

    IERC20 public immutable baseToken;
    IERC20 public immutable quoteToken;

    uint256 public baseReserve;
    uint256 public quoteReserve;
    /// @notice The largest single trade, as a share of the reserve being paid into.
    uint256 public maxTradeBps;

    event LiquidityAdded(uint256 baseAmount, uint256 quoteAmount, uint256 baseReserve, uint256 quoteReserve);
    event Swap(
        address indexed trader,
        address indexed tokenIn,
        uint256 amountIn,
        uint256 amountOut,
        uint256 baseReserve,
        uint256 quoteReserve
    );
    event MaxTradeChanged(uint256 previousBps, uint256 newBps);

    error InvalidTokens();
    error InvalidLimit(uint256 bps);
    error Expired(uint256 deadline);
    error MinimumRequired();
    error UnknownToken(address token);
    error ZeroAmount();
    error EmptyPool();
    error TradeTooLarge(uint256 amountIn, uint256 maximum);
    error OutputTooLow(uint256 amountOut, uint256 minimum);
    error OwnerRequired();

    constructor(IERC20 base_, IERC20 quote_, uint256 maxTradeBps_, address owner_) Ownable(owner_) {
        if (address(base_) == address(0) || address(quote_) == address(0) || address(base_) == address(quote_)) {
            revert InvalidTokens();
        }
        baseToken = base_;
        quoteToken = quote_;
        _setMaxTrade(maxTradeBps_);
    }

    function addLiquidity(uint256 baseAmount, uint256 quoteAmount) external nonReentrant onlyOwner {
        if (baseAmount == 0 || quoteAmount == 0) revert ZeroAmount();
        baseReserve += baseAmount;
        quoteReserve += quoteAmount;
        emit LiquidityAdded(baseAmount, quoteAmount, baseReserve, quoteReserve);
        baseToken.safeTransferFrom(msg.sender, address(this), baseAmount);
        quoteToken.safeTransferFrom(msg.sender, address(this), quoteAmount);
    }

    /// @notice Trades `amountIn` of one token for the other.
    /// @param minAmountOut The trade is refused if it would pay out less. Must be above zero.
    /// @param deadline The last block time at which the trade may run.
    function swap(address tokenIn, uint256 amountIn, uint256 minAmountOut, uint256 deadline)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 amountOut)
    {
        // A block time a few seconds off is acceptable for a deadline measured in minutes.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert Expired(deadline);
        // The trade itself is judged first, so a trade that is too large says so whatever minimum came with it.
        amountOut = getAmountOut(tokenIn, amountIn);
        if (minAmountOut == 0) revert MinimumRequired();
        if (amountOut < minAmountOut) revert OutputTooLow(amountOut, minAmountOut);

        bool paysBase = tokenIn == address(baseToken);
        if (paysBase) {
            baseReserve += amountIn;
            quoteReserve -= amountOut;
        } else {
            quoteReserve += amountIn;
            baseReserve -= amountOut;
        }
        emit Swap(msg.sender, tokenIn, amountIn, amountOut, baseReserve, quoteReserve);

        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        (paysBase ? quoteToken : baseToken).safeTransfer(msg.sender, amountOut);
    }

    /// @notice What a trade would pay out now. Refuses an unknown token, a bad size or an empty pool as `swap` does.
    /// @dev Does not look at the pause switch (read `paused()`), the deadline, the minimum, or the trader's
    ///      balance and approval.
    function getAmountOut(address tokenIn, uint256 amountIn) public view returns (uint256 amountOut) {
        (uint256 reserveIn, uint256 reserveOut) = _reserves(tokenIn);
        if (amountIn == 0) revert ZeroAmount();
        if (reserveIn == 0 || reserveOut == 0) revert EmptyPool();
        // Checked before the multiplication, so a huge amount gets this reason and not an overflow.
        uint256 maximum = _largestTrade(reserveIn);
        if (amountIn > maximum) revert TradeTooLarge(amountIn, maximum);
        uint256 afterFee = amountIn * (BPS - FEE_BPS);
        amountOut = afterFee * reserveOut / (reserveIn * BPS + afterFee);
        if (amountOut == 0) revert OutputTooLow(0, 1);
    }

    /// @notice The largest amount of `tokenIn` one trade may pay in now.
    function maxAmountIn(address tokenIn) external view returns (uint256) {
        (uint256 reserveIn,) = _reserves(tokenIn);
        return _largestTrade(reserveIn);
    }

    function setMaxTradeBps(uint256 bps) external onlyOwner {
        _setMaxTrade(bps);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice The pool always keeps an owner: without one, a paused pool could never trade again.
    function renounceOwnership() public pure override {
        revert OwnerRequired();
    }

    function _setMaxTrade(uint256 bps) private {
        if (bps == 0 || bps > MAX_TRADE_CEILING_BPS) revert InvalidLimit(bps);
        uint256 previous = maxTradeBps;
        maxTradeBps = bps;
        emit MaxTradeChanged(previous, bps);
    }

    function _largestTrade(uint256 reserveIn) private view returns (uint256) {
        return reserveIn * maxTradeBps / BPS;
    }

    function _reserves(address tokenIn) private view returns (uint256 reserveIn, uint256 reserveOut) {
        if (tokenIn == address(baseToken)) return (baseReserve, quoteReserve);
        if (tokenIn == address(quoteToken)) return (quoteReserve, baseReserve);
        revert UnknownToken(tokenIn);
    }
}
