# Swap Lab: design

Approved 2026-11-29. Screens: `docs/design/screens.html`.

## Parts and how data flows

```
Visitor's wallet --signed trade--> Pool contract --events--> Chain reader --> Database --> API and live updates --> Web pages
                                         ^                        |
                                    Demo trader              Health checks --> alert
```

| Part | Job | Built with |
|---|---|---|
| `contracts/` | Two test tokens with a limited faucet; one pool with fee, limits and pause | Solidity, Foundry, OpenZeppelin |
| `modules/reader/` | Reads contract events in ranges of blocks, stores them, re-reads recent blocks if the chain changes | TypeScript, viem |
| `modules/storage/` | Database and migrations | SQLite |
| `modules/api/` | Read-only answers and live updates | Node |
| `app/`, `components/` | Pages, and the entry points of the programs | Next.js, wagmi, RainbowKit, Lightweight Charts |
| `modules/health/` | Reader state, the watch and its alerts | TypeScript |
| `modules/demo-trader/` | Small labelled trades with its own test wallet | TypeScript, viem |
| `consts/` | Network, contract addresses, limits | One place for each |

The visitor's wallet sends trades straight to the contract. The data service and the chain reader only read. When it is switched on (it is by default; `DEMO_TRADER=false` switches it off), the demo trader is the one server program that signs, with its own test wallet.

Also built: `modules/pool/` checks that the pool's changes follow one another, `modules/market/` works out trades, price and price history from the stored events, `modules/trade/` holds the rules the trade panel follows, and `modules/deployment/` checks a deployment's rights and funds.

## How the reader treats a changing chain

- Before each read, the stored block positions are compared with the chain. Everything after the newest one that still matches is removed and read again; halving finds that place in a few requests.
- Blocks are asked for as ranges, one request for the events of many blocks. The public test network makes a block every 0.2 seconds, and a request for each block could not keep up with it.
- A server of a shared node address that lags can answer a range with too few events and no error. So after each range the reader asks what the pool holds at the range's last block, naming the block by its hash: a server without that block must refuse. The answer must be what the last known change of the pool left. If it is not, nothing of the read is stored and it is made again.
- Every change of the pool also reports the reserves it leaves, and must follow from the change before it. Where an earlier read turns out to have been short, the reader goes back to the last change stored and reads again from there.
- A faucet claim or a switch change left out by itself is not noticed this way.
- On the public test network the newest 5 blocks (one second) are left unread until more have followed them; on the local chain none are. The settings are per network, in `consts/networks.ts`.
- A read is stored only if the chain and the stored position stayed the same while it was made, and as a whole or not at all, together with the reader's status.
- A node that is behind the stored data removes nothing; the reader waits, and reports an error from time to time while this lasts.
- The newest 128 positions are kept, and beyond them one for each 500 blocks (256 of them). Only a change further back than all of these makes everything be read again.
- After a refused request for events the next one asks for half as many blocks, so a public node's limits are met. Larger requests are tried again after ten good reads. A node that says in its own words that the request asks for too much (a range, a response size, too many results, HTTP 413) is believed; one that refuses a request for several blocks three times in a row in words not known here is taken to mean the same. Only a refusal counts toward the three: an HTTP 4xx other than 401, 403, 408 and 429 (who is asking, and how often), or a JSON-RPC error other than limit exceeded (-32005, which a rate limit uses too) and internal error (-32603), and a request that is read, or fails in another way, ends the run. An HTTP 5xx, a time-out and a hang-up count for nothing, so an outage of the node does not halve the range toward one block. Other failures do not make requests smaller: on a fast chain, small requests could not keep up.
- Measured by `pnpm test:fast-chain` (a block every 0.2 seconds, 250 ms for each answer, 200 blocks in one request): a confirmed trade is stored after about 4 seconds, the stored data is at most 7 seconds behind, and a history is read about 17 times faster than the chain grows. With every second answer missing its events, trades are stored after about 10 seconds and none is lost.

## How the pages get their data

