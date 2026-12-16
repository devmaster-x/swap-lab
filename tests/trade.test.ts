import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ChainMismatchError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  InsufficientFundsError,
  TransactionExecutionError,
  UserRejectedRequestError,
} from "viem";
import { foundry } from "viem/chains";
import { poolAbi } from "../consts/abi.ts";
import { findNetwork, NETWORKS } from "../consts/networks.ts";
import { DEADLINE_SECONDS } from "../consts/trade.ts";
import { tradeDeadline } from "../modules/trade/deadline.ts";
import { nextStep, type TradeSituation } from "../modules/trade/next-step.ts";
import { transactionOutcome } from "../modules/trade/outcome.ts";
import { feeAmount, minimumReceived, parseAmount, priceImpact } from "../modules/trade/quote.ts";
import { readRefusal, refusalMessage } from "../modules/trade/refusal.ts";

const ONE = 10n ** 18n;
const CONTEXT = { paySymbol: "DUSD", nowMs: 0 };

test("a typed amount keeps every digit", () => {
  const values: Array<[string, bigint]> = [
    ["25", 25n * ONE],
    [" 25.5 ", 25n * ONE + ONE / 2n],
    [".5", ONE / 2n],
    ["7.", 7n * ONE],
    ["0.000000000000000001", 1n],
    ["123456789012.000000000000000001", 123_456_789_012n * ONE + 1n],
  ];
  for (const [text, value] of values) assert.deepEqual(parseAmount(text, 18), { value }, text);
});

test("anything that is not a plain amount is refused", () => {
  assert.deepEqual(parseAmount("  ", 18), { problem: "empty" });
  for (const text of ["-1", "+1", "1,5", "1e3", "0x10", ".", "1.2.3", "ten", "Infinity", "9".repeat(31)]) {
    assert.deepEqual(parseAmount(text, 18), { problem: "invalid" }, text);
  }
  assert.deepEqual(parseAmount("0.0000000000000000001", 18), { problem: "too-precise" });
});

test("the minimum, the fee and the price impact follow the pool's arithmetic", () => {
  assert.equal(minimumReceived(1_000n, 50n), 995n);
  assert.equal(minimumReceived(199n, 50n), 198n);
  assert.equal(feeAmount(250n * ONE, 30n), (75n * ONE) / 100n);
  // 250 paid into a reserve of 204,310 after a 0.3% fee.
  assert.ok(Math.abs(priceImpact(250n * ONE, 204_310n * ONE, 30n) - 249.25 / (204_310 + 249.25)) < 1e-8);
  assert.equal(priceImpact(0n, 0n, 30n), 0);
});

function reverted(errorName: "TradeTooLarge" | "OutputTooLow" | "EnforcedPause", args?: readonly [bigint, bigint]) {
  const data = encodeErrorResult({ abi: poolAbi, errorName, args } as Parameters<typeof encodeErrorResult>[0]);
  const cause = new ContractFunctionRevertedError({ abi: poolAbi, data, functionName: "swap" });
  const call = ["0x0000000000000000000000000000000000000001", 1n, 1n, 1n];
  return new ContractFunctionExecutionError(cause, { abi: poolAbi, functionName: "swap", args: call });
}

test("the contract's own reason is found inside the library's error", () => {
  const refusal = readRefusal(reverted("TradeTooLarge", [5_000n * ONE, 4_086n * ONE + ONE / 5n]));
  assert.deepEqual([refusal.kind, refusal.kind === "contract" && refusal.name], ["contract", "TradeTooLarge"]);
  assert.equal(refusalMessage(refusal, CONTEXT), "Too large: one trade may use at most 4,086.20 DUSD.");
});

test("a trade that would pay nothing and a moved price are told apart", () => {
  const nothing = refusalMessage(readRefusal(reverted("OutputTooLow", [0n, 1n])), CONTEXT);
  const moved = refusalMessage(readRefusal(reverted("OutputTooLow", [5n, 6n])), CONTEXT);
  assert.match(nothing, /Amount too small/);
  assert.match(moved, /The price moved/);
  assert.match(refusalMessage(readRefusal(reverted("EnforcedPause")), CONTEXT), /paused/);
});

test("a refusal by the wallet, a missing network fee and anything else have their own words", () => {
  const rejected = readRefusal(new UserRejectedRequestError(new Error("no")));
  assert.equal(rejected.kind, "rejected");
  assert.match(refusalMessage(rejected, CONTEXT), /Nothing was sent/);
  const poor = readRefusal(new InsufficientFundsError({}));
  assert.equal(poor.kind, "no-gas");
  assert.match(refusalMessage(poor, CONTEXT), /network fee/);
  assert.equal(readRefusal(new Error("socket closed")).kind, "other");
  assert.match(refusalMessage({ kind: "other" }, CONTEXT), /could not be checked/);
  assert.equal(
    refusalMessage({ kind: "contract", name: "toString", args: [] }, CONTEXT),
    "The contract would refuse this: toString.",
  );
});

test("every refusal a trade or a claim can meet has plain words", () => {
  const names = ["EnforcedPause", "TradeTooLarge", "OutputTooLow", "Expired", "MinimumRequired", "ZeroAmount",
    "EmptyPool", "UnknownToken", "ERC20InsufficientBalance", "ERC20InsufficientAllowance", "ClaimTooSoon"];
  for (const name of names) {
    const message = refusalMessage({ kind: "contract", name, args: [1n, 2n, 3n] }, CONTEXT);
    assert.ok(!message.includes(name), `${name}: ${message}`);
  }
});

