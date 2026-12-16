# Swap Lab

A trading demo on a blockchain test network: two tokens with no value, one swap pool with safety limits, a faucet, and web pages to watch and trade. Not audited.

State: the contracts, the chain reader, the data service, the web pages, the alert and the demo trader are built and run on a local test chain. Nothing is on a public network; `docs/DEPLOY.md` plans that step.

## Run it on this computer

Needs Node 24 or newer, pnpm and Foundry 1.9.0 (`forge` and `anvil` on the path).

```
pnpm install
pnpm demo
```

`pnpm demo` starts a local test chain on port 8545, deploys the contracts, makes a day of sample trades, builds the pages and serves them at http://localhost:4300. It prints the address once the data is read and the pages answer, and the pages say that the earlier trades are sample data (`SAMPLE_DATA`). A demo trader with a new wallet of its own then trades about every 20 seconds, labelled "Demo bot" (`DEMO_TRADER=false` switches it off). Ctrl+C stops everything.

To trade in your browser, use a wallet extension: run `pnpm demo <your wallet address>` to receive local test ETH, add the network (RPC `http://127.0.0.1:8545`, chain id 31337) and press "Get test tokens" on the page. Each start makes a new chain; some wallets then need their activity data for that network cleared.

## Run it on a server

```
pnpm web:build
pnpm start
```

`pnpm start` runs every part behind one web address, on the port the host gives in `PORT`: the data service answers `/api` and passes every other request on to the pages. A part that stops ends the rest, so that the host starts all of it again. `docs/DEPLOY.md` has the plan for the public test network.

## Check everything

| Command | What it does |
|---|---|
| `pnpm acceptance` | Starts a local test chain, deploys, trades, tries each refusal, and compares the stored data with the chain |
| `pnpm test:fast-chain` | Runs the chain reader on a local chain with a block every 0.2 seconds, through a slow and limited node, and measures how soon trades are stored |
| `pnpm web:check` | Builds the pages and uses them in Edge or Chrome with a test wallet, from first view to a trade, then starts the app as a host would and uses it at its one address; leaves pictures in `cache/web-check/` |
| `pnpm test`, `pnpm typecheck` and `pnpm lint` | Server and page logic tests, type check and code check |
| `forge test` | Contract tests: unit, random-input and sequence tests |
| `pnpm test:protections` | Removes each safety check in turn and expects a test to fail |
| `pnpm check:contracts` | Contract format, lint and tests |
| `forge coverage` | Which contract lines and branches the tests run |
| `pnpm abi` | Writes `consts/abi.ts` again after a contract change |

## Continuous integration

`.github/workflows/ci.yml` runs on pull requests, on pushes to `main` and by hand, in three jobs: `checks` (type check, code check, server and page logic tests), `contracts` (contract format, lint and tests) and `browser` (the browser checks).
The same checks on this computer: `pnpm install --frozen-lockfile`, then `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm check:contracts` and `pnpm web:check`.
The last two need Foundry 1.9.0 on the path, the version the workflow pins; `pnpm web:check` also needs Chrome or Edge.

## Run the parts one by one

1. Start `anvil` in one terminal.
2. Deploy, with an account that `anvil` lists:
   ```
   forge script scripts/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --slow --unlocked --sender <account>
   ```
3. `node scripts/save-deployment.ts 31337` notes where the contracts are.
4. `node scripts/check-deployment.ts` lists anything that is not as expected.
5. `pnpm reader` reads the chain into `data/31337.db`.
6. `pnpm watchdog` records and logs an alert when the reader falls behind or stops, and its end.
7. `pnpm api` answers the pages at http://127.0.0.1:4310.
8. `pnpm web:dev` serves the pages at http://localhost:4300, or `pnpm web:build` then `pnpm web:start`.
9. `pnpm demo-trader` makes small trades from the test wallet in `DEMO_TRADER_KEY`, which needs test ETH. The pages label them "Demo bot".

Settings are in `.env.example`.

Always deploy with `--slow`: a failed step then stops the later ones, some of which cannot be undone. The script refuses every chain except the local one and Base Sepolia, judged by what the node reports. Deployment records are written to `broadcast/`, which git ignores; a record there can come from a local chain run under the Base Sepolia id.

## The data service

It only reads. Every answer is JSON. It allows 20 open connections from one address (`MAX_CONNECTIONS_PER_ADDRESS`).

| Address | Answer |
|---|---|
| `/api/market?range=1H\|24H\|7D` | Price, change, volume, pool size, switches and the chart's values |
| `/api/trades?limit=1..100&trader=0x…` | Newest trades, of one wallet when asked |
| `/api/activity?limit=1..100&before=block:position` | Reader state, switches, the newest alerts and every contract event, a page at a time |
| `/api/health` | Reader state; status 200 only while the data is current |
| `/api/live` | Server-sent events: one `change` each time the data changes |

## Folders

| Folder | Content |
|---|---|
| `contracts/` | Token, pool and faucet |
| `scripts/` | Deployment, its settings and checks, the local run |
| `app/` | Pages and program entry points |
| `components/` | Page parts |
| `modules/` | Chain reader, storage, market data, data service, health, trading rules |
| `consts/` | Networks, settings and contract interfaces |
| `utils/` | Small shared helpers |
| `tests/` | Tests |
| `docs/` | Requirements, research, design, state and results |

The price chart is [TradingView Lightweight Charts](https://www.tradingview.com/), Apache-2.0.