- The data service only reads the database. It answers GET requests, checks every input, lets only the project's own web addresses read from a browser, and tells listening pages when something changed.
- The trade panel reads balances, the price preview and the refusal reasons straight from the chain, and checks each trade again just before the wallet signs.
- What a page reads from the chain at one moment is asked in one call, through the network's shared contract for this (Multicall3). The local chain has no such contract; there the same code is sent along with the call. Measured in the browser check: one open page without a wallet asks 5 questions in 21 seconds, where it asked 16.
- On a server the pages and the data share one web address (`pnpm start`): the data service is the only part reached from outside. It answers `/api` itself, so live updates pass through no other program, and passes every other GET or HEAD request on to the pages' server, which listens on that machine alone. On this computer the two keep their own addresses, and the pages name the data service's.
- The contract addresses come from the web server's own deployment file, not from the data service. A page warns when the service describes another pool.
- The web server never passes the reader's node address to the browser; the pages have their own public one.
- Every request for a signature names the network, so nothing is sent while the wallet is on another one.
- A trade's time limit counts from the chain's time. Only on the local chain, which makes blocks when something happens, can the visitor's clock count.
- The chart's axis, the reading under the pointer, the tooltip and the tables all write times in the visitor's own time zone, by the functions in `utils/format.ts`. The chart library reads every time as UTC, so each value is given to it as the visitor's clock written as UTC, shifted by the offset of that value's own day (`utils/chart-axis.ts`); where clocks are put back, the repeated hour's values are placed a second apart so that none is lost.
- Old data is never shown as current: a question to the data service is given up after 8 seconds, and on a network with steady blocks data is called old when the newest block is over a minute old.
- The data service closes a connection that sends nothing and allows 20 open connections from one address, an IPv6 address counting as the /64 it is in (`MAX_CONNECTIONS_PER_ADDRESS`; 0 behind a host's proxy, where every connection comes from the proxy). When a host gives the port but `CLIENT_ADDRESS_HEADER` is not set, or a per-address connection limit is set with it, the service warns at start (`CONFIG_NO_CLIENT_HEADER`, `CONFIG_CONNECTION_LIMIT_BEHIND_PROXY`), and so it does when the header is named but `TRUSTED_PROXIES` lists no proxy (`CONFIG_NO_TRUSTED_PROXY`), because every visitor would then arrive from the proxy's address.
- Each visitor may make 300 requests at once and gets that many again over each minute (`MAX_REQUESTS_PER_MINUTE`), page requests included, and may keep 6 live connections open (`MAX_LISTENERS_PER_VISITOR`). The pages' own files (`/_next/static` and `/icon.svg`) have an allowance of their own, 4 times that one, and so do the fetches of a page's data that Next makes as links come into view (a path outside `/api/` with the header `RSC: 1` or `_rsc` in the query; a page view makes several of them). More is answered with 429 and logged once for that visitor, with a `Retry-After` of the seconds until that visitor's allowance gives one more request, never under the least wait of the pages (5 seconds: `consts/api.ts`). A browser moving to a page is refused with a small page of its own that says the wait (no script, nothing loaded; dark as the pages are, light where the browser asks for light, in the colours of `app/globals.css`, which the service reads at the start). A visitor is the connection's address, written one way (no IPv6 zone, lower case, short form, an IPv4 address inside an IPv6 one as IPv4); an IPv6 visitor is its /64 (`2001:db8:1:2::/64`), because a subscriber may take any address in it. On a connection from a proxy listed in `TRUSTED_PROXIES` it is the right-most valid address in the header that `CLIENT_ADDRESS_HEADER` names (the one the proxy added), so the host's proxy must replace that header and not pass on one that a visitor sent; a header on any other connection is ignored. In each of these cases the visitor is the connection's own address, and the log says so in a line of its own kind, at most once an hour for each kind, with the `connection` it came on and how many requests it left unsaid (`unsaid`): `API_CLIENT_ADDRESS_UNTRUSTED` (the header came on a connection from an address that is not in `TRUSTED_PROXIES`), `API_CLIENT_ADDRESS_MISSING` (a listed proxy sent no header, or an empty one) and `API_CLIENT_ADDRESS_INVALID` (what the header holds is not an address). A range of no bits in `TRUSTED_PROXIES` (0.0.0.0/0, ::/0) names every address and is refused at the start (`CONFIG_BAD_PROXY`); one wider than a /8 of IPv4 or a /32 of IPv6 is warned about at the start (`CONFIG_WIDE_TRUSTED_PROXY`). A page that gets a 429 says so in its banner and holds its questions back for the wait the service names (15 seconds when it names none, never under 5 or over 60: `consts/api.ts`), then sends each once, whether the timed refresh or a live change asks. A question that was refused is asked again as soon as the wait ends (`askAgainAfterWait` in `components/ask-service.ts`), not at the next timed refresh. The banner on every page also says so while any question is held back (`components/use-held-wait.ts`), so a visitor who moves to another page during the wait sees the wait and not a page that only reads "Loading". It names the wait left when a question was last held or the wait was lengthened, and does not count down, because a screen reader would read every second.
- Every page view gets its own content security policy (`proxy.ts`, `modules/web/policy.ts`): scripts run only with that view's one-time word, and the page connects only to itself, the node address and the data service. Styles written into the page are allowed, because the wallet screens need them. With phone wallets switched on (`WALLETCONNECT_PROJECT_ID`), the page may also connect to, and open frames from, the WalletConnect addresses listed in `consts/walletconnect.ts`, and no others.

## How alerts work

- The watch is its own program, so it still speaks when the reader or the data service has stopped. It looks every 5 seconds.
- Trouble must last 15 seconds before it becomes an alert, and good data must last as long before the alert ends. A pause of the computer starts the count again.
- One outage gives one stored alert and one log line (`WATCH_ALERT`), and one for its end (`WATCH_RECOVERED`). The database allows only one open alert.
- The activity page lists the newest ten, and says when nothing is watching.
- Alerts are not sent anywhere else: whoever hosts the app collects the log line.

## The demo trader

- Its own program and wallet; `DEMO_TRADER=false` switches it off. Only it reads its key, which is never logged. When its settings are bad, it is left out when the programs start and the reason is logged as `START_TRADER_LEFT_OUT`.
- It signs only after the node has shown the deployment's network, and the signature names that network. The only networks listed are test networks.
- Every few minutes (each wait between half and one and a half times `DEMO_TRADER_EVERY_SEC`) it makes one small trade, leaning towards the token it holds more of. It claims from the faucet when one token runs short, keeps within the pool's limit, sets a minimum output of 1% below the preview, and leaves a paused pool alone.
- It allows the pool to take its test tokens without a limit, so that one trade needs one transaction.
- It notes its wallet in the database before its first trade, and only in a database that the chain reader fills for the same deployment; until then it waits. The data service labels every trade and claim of a noted wallet, and says how much of the volume was the bot's. A database built again learns the wallet when the trader next starts; wallets used before are then not labelled.

## Expanding it

- A new token pair: deploy a pool and add one entry to the pair list.
- A new network: add one entry to the network list and run the deploy script.
- A new health check: one function in the health module.
- Limit orders (version 2): a separate contract and one new page part; the pool is unchanged.

- A new chart range: one entry in `consts/ranges.ts`.
- A new address the phone wallet libraries reach: one entry in `consts/walletconnect.ts`.

## Scaling it

The public network address is the first limit; the next step is a keyed provider. After that, the database moves from SQLite to PostgreSQL behind the storage module.

## Reuse

| From | What is reused |
|---|---|
| Pipeline watch | Database setup, migrations, logging, health checks and alerts |
| Trading system | The pattern "every decision is recorded with a reason code"; no strategy code |

Database setup, migrations and logging carried over unchanged. The watch follows its pattern of one alert for each problem, written new and smaller; messages are not sent anywhere.

## Tracking it while it runs

- Structured logs for each read, skip, failure and alert.
- Every contract event is stored with block, transaction and time.
- The activity page shows the last block read and the delay.
- Refused trades never reach the chain; the page shows the reason, and tests prove each refusal.

## Security

- Contract: reentrancy guard, safe token transfers, owner-only pause and limits, minimum output and time limit on every trade, maximum trade size as a share of the pool.
- Tests: each refusal, plus random-input tests showing that a trade never lowers the pool product.
- Server: read-only interface, checked input, no secrets in the code.
- Keys: test network only. The demo trader's key comes from the server's settings.
- Not audited; stated on the pages.

## Decisions

| Date | Decision | Why | Consequence |
|---|---|---|---|
| 2026-11-29 | Base Sepolia test network (chain 84532) | Low fees, several free faucets, listed as current by Base | Public address is rate limited |
| 2026-11-29 | Own pool contract | Shows own work; avoids GPL-3.0 duties | Needs thorough tests |
| 2026-11-29 | Foundry for contracts | Widely used; random-input tests | One tool to install |
| 2026-11-29 | Only the owner adds liquidity in version 1 | Smaller contract, fewer risks | Visitor liquidity comes later |
| 2026-11-29 | Compiler 0.8.38 and Foundry 1.9.0 | Newest releases at least two weeks old | Versions are fixed in the project |
| 2026-11-29 | No way to withdraw liquidity; the deployer gives up all token rights | Only the faucet can create tokens after deployment | A changed token or faucet needs a new deployment |
| 2026-11-29 | The pool always keeps an owner | A paused pool without an owner could never trade again | Ownership can be moved, not given up |
| 2026-11-29 | The deploy script asks the node for its chain id | The tool's own chain id can be overridden by a setting | The script needs a node to run |
| 2026-11-29 | Foundry's dynamic test linking is off | It let later cases in a refusal test be skipped | Set in `foundry.toml` |
| 2026-11-29 | The size limit stays per trade, and is stated openly | The tokens have no value; a limit per block would only slow misuse | The owner repairs the price when needed |
| 2026-11-29 | viem 2.57.19, SQLite built into Node | Newest library release at least two weeks old; no database server | One computer can run it all |
| 2026-11-29 | Contract interfaces are generated into `consts/abi.ts` | One source; the acceptance script refuses a stale copy | Run `pnpm abi` after a contract change |
| 2026-11-29 | An unknown event from the contracts stops the read | Nothing they report may be dropped silently | A contract change needs the interface updated |
| 2026-11-29 | The owner keeps a repair reserve of ten times the pool | Without it nobody could restore a moved price, as no more tokens can be created | The reserve is limited and visible on the chain |
| 2026-11-29 | wagmi 2.19.5 under RainbowKit 2.2.11 | The wallet screens do not yet support the newer wagmi | Revisit when RainbowKit supports it |
| 2026-11-29 | Browser wallets only, unless a WalletConnect project number is set | Phone wallets by QR code need an account with that service | A phone can trade inside a wallet app's own browser |
| 2026-11-29 | The pages call the data service directly, with an allow list | Live updates stay open, and the two can be hosted apart | `WEB_ORIGINS` must name the web address |
| 2026-11-29 | The framework's usage reporting is switched off | Nothing is sent to outside services | Start it through `scripts/next.ts` |
| 2026-11-29 | Only releases at least two weeks old, indirect ones too | Time for faulty releases to be found | Set in `pnpm-workspace.yaml` |
| 2026-11-29 | ESLint 9 | The framework's rules do not yet support 10 | Revisit later |
| 2026-11-30 | On a server the data service stands in front of the pages, at one address | A host gives one port; live updates stay direct; the limits for callers sit in one program | The data service must be running for a page to be served. Apart, with an allow list, still works |
| 2026-11-30 | The reader asks for ranges of blocks and checks them against the pool's reserves at a block hash; it no longer asks for each new block by hash | The test network makes a block every 0.2 seconds since October 2026; one request for each block left the reader 22 to 37 seconds behind in a simulation | A missed faucet claim or switch change is still not noticed. A database built again needs about 85 minutes for each day of history at that node speed |

## Known limits of the contracts

- **The size limit is for one trade only.** With claims from many wallets, repeated largest trades can move the price a long way; the review measured 2.04 to 17.29 within one transaction. The owner can pause, then restore the price from the repair reserve: add the missing amount of one token and the smallest unit of the other (both must be above zero). The reserve cannot be refilled, and it can be used up.
- The owner may add the two tokens in any ratio, which changes the price. The chain reader counts `LiquidityAdded` as a price change.
- New wallets are not limited by the faucet.

## Notes

- A trade preview does not check balance or approval: the page checks both and knows the token's error names.
- The pause switch hides every other refusal reason: the page shows "paused" first.
- A trade so small that it would pay out nothing is refused with `OutputTooLow(0, 1)`: the page says "amount too small".
- Deployment is many transactions, sent with `--slow` so a failed one stops the rest. After a stopped run, use `--resume`. Then check on the chain: the faucet can create both tokens, the deployer holds no token rights, the pool is filled and the owner holds the repair reserve.
- The owner's key holds the repair reserve.
- The demo trader uses its own key, never the deployer's.

## Build order

1. Contracts and their tests on a local chain.
2. Chain reader, database and the acceptance script.
3. Web pages.
4. Health checks and demo trader.
5. Deploy to the test network, verify the source, fill the proof page.
