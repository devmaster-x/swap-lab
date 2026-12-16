# Swap Lab: requirements

Approved 2026-11-29. Started 2026-11-29.

## Goal and users

A client or employer sees, in a few minutes, a working trading app on a blockchain test network and the proof behind it. No real money is involved.

| User | Needs |
|---|---|
| Visitor without a wallet | See the live market, the activity record and how it is built |
| Visitor with a test wallet | Get test tokens and trade |
| Owner | Pause trading, change limits, see that the app is healthy |

## Necessary features (version 1)

| # | Feature | Why it is needed | Done when |
|---|---|---|---|
| 1 | Market page: price, chart, pool size, recent trades | Most visitors will not connect a wallet | It shows without a wallet; a confirmed trade appears within 15 seconds |
| 2 | Wallet connection | Trades are signed by the visitor | A wallet on another network is asked to switch |
| 3 | Test tokens | Visitors start with none | One button gives a limited amount; a second claim too soon is refused; the page links to free gas faucets |
| 4 | Buy and sell with a preview | The visitor knows the result before signing | Price impact, fee and minimum received are shown; waiting, confirmed and failed states link to the explorer |
| 5 | Safety limits in the contract | Shows careful contract work | Too large a trade, too low an output, an expired trade and a paused pool are refused; a test covers each |
| 6 | The reason for a refusal is shown before signing | Visitors do not pay gas for a trade that must fail | Each refusal in feature 5 has a plain message |
| 7 | My trades and all trades | Proof that results are real | Each row links to its transaction |
| 8 | Activity and health page | Shows the app can be run and trusted | Last block read, delay, pause state, limits and every contract event are shown |
| 9 | Alert when the chain reader falls behind or stops | A stale page misleads | The page says the data is old, and one alert is logged |
| 10 | Demo trader | The chart moves when nobody visits | Its trades are labelled "Demo bot" everywhere; it can be switched off |
| 11 | Proof page: how it works, tests, verified contract, source code | This is what a client checks | Every link works and every number comes from a real run |
| 12 | "Test network, no real value" on every page | Nobody may mistake it for a real market | Visible on desktop and phone |

## Not included in version 1

- Real money or any main network.
- Limit orders, leverage or lending (limit orders are the first candidate for version 2).
- Visitors adding liquidity (version 2); only the owner fills the pool.
- User accounts and passwords.
- Price data from outside; the price comes only from this pool and is labelled a demo price.
- Real token names.
- The private trading strategy from the trading system.
- A security audit; the pages say "not audited".

## Limits

- **Security:** only test keys, kept outside the code. The deploy script refuses any main network. The server never receives a visitor's key.
- **Data:** only events from the project's own contracts.
- **Cost:** free tools. Free hosting and a free network access key are expected but not yet confirmed. Any paid service needs approval first.
- **Platforms:** current desktop and phone browsers; usable with a keyboard; readable contrast.
- **Load:** tens of visitors at a time.

## Acceptance check

One script on a local test chain deploys the contracts, trades, tries each refused trade, and confirms that the page data matches the chain. Then the same contracts are deployed to the test network with verified source.

## Decided

- Name: Swap Lab.
- Demo trader: switched on, its trades labelled.

## Open questions

1. Where the always-running server part is hosted: to be decided after the local version works.
