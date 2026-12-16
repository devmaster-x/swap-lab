/**
 * Proves the tests guard every protection: removes one at a time from a copy of the code and expects at
 * least one test to fail. Needs `forge` on the PATH for the contracts.
 *
 * A new protection is one new line in PROTECTIONS.
 *
 * Options: `--baseline` stops after the unchanged copies have passed their tests, which shows that the run
 * can start at all; `--suite=server` or `--suite=contracts` leaves the other suite out; `--limit=SECONDS` changes
 * how long one run of the tests may take (default ten minutes): a protection whose run takes longer is reported as
 * TIMED OUT, counts as not guarded, and the run goes on.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const WORK = path.join(ROOT, "cache", "protections");
/** How long one run of a suite's tests may take, unless `--limit` says otherwise. */
const DEFAULT_RUN_LIMIT_SEC = 600;

interface Suite {
  /** What the tests need, copied before anything is removed. Other libraries are found in the project. */
  copied: string[];
  command: [string, string[]];
  env: Record<string, string>;
  /** In the output when the changed code did not even load, which proves nothing about the tests. */
  broken: RegExp;
  /** In the output when a test ran and failed. */
  failing: RegExp;
}

const SUITES: Record<"contracts" | "server", Suite> = {
  contracts: {
    copied: ["contracts", "scripts", "tests/contracts", "foundry.toml", "node_modules/@openzeppelin", "node_modules/forge-std"],
    command: ["forge", ["test"]],
    // Fewer random runs than a normal test run: each protection needs a full run of its own.
    env: { FOUNDRY_FUZZ_RUNS: "200" },
    broken: /Compiler run failed|Compilation failed/i,
    failing: /\[FAIL/,
  },
  server: {
    copied: ["app", "components", "consts", "modules", "scripts", "utils", "tests", "proxy.ts"],
    command: [process.execPath, ["--disable-warning=ExperimentalWarning", "--test", "--test-reporter=tap", "tests/**/*.test.ts"]],
    env: {},
    broken: /SyntaxError|ERR_MODULE_NOT_FOUND|ERR_INVALID_TYPESCRIPT_SYNTAX/,
    failing: /^# fail [1-9]/m,
  },
};

const POOL = "contracts/SwapPool.sol";
const FAUCET = "contracts/Faucet.sol";
const TOKEN = "contracts/DemoToken.sol";
const DEPLOY = "scripts/Deploy.s.sol";
const CONFIG = "scripts/DeployConfig.sol";
const READER = "modules/reader/reader.ts";
const SERVICE = "modules/reader/service.ts";
const NODE = "modules/reader/viem-chain.ts";
const STORE = "modules/storage/repository.ts";
const API = "modules/api/server.ts";
const VISITORS = "modules/api/visitors.ts";
const PARAMS = "modules/api/params.ts";
const VIEWS = "modules/api/views.ts";
const HEALTH = "modules/health/reader-health.ts";
const STEP = "modules/trade/next-step.ts";
const QUOTE = "modules/trade/quote.ts";
const WEB = "consts/web.ts";
const HTTP = "utils/http.ts";
const REFUSAL = "modules/trade/refusal.ts";
const ASK = "modules/api/ask.ts";
const BUSY = "modules/api/busy-page.ts";
const ADDRESS = "utils/address.ts";
const LIVE = "modules/api/live.ts";
const CHECK = "modules/deployment/check.ts";
const WATCH = "modules/health/watch.ts";
const PLAN = "modules/demo-trader/plan.ts";
const TRADER = "consts/demo-trader.ts";

/** [name, file, code as written, code with the protection removed] */
const PROTECTIONS: Array<[string, string, string, string]> = [
  ["trade deadline", POOL, "if (block.timestamp > deadline) revert Expired(deadline);", ""],
  ["minimum is required", POOL, "if (minAmountOut == 0) revert MinimumRequired();", ""],
  ["minimum output", POOL, "if (amountOut < minAmountOut) revert OutputTooLow(amountOut, minAmountOut);", ""],
  ["largest trade", POOL, "if (amountIn > maximum) revert TradeTooLarge(amountIn, maximum);", ""],
  ["zero trade", POOL, "if (amountIn == 0) revert ZeroAmount();", ""],
  ["empty pool", POOL, "if (reserveIn == 0 || reserveOut == 0) revert EmptyPool();", ""],
  ["pause stops trades", POOL, "        whenNotPaused\n", ""],
  ["reentry guard on trades", POOL, "        nonReentrant\n", ""],
  ["pool fee", POOL, "FEE_BPS = 30;", "FEE_BPS = 0;"],
  ["unknown token", POOL, "revert UnknownToken(tokenIn);", "return (baseReserve, quoteReserve);"],
  ["owner only: add liquidity", POOL, "external nonReentrant onlyOwner {", "external nonReentrant {"],
  ["zero liquidity", POOL, "if (baseAmount == 0 || quoteAmount == 0) revert ZeroAmount();", ""],
  ["owner only: change limit", POOL, "setMaxTradeBps(uint256 bps) external onlyOwner", "setMaxTradeBps(uint256 bps) external"],
  ["owner only: pause", POOL, "function pause() external onlyOwner", "function pause() external"],
  ["owner only: unpause", POOL, "function unpause() external onlyOwner", "function unpause() external"],
  ["limit bounds", POOL, "if (bps == 0 || bps > MAX_TRADE_CEILING_BPS) revert InvalidLimit(bps);", ""],
  ["limit checked at deployment", POOL, "_setMaxTrade(maxTradeBps_);", "maxTradeBps = maxTradeBps_;"],
  ["pool: missing base token", POOL, "address(base_) == address(0) || ", ""],
  ["pool: missing quote token", POOL, "address(quote_) == address(0) || ", ""],
  ["pool: same token twice", POOL, " || address(base_) == address(quote_)", ""],
  ["claim cooldown", FAUCET, "if (block.timestamp < availableAt) revert ClaimTooSoon(availableAt);", ""],
  ["faucet: missing base token", FAUCET, "address(base_) == address(0) || ", ""],
  ["faucet: missing quote token", FAUCET, "address(quote_) == address(0) || ", ""],
  ["faucet: same token twice", FAUCET, " || address(base_) == address(quote_)", ""],
  ["faucet: no base amount", FAUCET, "baseAmount_ == 0 || ", ""],
  ["faucet: no quote amount", FAUCET, " || quoteAmount_ == 0", ""],
  ["minter role", TOKEN, "external onlyRole(MINTER_ROLE)", "external"],
  ["token admin required", TOKEN, "if (admin == address(0)) revert ZeroAdmin();", ""],
  ["reentry guard on liquidity", POOL, "external nonReentrant onlyOwner {", "external onlyOwner {"],
  ["payout of nothing refused", POOL, "if (amountOut == 0) revert OutputTooLow(0, 1);", ""],
  ["the pool keeps an owner", POOL, "revert OwnerRequired();", ""],
  ["chain checked in the tool", DEPLOY, "_requireAllowed(block.chainid);", ""],
  ["chain checked at the node", DEPLOY, "_requireAllowed(_nodeChainId());", ""],
  ["only the listed chains", CONFIG, "chainId == BASE_SEPOLIA;", "chainId == BASE_SEPOLIA || chainId == 8453;"],
  ["deployer gives up base minting", DEPLOY, "base.renounceRole(base.MINTER_ROLE(), deployer);", ""],
  ["deployer gives up quote minting", DEPLOY, "quote.renounceRole(quote.MINTER_ROLE(), deployer);", ""],
  ["deployer gives up base admin", DEPLOY, "base.renounceRole(base.DEFAULT_ADMIN_ROLE(), deployer);", ""],
  ["deployer gives up quote admin", DEPLOY, "quote.renounceRole(quote.DEFAULT_ADMIN_ROLE(), deployer);", ""],
  [
    "no other minter is left",
    DEPLOY,
    "base.renounceRole(base.DEFAULT_ADMIN_ROLE(), deployer);",
    "base.grantRole(base.MINTER_ROLE(), address(0xBAD));\n        base.renounceRole(base.DEFAULT_ADMIN_ROLE(), deployer);",
  ],
  ["the node's number is read whole", DEPLOY, "number = (number << 8) | uint8(answer[i]);", "number = uint8(answer[i]);"],
  [
    "owner keeps a repair reserve",
    DEPLOY,
    "base.mint(deployer, DeployConfig.POOL_BASE + DeployConfig.REPAIR_BASE);",
    "base.mint(deployer, DeployConfig.POOL_BASE);",
  ],
  ["replaced blocks are removed", READER, "const removed = removeAfter(db, after);", "const removed = 0;"],
  ["a deep replacement is read again", READER, "const after = comparable[low]?.blockNumber ?? startBlock - 1;", "const after = comparable[low]?.blockNumber ?? latest.blockNumber;"],
  ["the newest blocks are left until more follow", READER, "const settled = head - settleBlocks;", "const settled = head;"],
  ["the pool is asked what it holds at the last block", READER, "if (expected === null || sameReserves(expected, await chain.reservesAt(end.hash))) return;", "return;"],
  ["an earlier read that was short is read again", READER, "await chain.reservesAt(last.blockHash))) {\n    backToLastChange();\n  }", "await chain.reservesAt(last.blockHash))) {\n  }"],
  ["a short read keeps the earlier reads", READER, "if (last !== null && before !== null && !sameReserves(before, await chain.reservesAt(last.blockHash))) {", "if (last !== null) {"],
  ["the pool is asked about by the block's hash", NODE, "params: [{ to: deployment.pool, data }, block]", 'params: [{ to: deployment.pool, data }, "latest"]'],
  ["a reader is not called behind for blocks it leaves", "consts/config.ts", "{ min: settleBlocks + 1, max: 100_000 }", "{ min: 1, max: 100_000 }"],
  ["a changed store is not built on", STORE, "    requirePosition(db, read.previous);\n", ""],
  ["a removal is whole", "utils/db.ts", 'db.exec("ROLLBACK");', 'db.exec("COMMIT");'],
  ["the status never claims removed blocks", STORE, 'db.prepare("UPDATE reader_status SET read_block = min(read_block, ?)").run(blockNumber);', ""],
  ["old positions are thinned, not dropped", STORE, ").run(checkpointsKept, ANCHOR_SPACING, ANCHORS_KEPT);", ").run(checkpointsKept, ANCHOR_SPACING, 1);"],
  ["only the node's own words make a refused range", NODE, "const said = namesRangeLimit(err);", "const said = true;"],
  ["no answer from the node is not a refused range", NODE, "err.status !== undefined) return `${err.shortMessage} ${err.details}`;\n  return null;", "err.status !== undefined) return `${err.shortMessage} ${err.details}`;\n  return String(err);"],
  ["a failed request for events keeps the name the chain gave it", READER, "const events = await chain.events(from, to);", 'const events = await chain.events(from, to).catch((err: unknown) => {\n    throw new ReaderError("READER_RANGE_FAILED", String(err));\n  });'],
  ["smaller requests after a refused range", SERVICE, 'if (code === "READER_RANGE_FAILED") range = Math.max(1, Math.floor(range / 2));', ""],
  ["other failures keep the request size", SERVICE, 'if (code === "READER_RANGE_FAILED") range', "if (!passing) range"],
  ["a node saying range is a refused range", NODE, "String.raw`(?<!out of )\\branges?\\b`,", ""],
  ["the words out of range are not a refused range", NODE, "(?<!out of )", ""],
  ["a node saying response size is a refused range", NODE, "String.raw`\\bresponse size\\b`,", ""],
  ["a node saying more than so many results is a refused range", NODE, "String.raw`\\bmore than [\\d,]+ (?:results|logs|events)\\b`,", ""],
  ["a node saying too many results is a refused range", NODE, "String.raw`\\btoo many (?:results|logs|events)\\b`,", ""],
  ["a node saying max results is a refused range", NODE, "String.raw`\\bmax(?:imum)? (?:results|logs|events)\\b`,", ""],
  ["a node saying block count is a refused range", NODE, "String.raw`\\bblock count\\b`,", ""],
  ["a node saying blocks requested is a refused range", NODE, "String.raw`\\bblocks? requested\\b`,", ""],
  ["a node saying exceeds the maximum is a refused range", NODE, "String.raw`\\bexceed(?:s|ed|ing)? (?:the )?(?:max(?:imum)?|allowed|[\\d,]+)\\b`,", ""],
  ["a request too large for the node is a refused range", NODE, "if (err instanceof HttpRequestError && err.status === TOO_LARGE_STATUS) return true;", ""],
  ["a refusal of who asks or how often is no refused range", NODE, "new Set([401, 403, 408, 429])", "new Set<number>()"],
  ["a request that got no answer has no words of the node's to read", NODE, "if (err instanceof HttpRequestError && err.status !== undefined) return `${err.shortMessage} ${err.details}`;", "if (err instanceof HttpRequestError) return `${err.shortMessage} ${err.details}`;"],
  ["a refusal of who asks or how often is not read for words of size", NODE, "if (err instanceof HttpRequestError && err.status !== undefined && NOT_ABOUT_SIZE_STATUSES.has(err.status)) return false;", ""],
  ["refusals in unknown words again and again are a refused range", NODE, "const guessed = unknownRefusals >= UNKNOWN_REFUSALS_BEFORE_SHRINKING;", "const guessed = false;"],
  ["a request of one block is never told to be made smaller", NODE, "!said && to > from && refusedRequest(err) ?", "!said && refusedRequest(err) ?"],
  ["a node in trouble is not counted as refusing a request", "modules/reader/viem-chain.ts", "err.status >= 400 && err.status < 500 && ", ""],
  ["a rate limit or an internal error is not counted as refusing a request", "modules/reader/viem-chain.ts", "&& !NOT_A_REFUSAL_RPC_CODES.has(err.code);", ";"],
  ["a refusal of who asks is not counted as refusing a request", "modules/reader/viem-chain.ts", "&& !NOT_ABOUT_SIZE_STATUSES.has(err.status);\n  }\n  return (err instanceof RpcError", ";\n  }\n  return (err instanceof RpcError"],
  ["a refusal in unknown words counts toward the range being too long", "modules/reader/viem-chain.ts", "!said && to > from && refusedRequest(err) ? unknownRefusals + 1 : 0;", "false;"],
  ["a failure of another kind ends the run of unknown refusals", NODE, "unknownRefusals + 1 : 0;", "unknownRefusals + 1 : unknownRefusals;"],
  ["a request that is read ends the run of unknown refusals", NODE, "      unknownRefusals = 0;\n      return decode(logs);", "      return decode(logs);"],
  ["a node that lacks the block is late, not failing", NODE, "if (NO_SUCH_BLOCK_WORDS.test(reply)) return new ReaderError(", "if (false) return new ReaderError("],
  ["a node on another chain is told", NODE, "if (NOT_CANONICAL_WORDS.test(reply)) return new ReaderError(", "if (false) return new ReaderError("],
  ["a late node is a passing failure", SERVICE, "\"READER_EVENTS_MISSING\", \"READER_NODE_LAGGING\"]);", "\"READER_EVENTS_MISSING\"]);"],
  ["a request to the node that fails is asked once more", "consts/programs.ts", "retryCount: 1", "retryCount: 0"],
  ["failures repeat so many times before they are an error", "consts/programs.ts", "REPEATS_BEFORE_ERROR = 5;", "REPEATS_BEFORE_ERROR = 50;"],
  ["a late node is looked at again after one interval", SERVICE, "const oneInterval = ONE_INTERVAL.has(code) && failures < REPEATS_BEFORE_ERROR;", "const oneInterval = false;"],
  ["a node that stays late is waited for longer and longer", SERVICE, "ONE_INTERVAL.has(code) && failures < REPEATS_BEFORE_ERROR;", "ONE_INTERVAL.has(code);"],
  ["a stuck read becomes an error", SERVICE, "if (passing && failures < REPEATS_BEFORE_ERROR)", "if (passing)"],
  ["a node that stays behind is an error", SERVICE, 'else if (waits % REPEATS_BEFORE_ERROR === 0) deps.log.error("the node stays behind the stored data", fields);', ""],
  ["a silent node is asked again at the start", SERVICE, 'if (code === "READER_WRONG_CHAIN") throw err;', "throw err;"],
  ["a write lock is waited for", "utils/db.ts", "db.exec(`PRAGMA busy_timeout = ${LOCK_WAIT_MS};`);\n  waitingForLocks", "waitingForLocks"],
  ["key parts stay out of logs", "utils/errors.ts", '...url.pathname.split("/").filter(long(8)),', ""],
  ["the reader hides its node address", "app/reader.ts", "const secrets = [config.rpcUrl];", "const secrets: string[] = [];"],
  ["the owner cannot create tokens", "modules/deployment/check.ts", "if (token.ownerCanCreate) problems.push(`the owner can still create the ${side} token`);", ""],
  ["the owner cannot allow others", "modules/deployment/check.ts", "if (token.ownerCanAllowOthers) problems.push(`the owner can still allow others to create the ${side} token`);", ""],
  ["a late node loses no data", READER, "stored.filter((p) => p.blockNumber <= head)", "stored"],
  ["events stay in the blocks asked for", READER, 'if (event.blockNumber < from || event.blockNumber > to) throw changed("an event lies outside them");', ""],
  ["events belong to the chain's blocks", READER, 'if (block.hash !== event.blockHash) throw changed("an event belongs to another block");', ""],
  ["new blocks follow the last read", READER, "if (last !== null && (await blockAt(from)).parentHash !== last.blockHash) {", "if (false) {"],
  ["the chain stood still during the read", READER, 'if ((await requireBlock(chain, to)).hash !== end.hash) throw changed("the last block was replaced");', ""],
  ["deployments never mix", STORE, "if (differing.length > 0) {", "if (false) {"],
  ["the node is on the right chain", SERVICE, "if (chainId !== deployment.chainId) {", "if (false) {"],
  ["the contracts are there", SERVICE, "if (!(await node.hasContract(deployment[name]))) {", "if (false) {"],
  ["only the project's contracts", NODE, 'else throw new ReaderError("READER_UNKNOWN_CONTRACT", `an event came from ${log.address}`);', 'else contract = "pool";'],
  ["only events in a block", NODE, "if (log.blockNumber === null || log.blockHash === null || log.transactionHash === null || log.logIndex === null) {", "if (false) {"],
  ["the network key stays out of logs", "utils/errors.ts", 'text = text.split(part).join("<hidden>");', ""],
  ["only listed networks are read", "consts/config.ts", "if (network === null) {", "if (false) {"],
  ["a deployment file is for this chain", "consts/deployment.ts", "if (value.chainId !== chainId) throw bad(`is for chain ${String(value.chainId)}, not ${chainId}`);", ""],
  ["a deployment file has a real address", "consts/deployment.ts", 'if (typeof pool !== "string" || !isAddress(pool)) throw bad("has no valid pool address");', ""],
  ["an unfinished deployment is refused", "scripts/save-deployment.ts", "if (transactions.length === 0 || unfinished.length > 0) {", "if (false) {"],
  ["the interface only reads", API, 'if (request.method !== "GET") {', "if (false) {"],
  ["only the project's pages may read", API, "options.allowedOrigins.includes(origin)", "true"],
  ["failure details stay inside", API, 'message: "the request could not be answered"', "message: safeError(err)"],
  ["rows are limited", PARAMS, "if (limit < 1 || limit > MOST_ROWS) throw", "if (false) throw"],
  ["only a wallet address is looked up", PARAMS, 'if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw bad("trader must be a wallet address");', ""],
  ["only known ranges", PARAMS, "if (!isRangeKey(value)) throw", "if (false) throw"],
  ["another network's data is not shown", VIEWS, "if (deployment.chainId !== context.chainId) {", "if (false) {"],
  ["block hashes are not sent", VIEWS, "events.map(({ blockHash: _, ...event }) =>", "events.map((event) =>"],
  ["listeners are limited", "modules/api/live.ts", "if (clients.size >= options.maxListeners) return false;", ""],
  ["old data is called old", HEALTH, 'if (ageMs > limits.staleAfterMs) state = "stale";\n  else ', ""],
  ["only reading is passed on to the pages", API, 'if (!PAGE_METHODS.includes(request.method ?? "")) {', "if (false) {"],
  ["the interface's own paths are not passed on", API, "if (pages !== null && !path.startsWith(INTERFACE)) {", "if (pages !== null) {"],
  ["silent pages are a named failure", "modules/api/pages.ts", "else unreachable(err);", ""],
  ["a visitor who leaves frees the pages' server", "modules/api/pages.ts", "= !response.writableFinished;\n    upstream.destroy();", "= !response.writableFinished;"],
  ["a request's length is not passed on to the pages", "modules/api/pages.ts", 'new Set(["content-length", "expect"])', 'new Set(["expect"])'],
  ["a request's wish to be told to go on is not passed on to the pages", "modules/api/pages.ts", 'new Set(["content-length", "expect"])', 'new Set(["content-length"])'],
  ["a page that breaks off is logged", "modules/api/pages.ts", "if (!visitorLeft && !told) {", "if (false) {"],
  ["a visitor who leaves is not blamed for a broken page", "modules/api/pages.ts", "if (!visitorLeft && !told) {", "if (!told) {"],
  ["headers of one connection are not passed on", "modules/api/pages.ts", "!HOP_HEADERS.has(name.toLowerCase())", "true"],
  ["the pages' server is a plain inside address", "consts/config.ts", 'if (url === null || url.protocol !== "http:" || url.origin !== raw.replace(/\\/+$/, "")) {', "if (url === null) {"],
  ["a host's missing proxy header is said at the start", "scripts/start.ts", "if (config.clientAddressHeader === null) {", "if (false) {"],
  ["a connection limit behind a proxy is said at the start", "scripts/start.ts", "if (config.maxConnectionsPerAddress !== 0) {", "if (false) {"],
  ["nothing is said where visitors connect themselves", "scripts/start.ts", 'if (envString(env, "PORT", "") === "") return problems;', ""],
  ["the demo trader's key goes to its own program alone", "scripts/start.ts", "if (owner !== part) given[setting] = \"\";", ""],
  ["the programs get the settings meant for them", "scripts/start.ts", "env: partEnv(env, program)", "env"],
  ["the pages' server gets the settings meant for it", "scripts/start.ts", "env: partEnv(env, PAGES_PART),", "env,"],
  ["a demo trader that cannot be set up does not stop the site", "scripts/start.ts", "if (!(err instanceof ConfigError)) throw err;", "throw err;"],
  ["a switched off demo trader is not started", "scripts/start.ts", "if (loadTraderSettings(env).enabled) programs.push(DEMO_TRADER_PROGRAM);", "programs.push(DEMO_TRADER_PROGRAM);"],
  ["no data is told by the code the pages act on", API, "throw new ApiRefusal(503, API_NO_DATA, \"no data has been read yet\");", "throw new ApiRefusal(503, \"API_NO_DATA_YET\", \"no data has been read yet\");"],
  ["a history not stored yet is told by the code the pages act on", VIEWS, "throw new ApiRefusal(503, API_NO_DATA, \"no data has been read yet\");", "throw new ApiRefusal(503, \"API_NO_DATA_YET\", \"no data has been read yet\");"],
  ["a refusal for asking too often names its wait to pages on another web address", API, "\"Access-Control-Expose-Headers\": \"Retry-After\" }", " }"],
  ["a refused visitor is told the seconds until one more request", VISITORS, "waitSec: Math.ceil(((1 - budget.left) * MINUTE_MS) / perMinute / 1_000)", "waitSec: 5"],
  ["the wait of a refused visitor is from what is left of its allowance", VISITORS, "Math.ceil(((1 - budget.left) * MINUTE_MS)", "Math.ceil(((1) * MINUTE_MS)"],
  ["the wait of a refused visitor is by its allowance for each minute", VISITORS, "/ perMinute / 1_000)", "/ 10 / 1_000)"],
  ["a refused visitor is never told less than the pages' least wait", "modules/api/server.ts", "Math.max(TOO_MANY_LEAST_WAIT_MS / 1_000, untilAllowedSec)", "untilAllowedSec"],
  ["a refusal names the wait that was worked out", "modules/api/server.ts", "\"Retry-After\": String(waitSec),", "\"Retry-After\": \"5\","],
  ["the page of a refusal says the wait that was worked out", "modules/api/server.ts", "const page = busyPage(waitSec);", "const page = busyPage(5);"],
  ["the wait is worked out for the allowance that was used up", "modules/api/server.ts", "retryAfterSec(asked.waitSec)", "retryAfterSec(0)"],
  ["a visitor who asks too often is refused", API, "if (!asked.allowed) {", "if (false) {"],
  ["a refused visitor is logged once", API, "if (asked.first) {", "{"],
  ["a header names the visitor only when set", VISITORS, "if (trust === null) return connection;", "if (trust === null) return \"x\";"],
  ["only an address names a visitor", VISITORS, "return address === null ? { problem: \"not-an-address\" } : { address };", "return { address: last };"],
  ["the proxy header is read only on a connection from a listed proxy", VISITORS, "if (!trust.isProxy(connection)) {", "if (false) {"],
  ["a header on a connection that is not a listed proxy is said", VISITORS, "if (value !== undefined) unusable?.(\"not-from-a-proxy\", connection);", ""],
  ["a range of the list names the whole range", ADDRESS, "else list.addSubnet(address, prefix, family);", "else list.addAddress(address, family);"],
  ["a list entry with more than an address and a length is refused", ADDRESS, "if (rest.length > 0 ||", "if (false ||"],
  ["a name is a name only when the list has it", ADDRESS, "if (Object.hasOwn(NAMED_RANGES, name)) {", "if (name in NAMED_RANGES) {"],
  ["a range of no bits is refused", ADDRESS, "if (prefix === 0) throw new BadAddressEntry(entry, true);", ""],
  ["a prefix longer than the address is refused", ADDRESS, "if (prefix !== null && prefix > (family === \"ipv4\" ? 32 : 128)) throw new BadAddressEntry(entry);", ""],
  ["a refused range of every address says so", "consts/config.ts", "const rule = err.everyAddress", "const rule = false"],
  ["a range wider than a /8 of IPv4 is told at the start", ADDRESS, "{ ipv4: 8, ipv6: 32 }", "{ ipv4: 7, ipv6: 32 }"],
  ["a /8 of IPv4 is not told as wide", ADDRESS, "{ ipv4: 8, ipv6: 32 }", "{ ipv4: 9, ipv6: 32 }"],
  ["a range wider than a /32 of IPv6 is told at the start", ADDRESS, "{ ipv4: 8, ipv6: 32 }", "{ ipv4: 8, ipv6: 31 }"],
  ["a /32 of IPv6 is not told as wide", ADDRESS, "{ ipv4: 8, ipv6: 32 }", "{ ipv4: 8, ipv6: 33 }"],
  ["a name is not told as a wide range", ADDRESS, ".filter(({ named, prefix, family }) => !named && prefix !== null", ".filter(({ prefix, family }) => prefix !== null"],
  ["a single address is not told as a wide range", ADDRESS, "!named && prefix !== null && prefix < WIDE_BELOW_BITS[family]", "!named && (prefix ?? 0) < WIDE_BELOW_BITS[family]"],
  ["a wide range of proxies is said at the start", "scripts/start.ts", "if (wide.length > 0) {", "if (false) {"],
  ["hosting names the shared address space", ADDRESS, ", [\"100.64.0.0\", 10]", ""],
  ["hosting names the IPv4 link-local addresses", ADDRESS, ", [\"169.254.0.0\", 16]", ""],
  ["hosting names the IPv6 link-local addresses", ADDRESS, ", [\"fe80::\", 10]", ""],
  ["hosting names the private networks too", ADDRESS, "hosting: [...PRIVATE_RANGES, ", "hosting: ["],
  ["private names only the private networks", ADDRESS, "private: PRIVATE_RANGES,", "private: [...PRIVATE_RANGES, [\"100.64.0.0\", 10]],"],
  ["the list of proxies is checked at the start", "consts/config.ts", "    addressMatcher(entries);\n", "    entries.length;\n"],
  ["a header with no proxy listed is said at the start", "scripts/start.ts", "if (config.clientAddressHeader !== null && config.trustedProxies.length === 0) {", "if (false) {"],
  ["a value longer than any address names no visitor", VISITORS, "last.length <= LONGEST_ADDRESS ? canonicalAddress(last) : null", "canonicalAddress(last)"],
  ["an address in a header is written in one form", VISITORS, "const address = last.length <= LONGEST_ADDRESS ? canonicalAddress(last) : null;", "const address = last.length <= LONGEST_ADDRESS && net.isIP(last) !== 0 ? last : null;"],
  ["the connection's own address is written in one form", VISITORS, "const connection = canonicalAddress(own) ?? own;", "const connection = own;"],
  ["a zone is not part of an address's key", ADDRESS, "const bare = text.split(\"%\", 1)[0] ?? \"\";", "const bare = text.replace(\"%\", \"-\");"],
  ["an IPv4 address inside an IPv6 one is told as IPv4", ADDRESS, "if (mapped === null) return written;", "return written;"],
  ["an IPv6 visitor is the /64 its address is in", VISITORS, "return visitorKey(addressOfVisitor(request, trust, unusable));", "return addressOfVisitor(request, trust, unusable);"],
  ["a visitor's /64 is the first four groups of its address", ADDRESS, "groups.slice(0, NETWORK_GROUPS)", "groups.slice(0, NETWORK_GROUPS + 1)"],
  ["the zeros left out of an address are put back before its /64 is cut", ADDRESS, ".fill(\"0\")", ".fill(\"1\")"],
  ["a proxy is known by the connection's own address, not by its /64", VISITORS, "const connection = canonicalAddress(own) ?? own;\n  if (trust === null) return connection;", "const connection = visitorKey(own);\n  if (trust === null) return connection;"],
  ["the proxy's own entry names the visitor", VISITORS, '.filter((entry) => entry !== "").at(-1)', '.filter((entry) => entry !== "").at(0)'],
  ["a problem with the header is told once, not at every request", API, "if (told !== undefined && nowMs >= told.atMs && nowMs - told.atMs < TELL_AGAIN_MS) {", "if (false) {"],
  ["a problem with the header is told again after an hour", API, "nowMs - told.atMs < TELL_AGAIN_MS", "true"],
  ["a problem with the header says how many requests it left unsaid", API, "unsaid: told?.unsaid ?? 0 }", "unsaid: 0 }"],
  ["a clock set back does not silence a problem with the header", API, "nowMs >= told.atMs && ", ""],
  ["a refusal is told once for a whole stretch", VISITORS, "if (budget.left >= perMinute) budget.refused = false;", "budget.refused = false;"],
  ["a clock set back does not use up the allowance", VISITORS, "(Math.max(0, nowMs - budget.atMs) * perMinute)", "((nowMs - budget.atMs) * perMinute)"],
  ["a clock set back does not hold a visitor to the time it was", VISITORS, "    budget.atMs = nowMs;\n  };", "    budget.atMs = Math.max(budget.atMs, nowMs);\n  };"],
  ["a request uses up some of the allowance", VISITORS, "budget.left -= 1;", ""],
  ["the visitors remembered stay bounded", VISITORS, "if (budgets.size >= MOST_REMEMBERED) forget(nowMs);", ""],
  ["one visitor cannot take every live connection", "modules/api/live.ts", "if (options.maxPerVisitor > 0 && own >= options.maxPerVisitor) return false;", ""],
  ["a failure of the page settings is logged", "modules/web/sources.ts", "if (code !== told) {", "if (false) {"],
  ["a failure of the page settings is logged once for each kind", "modules/web/sources.ts", "if (code !== told) {", "{"],
  ["good page settings are loaded once", "modules/web/sources.ts", "if (loaded !== undefined) return loaded;", ""],
  ["scripts need the page's one-time word", "modules/web/policy.ts", "[\"script-src\", [\"'self'\", `'nonce-${nonce}'`, \"'strict-dynamic'\", ...(development ? [\"'unsafe-eval'\"] : [])]],", "[\"script-src\", [\"'self'\", \"'unsafe-inline'\"]],"],
  ["the framework is given the page view's policy in the request", "modules/web/policy.ts", "headers.set(POLICY_HEADER, policy);", ""],
  ["each page view has a one-time word of its own", "modules/web/policy.ts", "const nonce = Buffer.from(crypto.randomUUID()).toString(\"base64\");", "const nonce = \"fixed-word-for-every-view\";"],
  ["a page connects only where it must", "modules/web/policy.ts", "if (sources.phoneWallets) connect.push(...WALLETCONNECT_CONNECT);", "connect.push(...WALLETCONNECT_CONNECT);"],
  ["frames open only for phone wallets", "modules/web/policy.ts", "sources?.phoneWallets === true ? [...WALLETCONNECT_FRAMES] : [\"'none'\"]", "[...WALLETCONNECT_FRAMES]"],
  ["phone wallets reach named services only", "consts/walletconnect.ts", "\"wss://relay.walletconnect.org\",", "\"wss:\","],
  ["the resized images are given a policy by the proxy", "proxy.ts", "\"/((?!_next/static|icon.svg).*)\"", "\"/((?!_next/static|_next/image|icon.svg).*)\""],
  ["the pages' own files are not given a policy by the proxy", "proxy.ts", "\"/((?!_next/static|icon.svg).*)\"", "\"/((?!_next/static).*)\""],
  ["the first signal stops what the program runs", "utils/signals.ts", "    stop.abort();\n  };", "  };"],
  ["the first signal is said in the log", "utils/signals.ts", "    log.info(\"shutting down\");\n", ""],
  ["a second signal ends the program at once", "utils/signals.ts", "      source.exit(0);\n", ""],
  ["a second signal says nothing more", "utils/signals.ts", "      source.exit(0);\n      return;", "      source.exit(0);"],
  ["both signals stop the program", "utils/signals.ts", "const SIGNALS = [\"SIGINT\", \"SIGTERM\"] as const;", "const SIGNALS = [\"SIGINT\"] as const;"],
  ["no signal is listened for once the program has ended", "utils/signals.ts", "for (const signal of SIGNALS) source.off(signal, onSignal);", ""],
  ["a failure of the program is passed on", "utils/signals.ts", "    await run(stop.signal);\n  } finally {", "    await run(stop.signal);\n  } catch {} finally {"],
  ["every part of a site on a host asks for its data at the pages' own address", "scripts/start.ts", "WEB_API_URL: SAME_ADDRESS,", "WEB_API_URL: \"/api\","],
  ["a page waits when the service asks it to", "utils/request-pause.ts", "for (let left = leftMs(); left > 0; left = leftMs()) await sleep(left, signal);", ""],
  ["a wait that is lengthened meanwhile is waited out whole", "utils/request-pause.ts", "for (let left = leftMs(); left > 0; left = leftMs()) await sleep(left, signal);", "{ const left = leftMs(); if (left > 0) await sleep(left, signal); }"],
  ["the end of a wait is told to the page", "utils/request-pause.ts", "for (const listener of [...endListeners]) listener();", ""],
  ["a page that stopped listening stops the timer", "utils/request-pause.ts", "watching?.abort();", ""],
  ["a page asks again what was refused when the wait is over", "components/ask-service.ts", "predicate: (query) => isTooMany(query.state.error) && query.state.fetchStatus === \"idle\",", "predicate: () => false,"],
  ["only what was refused is asked again", "components/ask-service.ts", "isTooMany(query.state.error) && query.state.fetchStatus", "query.state.fetchStatus"],
  ["a question being asked is not asked again", "components/ask-service.ts", " && query.state.fetchStatus === \"idle\"", ""],
  ["a held question is counted for the page", "utils/request-pause.ts", "change({ held: current.held + 1, waitMs: leftMs() });", ""],
  ["a question no longer held is no longer counted", "utils/request-pause.ts", "change(current.held > 1 ? { held: current.held - 1, waitMs: current.waitMs } : IDLE);", ""],
  ["a longer wait is told to the page at once", "utils/request-pause.ts", "if (current.held > 0) change({ held: current.held, waitMs: leftMs() });", ""],
  ["a clock set back cannot hold the wait", "utils/request-pause.ts", "now = () => performance.now(),", "now = () => Date.now(),"],
  ["a page that gave up a question does not send it", "utils/request-pause.ts", "if (signal?.aborted) throw signal.reason;", ""],
  ["a page waits as long as the service names", "consts/api.ts", "?.retryAfterMs;", "?.retryAfterMs_;"],
  ["a wait after a 429 stays within limits", "consts/api.ts", "Math.min(TOO_MANY_MOST_WAIT_MS, Math.max(TOO_MANY_LEAST_WAIT_MS, wanted))", "wanted"],
  ["a 429 is not tried again at once", "components/ask-service.ts", "failures < 1 && !isTooMany(err)", "failures < 1"],
  ["a held question is told to the visitor", "modules/health/data-problem.ts", "if ((heldMs ?? 0) > 0) return tooManyText(Math.ceil((heldMs ?? 0) / 1000));", ""],
  ["a held wait is never told shorter than it is", "modules/health/data-problem.ts", "Math.ceil((heldMs ?? 0) / 1000)", "Math.floor((heldMs ?? 0) / 1000)"],
  ["the banner reads what the page holds back", "components/data-banner.tsx", "heldMs: useHeldWait()", "heldMs: null"],
  ["too many requests is told as such", "modules/health/data-problem.ts", "if (code === API_TOO_MANY_REQUESTS) return", "if (false) return"],
  ["the chart's times are the visitor's own clock", "utils/chart-axis.ts", "(timeMs + zoneOffsetMs(timeMs, own)) / 1000", "timeMs / 1000"],
  ["the chart's times only grow", "utils/chart-axis.ts", "last = Math.max((timeMs + zoneOffsetMs(timeMs, own)) / 1000, last + 1);", "last = (timeMs + zoneOffsetMs(timeMs, own)) / 1000;"],
  ["an open alert is told from an ended one", "modules/health/alert-rows.ts", "open: closedMs === null,", "open: false,"],
  ["an ended alert is read whole", "modules/health/alert-rows.ts", "key: `${openedMs}:${closedMs === null ? \"open\" : \"ended\"}`,", "key: `${openedMs}`,"],
  ["a failed question keeps the alerts held", "components/activity/alerts-card.tsx", "{data === undefined ? (", "{data === undefined || failed ? ("],
  ["a late reader is called behind", HEALTH, 'else if (status.headBlock - status.readBlock > limits.behindBlocks) state = "behind";', ""],
  ["allowed web addresses compare exactly", "consts/config.ts", " && new URL(entry).origin === entry", ""],
  ["pages never get the server's node address", WEB, 'publicAddress(env, "WEB_RPC_URL", network.rpcUrl)', 'publicAddress(env, "RPC_URL", network.rpcUrl)'],
  ["pages get web addresses only", WEB, "if (!isWebAddress(value)) {", "if (false) {"],
  ["history is called sample data only when set", WEB, 'envFlag(env, "SAMPLE_DATA", false)', 'envFlag(env, "SAMPLE_DATA", true)'],
  ["a mistyped switch is refused", "utils/env.ts", 'if (raw !== "true" && raw !== "false") {', "if (false) {"],
  ["only a successful answer means ready", HTTP, "return response.ok;", "return true;"],
  ["a part that is never ready is an error", HTTP, "throw new Error(`${url} did not answer within", "return; throw new Error(`${url} did not answer within"],
  ["a hanging request cannot outlast the limit", HTTP, "await fetch(url, { signal })", "await fetch(url)"],
  ["a wrong network at sending is told", REFUSAL, 'if (found instanceof ChainMismatchError) return { kind: "wrong-network" };', ""],
  ["a wrong clock cannot stretch the time limit", "modules/trade/deadline.ts", "blocksOnDemand && clockTime > blockTime", "clockTime > blockTime"],
  ["a replaced transaction is not done", "modules/trade/outcome.ts", 'if (replaced === "cancelled" || replaced === "replaced") return "cancelled";', ""],
  ["a refusal for asking too often carries the wait the service named", ASK, "response.status === 429 ? retryAfterMs(response.headers.get(\"retry-after\"), Date.now()) : undefined", "undefined"],
  ["a wait the service names is held to the pages' least wait", ASK, "Math.min(TOO_MANY_MOST_WAIT_MS, Math.max(TOO_MANY_LEAST_WAIT_MS, named))", "Math.min(TOO_MANY_MOST_WAIT_MS, named)"],
  ["a wait the service names is held to the pages' most wait", ASK, "Math.min(TOO_MANY_MOST_WAIT_MS, Math.max(TOO_MANY_LEAST_WAIT_MS, named))", "Math.max(TOO_MANY_LEAST_WAIT_MS, named)"],
  ["a Retry-After that is neither seconds nor a date names no wait", ASK, "else return undefined;", "else named = Date.parse(value) - nowMs;"],
  ["a wait given as a date is read", ASK, "else if (HTTP_DATE.test(value)) named = Date.parse(value) - nowMs;", "else if (false) named = 0;"],
  ["a browser moving to a page is shown a page, not data, when refused for asking too often", API, "if (isNavigation(request.headers)) {", "if (false) {"],
  ["a browser that names a document is moving to a page", BUSY, "headers[\"sec-fetch-dest\"] === \"document\" || ", ""],
  ["a browser that asks for html is moving to a page", BUSY, "accept.toLowerCase().includes(\"text/html\")", "false"],
  ["the refusal page lets nothing in but its own style", BUSY, "const POLICY = `default-src 'none'; style-src", "const POLICY = `style-src"],
  ["the refusal page's policy names its style", BUSY, "style-src 'sha256-${createHash(\"sha256\").update(STYLE).digest(\"base64\")}'", "style-src 'none'"],
  ["the refusal page is dark as the pages are", BUSY, "`html{color-scheme:dark;background:${THEMES.dark.page};color:${THEMES.dark.ink}}` +", "`html{color-scheme:dark}` +"],
  ["the refusal page is light where the browser asks for light", BUSY, "`@media (prefers-color-scheme:light){html{color-scheme:light;background:${THEMES.light.page};color:${THEMES.light.ink}}}` +\n", ""],
  ["the refusal page's light colours are the pages' light ones", BUSY, "light: { page: colour(lightBlock, \"page\"), ink: colour(lightBlock, \"ink\") },", "light: { page: colour(darkBlock, \"page\"), ink: colour(darkBlock, \"ink\") },"],
  ["a style file without the colours stops the start", BUSY, "if (found === undefined) throw new Error(", "if (found === undefined) return \"#000000\"; if (false) throw new Error("],
  ["the refusal page says how long to wait", BUSY, "Wait ${seconds}, then reload.", "Wait, then reload."],
  ["the pages' own files do not use up the visitor's requests", API, "(forFile ? files : requests).ask(visitor)", "requests.ask(visitor)"],
  ["the pages' own files have an allowance, not none", "modules/api/pages.ts", "export const ASSET_BUDGET_TIMES = 4;", "export const ASSET_BUDGET_TIMES = 0;"],
  ["a path of the pages' framework that is not a file has no allowance of its own", "modules/api/pages.ts", "startingWith: \"/_next/static/\"", "startingWith: \"/_next/\""],
  ["the header Next puts on a fetch of a page's data has the files' allowance", "modules/api/pages.ts", "headers[PAGE_DATA_FETCH.header] === \"1\" || ", ""],
  ["the query Next puts on a fetch of a page's data has the files' allowance", "modules/api/pages.ts", " || url.searchParams.has(PAGE_DATA_FETCH.query);", ";"],
  ["a question to the data service is not a fetch of a page's data", "modules/api/pages.ts", "if (url.pathname.startsWith(interfacePath)) return false;\n", ""],
  ["a fetch of a page's data is counted with the files", "modules/api/server.ts", " || isPageDataFetch(request.headers, url, INTERFACE));", ");"],
  ["the resized images are not among the pages' own files", "modules/api/pages.ts", "exactly: [\"/icon.svg\"]", "exactly: [\"/_next/image\", \"/icon.svg\"]"],
  ["the icon is among the pages' own files", "modules/api/pages.ts", "exactly: [\"/icon.svg\"]", "exactly: []"],
  ["without pages behind it, no path has the files' allowance", API, "const forFile = pages !== null && url !== null", "const forFile = url !== null"],
  ["a refusal for files is told apart from one for requests", API, "budget: forFile ? \"files\" : \"requests\"", "budget: \"requests\""],
  ["a refused file is not kept by a cache", API, "\"Cache-Control\": \"no-store\",\n      \"Content-Security-Policy\"", "\"Content-Security-Policy\""],
  ["a silent data service is given up", ASK, "AbortSignal.any([signal, AbortSignal.timeout(limitMs)])", "signal"],
  ["an unanswered page claims nothing", "modules/health/headline.ts", "if (data === undefined || failed) {", "if (data === undefined) {"],
  ["a node without new blocks is old", HEALTH, "if (blockAge > limits.longestQuietMs) {", "if (false) {"],
  ["the newest block's time is kept", STORE, "block_time_ms = coalesce(excluded.block_time_ms, block_time_ms)", "block_time_ms = excluded.block_time_ms"],
  ["a missing change is noticed", READER, "await requireEveryChange(deps, last, stored, end);", ""],
  ["a missing change is read again", READER, "rewindTo(db, last, { blockNumber: stored.blockNumber, blockHash: stored.blockHash });", ""],
  ["a missing first change is read again", READER, "if (stored === null) removeAfter(db, startBlock - 1);", "if (stored === null) {}"],
  ["larger requests wait their turn", SERVICE, "if (goodReads >= GOOD_READS_BEFORE_MORE) {", "if (true) {"],
  ["connections from one IPv6 /64 are counted as one address's", "modules/api/server.ts", "const address = visitorKey(socket.remoteAddress ?? \"\");", "const address = socket.remoteAddress ?? \"\";"],
  ["connections per address are limited", API, "if (count >= most) {", "if (false) {"],
  ["idle connections are closed", API, "connectionsCheckingInterval: Math.min(headersTimeout, CHECK_CONNECTIONS_MS),", ""],
  ["logged addresses are cut short", API, "path: path.slice(0, LOGGED_PATH), status: err.status", "path, status: err.status"],
  ["the period is covered exactly", "modules/market/market.ts", "const sinceMs = nowMs - spanMs;", "const sinceMs = nowMs - spanMs + 10_000;"],
  ["changes are looked for", LIVE, "setInterval(check, options.pollMs),", ""],
  ["a listener that does not read is dropped", LIVE, "if (response.writableLength > MOST_UNSENT_BYTES) {", "if (false) {"],
  ["one wallet's trades use their index", STORE, "lower(json_extract(args, '$.trader')) = ?", "lower(json_extract(args, '$.trader') || '') = ?"],
  ["the owner's right to create is asked", CHECK, "ownerCanCreate: await has(minter, owner),", "ownerCanCreate: false,"],
  ["the owner's right to allow is asked", CHECK, "ownerCanAllowOthers: await has(admin, owner),", "ownerCanAllowOthers: false,"],
  ["a database without tables is waited for", "modules/storage/ready.ts", "if (isReady(opened)) db = opened;", "if (true) db = opened;"],
  ["parts of a percent are shown", "utils/format.ts", "maximumFractionDigits: 2 })}%", "maximumFractionDigits: 0 })}%"],
  ["an unreadable network is told to everyone", STEP, "const told = forAll ?? (situation.unreachable ? UNREADABLE : null);", "const told = forAll;"],
  ["an alert waits until trouble lasts", WATCH, "const raise = !open && nowMs - badSinceMs >= holdMs;", "const raise = !open;"],
  ["one outage gives one alert", WATCH, "const raise = !open && nowMs - badSinceMs >= holdMs;", "const raise = nowMs - badSinceMs >= holdMs;"],
  ["an alert ends only when good data lasts", WATCH, "const over = open && nowMs - goodSinceMs >= holdMs;", "const over = open;"],
  ["a sleeping computer is not an outage", WATCH, "const known = disturbed ? FRESH_WATCH : memory;", "const known = memory;"],
  ["only the watch that stores an alert logs it", "modules/health/watchdog.ts", "if (raiseAlert(db, action.sinceMs, action.message)) {", "raiseAlert(db, action.sinceMs, action.message);\n    {"],
  ["one alert is open at a time", "modules/storage/migrations/004_alerts.sql", "CREATE UNIQUE INDEX", "CREATE INDEX"],
  ["an absent watch is told", "modules/api/views.ts", "return looked !== null && nowMs - looked <= limits.staleAfterMs;", "return true;"],
  ["a database being updated is waited for", "utils/db.ts", "return migrationFiles(migrationsDir).every((file) => applied.has(file));", "return true;"],
  ["a switched off trader needs no key", TRADER, 'if (!envFlag(env, "DEMO_TRADER", true)) return { enabled: false };', ""],
  ["a trader needs a well formed key", TRADER, "if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {", "if (false) {"],
  ["a refused key is not repeated", TRADER, '"DEMO_TRADER_KEY must be 0x followed by 64 hexadecimal digits (value not shown)",', "key,"],
  ["a wallet without test ETH is a failure that is counted", "modules/demo-trader/trader.ts", "throw new TraderError(\"TRADER_NO_GAS\",", "return \"waited\"; new TraderError(\"TRADER_NO_GAS\","],
  ["the demo trader never signs elsewhere", "modules/demo-trader/trader.ts", "if (chainId !== deployment.chainId) {", "if (false) {"],
  ["another network ends the demo trader", "modules/demo-trader/run.ts", 'if (code === "TRADER_WRONG_CHAIN") throw err;', ""],
  ["the demo trader's key stays out of logs", "modules/demo-trader/run.ts", "error: safeError(err, run.secrets)", "error: safeError(err)"],
  ["the demo trader leaves a paused pool", PLAN, 'if (situation.paused) return wait("trading is paused");', ""],
  ["the demo trader keeps the pool's limit", PLAN, "const amountIn = smallest(wanted, largest, balance);", "const amountIn = smallest(wanted, balance);"],
  ["the demo trader pays no more than it holds", PLAN, "const amountIn = smallest(wanted, largest, balance);", "const amountIn = smallest(wanted, largest);"],
  ["the demo trader keeps some of both ways", PLAN, "Math.min(0.8, Math.max(0.2, quoteShare))", "quoteShare"],
  ["the demo trader's trades are labelled", "modules/market/market.ts", 'bot: bots.has(value(event, "trader").toLowerCase()),', "bot: false,"],
  ["the demo trader's events are labelled", "modules/api/views.ts", '(args.trader ?? args.account ?? "")', '(args.trader ?? "")'],
  ["the demo trader is known in any capitals", "modules/storage/repository.ts", "    address.toLowerCase(),\n    sinceMs,", "    address,\n    sinceMs,"],
  ["its share is not rounded up", "modules/market/describe.ts", "const percent = Math.floor((botVolume / volume) * 100);", "const percent = Math.round((botVolume / volume) * 100);"],
  ["the demo trader is noted only where the reader stores", "modules/demo-trader/register.ts", "if (filledFor(db, deployment)) {", "if (true) {"],
  ["another pool's database is not accepted", "modules/demo-trader/register.ts", "stored.pool.toLowerCase() === deployment.pool.toLowerCase()", "true"],
  ["a late look does not make the watch absent", "consts/config.ts", "{ min: 1, max: longestWatchSec }", "{ min: 1, max: staleAfterSec }"],
  ["a short time for old data brings a shorter watch", "consts/config.ts", "Math.min(5, longestWatchSec)", "5"],
  ["the watch looks three times in the time it counts as absent", "consts/config.ts", "Math.floor(staleAfterSec / 3)", "Math.floor(staleAfterSec / 2)"],
  ["a pause is told first", STEP, "const forAll = situation.paused\n    ? PAUSED", "const forAll = false\n    ? PAUSED"],
  ["another network is told first", STEP, "if (!situation.rightNetwork) {", "if (false) {"],
  ["no trade without the network fee", STEP, 'if (gas === 0n) return blocked("Your wallet has no test ETH to pay the network fee.");', ""],
  ["no trade above the balance", STEP, "if (amount.value > balance) {", "if (false) {"],
  ["no trade before it is allowed", STEP, "if (allowance < amount.value) {", "if (false) {"],
  ["no signature for a trade that would fail", STEP, "if (tradeProblem !== null) return blocked(tradeProblem);", ""],
  ["no signature before the check", STEP, "if (tradeProblem === undefined) return waiting;", ""],
  ["only plain amounts", QUOTE, 'if (parts === null || (whole === "" && fraction === "")) return { problem: "invalid" };', 'if (parts === null) return { problem: "invalid" };'],
  ["no digit is dropped from an amount", QUOTE, 'if (fraction.length > decimals) return { problem: "too-precise" };', ""],
];

const suiteOf = (file: string): keyof typeof SUITES => (file.endsWith(".sol") ? "contracts" : "server");

interface Options {
  baselineOnly: boolean;
  suite: keyof typeof SUITES | null;
  runLimitSec: number;
}

/** What the command line asks for; anything else is refused, so that a mistyped option is not taken for none. */
function optionsOf(args: string[]): Options {
  const options: Options = { baselineOnly: false, suite: null, runLimitSec: DEFAULT_RUN_LIMIT_SEC };
  for (const arg of args) {
    const [name, value] = arg.split("=", 2);
    if (arg === "--baseline") options.baselineOnly = true;
    else if (name === "--suite" && value !== undefined && Object.hasOwn(SUITES, value)) options.suite = value as keyof typeof SUITES;
    else if (name === "--limit" && /^[1-9]\d*$/.test(value ?? "")) options.runLimitSec = Number(value);
    else throw new Error(`unknown option ${arg}; the options are --baseline, --suite=${Object.keys(SUITES).join("|")} and --limit=SECONDS`);
  }
  return options;
}

function runTests(name: keyof typeof SUITES, runLimitSec: number) {
  const { command, env, broken, failing } = SUITES[name];
  const run = spawnSync(command[0], command[1], {
    cwd: path.join(WORK, name),
    encoding: "utf-8",
    env: { ...process.env, ...env },
    maxBuffer: 1 << 26,
    timeout: runLimitSec * 1_000,
    killSignal: "SIGKILL",
  });
  const timedOut = (run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  if (run.error && !timedOut) throw new Error(`${command[0]} could not be started: ${run.error.message}`);
  const output = (run.stdout ?? "") + (run.stderr ?? "");
  return { passed: run.status === 0, timedOut, loaded: !broken.test(output), failing: failing.test(output), output };
}

function main(): void {
  const { baselineOnly, suite: onlySuite, runLimitSec } = optionsOf(process.argv.slice(2));
  fs.rmSync(WORK, { recursive: true, force: true });
  for (const [name, suite] of Object.entries(SUITES)) {
    if (onlySuite !== null && name !== onlySuite) continue;
    for (const item of suite.copied) {
      fs.cpSync(path.join(ROOT, item), path.join(WORK, name, item), { recursive: true, dereference: true });
    }
    const clean = runTests(name as keyof typeof SUITES, runLimitSec);
    if (clean.timedOut) throw new Error(`the unchanged copy did not finish its ${name} tests in ${runLimitSec} seconds`);
    if (!clean.passed) throw new Error(`the unchanged copy does not pass its ${name} tests:\n${clean.output}`);
    console.log(`the unchanged copy passes its ${name} tests`);
  }
  if (baselineOnly) {
    fs.rmSync(WORK, { recursive: true, force: true });
    return;
  }

  const chosen = PROTECTIONS.filter(([, file]) => onlySuite === null || suiteOf(file) === onlySuite);
  let guarded = 0;
  let timedOut = 0;
  for (const [name, file, written, removed] of chosen) {
    const target = path.join(WORK, suiteOf(file), file);
    const original = fs.readFileSync(target, "utf-8");
    const code = original.replace(/\r\n/g, "\n");
    if (!code.includes(written)) {
      console.log(`OUT OF DATE  ${name}: the code in ${file} has changed`);
      continue;
    }
    fs.writeFileSync(target, code.replace(written, removed));
    const result = runTests(suiteOf(file), runLimitSec);
    fs.writeFileSync(target, original);
    if (result.timedOut) {
      timedOut += 1;
      console.log(`TIMED OUT    ${name}: its tests did not finish in ${runLimitSec} seconds`);
      continue;
    }
    const caught = result.loaded && !result.passed && result.failing;
    if (caught) guarded += 1;
    console.log(`${caught ? "guarded     " : result.loaded ? "NOT GUARDED " : "DID NOT LOAD"} ${name}`);
  }
  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(`\n${guarded} of ${chosen.length} protections are guarded by a test${timedOut > 0 ? `; ${timedOut} timed out` : ""}`);
  if (guarded !== chosen.length) process.exitCode = 1;
}

main();