test("a wallet on another network at the moment of sending is told that nothing was sent", () => {
  const cause = new ChainMismatchError({ chain: foundry, currentChainId: 1 });
  const error = new TransactionExecutionError(cause, { account: null, chain: foundry });
  const refusal = readRefusal(error);
  assert.equal(refusal.kind, "wrong-network");
  assert.equal(refusalMessage(refusal, CONTEXT), "Your wallet is on another network. Nothing was sent.");
});

test("a wrong clock on the visitor's computer cannot stretch the time limit", () => {
  const block = 1_000n;
  assert.equal(tradeDeadline(block, block + 86_400n, false), block + DEADLINE_SECONDS);
  assert.equal(tradeDeadline(block, block - 86_400n, false), block + DEADLINE_SECONDS);
});

test("on a chain that makes blocks only when asked, an old newest block does not expire the trade", () => {
  assert.equal(tradeDeadline(1_000n, 5_000n, true), 5_000n + DEADLINE_SECONDS);
  assert.equal(tradeDeadline(5_000n, 1_000n, true), 5_000n + DEADLINE_SECONDS);
});

test("only the public test network makes blocks by itself", () => {
  assert.deepEqual(NETWORKS.map((n) => [n.chainId, n.longestQuietMs === null]), [[31_337, true], [84_532, false]]);
  assert.ok((findNetwork(84_532)?.longestQuietMs ?? 0) >= 10_000);
});

test("only a faster copy of the asked transaction counts as done", () => {
  assert.equal(transactionOutcome("success"), "done");
  assert.equal(transactionOutcome("success", "repriced"), "done");
  assert.equal(transactionOutcome("success", "cancelled"), "cancelled");
  assert.equal(transactionOutcome("success", "replaced"), "cancelled");
  assert.equal(transactionOutcome("reverted"), "refused");
  assert.equal(transactionOutcome("reverted", "repriced"), "refused");
});

const ready: TradeSituation = {
  side: "buy",
  paySymbol: "DUSD",
  networkName: "Local test chain",
  amount: { value: 10n },
  connected: true,
  rightNetwork: true,
  paused: false,
  sizeProblem: null,
  balance: 100n,
  otherBalance: 0n,
  gas: 1n,
  allowance: 10n,
  tradeProblem: null,
};

const step = (changes: Partial<TradeSituation>) => {
  const { action, enabled, label, message } = nextStep({ ...ready, ...changes });
  return { action, enabled, label, text: message?.text ?? null };
};

test("with everything in order the button trades", () => {
  assert.deepEqual(step({}), { action: "swap", enabled: true, label: "Buy DEMO", text: null });
  assert.equal(step({ side: "sell" }).label, "Sell DEMO");
});

test("a visitor without a wallet is asked to connect and still sees why a trade would be refused", () => {
  const free = step({ connected: false });
  assert.deepEqual([free.action, free.enabled, free.text], ["connect", true, null]);
  assert.equal(step({ connected: false, sizeProblem: "Too large." }).text, "Too large.");
  assert.match(step({ connected: false, paused: true }).text ?? "", /paused/);
});

test("an unreadable network and a wallet that did not switch are both told", () => {
  assert.match(step({ connected: false, unreachable: true }).text ?? "", /could not be read/);
  assert.match(step({ rightNetwork: false }).text ?? "", /on another network/);
  assert.match(step({ rightNetwork: false, switchFailed: true }).text ?? "", /did not switch/);
});

test("a wallet on another network is asked to switch before anything else", () => {
  const wrong = step({ rightNetwork: false, paused: true, balance: 0n });
  assert.deepEqual([wrong.action, wrong.enabled, wrong.label], ["switch", true, "Switch to Local test chain"]);
});

test("the pause is told before every other reason", () => {
  const paused = step({ paused: true, amount: { problem: "empty" }, sizeProblem: "Too large.", balance: 0n });
  assert.deepEqual([paused.action, paused.enabled, paused.text], ["none", false, "Trading is paused by the owner."]);
});

test("each reason that blocks a trade is shown and nothing can be signed", () => {
  const cases: Array<[Partial<TradeSituation>, RegExp]> = [
    [{ amount: { problem: "empty" } }, /Enter an amount/],
    [{ amount: { problem: "invalid" } }, /Enter a number/],
    [{ amount: { problem: "too-precise" } }, /Too many digits/],
    [{ sizeProblem: "Too large." }, /Too large/],
    [{ unreachable: true }, /could not be read/],
    [{ gas: 0n }, /no test ETH/],
    [{ balance: 9n, otherBalance: 5n }, /Not enough DUSD/],
    [{ balance: 0n, otherBalance: 0n }, /Get test tokens/],
    [{ tradeProblem: "The price moved." }, /price moved/],
  ];
  for (const [changes, expected] of cases) {
    const result = step(changes);
    assert.deepEqual([result.action, result.enabled], ["none", false], JSON.stringify(Object.keys(changes)));
    assert.match(result.text ?? "", expected);
  }
});

test("nothing can be signed while a needed value is unknown", () => {
  const keys = ["paused", "sizeProblem", "balance", "otherBalance", "gas", "allowance", "tradeProblem"] as const;
  for (const key of keys) {
    const result = step({ [key]: undefined });
    assert.deepEqual([result.action, result.enabled, result.label], ["none", false, "Checking…"], key);
  }
});

test("the pool is first allowed to take the amount, whatever the trade check says before that", () => {
  const result = step({ allowance: 9n, tradeProblem: undefined });
  assert.deepEqual([result.action, result.enabled, result.label], ["approve", true, "Allow DUSD"]);
});
