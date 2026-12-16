# Swap Lab: status (2026-12-06)

Aim: show blockchain work to people hiring for it.

| Build step | State |
|---|---|
| 1. Contracts and tests | Done on `feat/contracts`; reviewed twice. The fixes after the second review are tested, not reviewed again |
| 2. Chain reader, database, acceptance script | Done on `feat/chain-reader`; reviewed once. The fixes after that review were part of the review of step 3 |
| 3. Web pages and data service | Done on `feat/web-pages`; reviewed once (1 high, 4 medium, 11 low). Fixes on `fix/web-review`, tested, not reviewed again |
| 4. Health alert and demo trader | Done on `feat/health-alert` and `feat/demo-trader`; tested on a local chain, not reviewed |
| 5. Test network deployment and proof page | Planned in `docs/DEPLOY.md`; nothing deployed. The chain reader is changed for the network's 0.2 s blocks on `feat/fast-blocks`: tested on a local chain of that speed, not reviewed. The pages ask the node for less (`feat/grouped-reads`): tested in the browser on a local chain, not reviewed. One start script and one web address for a server (`feat/one-address`): tested the same way, not reviewed. A request limit for each visitor and a script policy for each page view (`feat/visitor-limits`): reviewed on 2026-12-06 with the changes before it, the findings are fixed on `fix/review-2026-12-06` and tested. Change 6 (proof page links) waits for the deployment |

The branches build on one another, newest last: `feat/contracts`, `feat/chain-reader`, `feat/web-pages`, `fix/local-demo`, `fix/web-review`, `feat/health-alert`, `feat/demo-trader`, `docs/deploy-plan`, `feat/fast-blocks`, `feat/grouped-reads`, `feat/one-address`, `feat/visitor-limits`, `fix/crosshair-date-and-faucet`, `fix/review-2026-12-06`. `fix/review-2026-12-06` holds everything on top of `fix/crosshair-date-and-faucet`. Nothing is merged into `integration` or on a public network.

## Left from the review of step 3, not done

| What | When |
|---|---|
| Chart answers are worked out again for each request (measured: 36 ms at 10,000 trades, 407 ms at 100,000) | Before the history grows large |
| The chart marks each value with the start of its stretch of time, while the price is the one at its end | Open |
| A faucet claim or switch change left out by a lagging node, with no pool change, is not noticed | Known limit |
| If a node leaves out one of several pool changes inside the block the reader stopped at, the reader notices but cannot go back: it reports an error until the database is built again | Known limit, as before |
| No test shows that an answer is read from one unchanging view of the database, or that a live update (not the 10 s refresh) brings a new trade | Open |
| The pages' own handling of a cancelled or unconfirmed transaction is not run by a test; the rule it follows is | Open |

## Known limits of step 4

- Alerts are logged and listed on the activity page; nothing is sent to anyone.
- A database built again labels the demo trader's wallet only after the trader starts, and not wallets it used before.

## Not checked

- A real wallet extension or a phone wallet: only a test wallet was used.
- Firefox, Safari, a real phone and a screen reader.
- The public test network beyond a few read-only questions to its node. The reader was tested against a local chain made to behave like it, not against the network itself.
- A database built again from a long history: measured for 3,000 blocks only.
- Wallets on a phone (WalletConnect) under the new script policy: no project number was set, so that path never ran.
- On a real host: that its proxy replaces the header that gives the visitor's address, and that the proxy's own address is the one listed in `TRUSTED_PROXIES`.
- The start script on Linux and on a real host: it was run on Windows only. Stopping it by the host's signal was not tried.
- The pages on the public test network. Their way of asking several values in one call was tried there with a script (four reads became one question, and a refusal kept its reason), not from the pages themselves.
- The watch and the demo trader over hours or days.
- The wallet libraries' own code, beyond how they send a transaction. One of them states it expects an older React version; the part concerned is used only with a WalletConnect project number.

## Open questions

1. Hosting: suggested Railway, about $6 to $7 a month (estimate); free choice Google Cloud with more setup.
2. Two test wallets with free test coins, one to deploy from and one for the demo trader: needed to deploy. Their keys stay with the owner.

## Done since the review of 2026-12-06

- A visitor's address is believed from a proxy's header only on a connection from a proxy listed in `TRUSTED_PROXIES`, so a forged header gives no allowance (tested in the data service tests; not tried on a host).

## Next steps

1. QA: run `pnpm test:protections` to its end and the browser checks on `fix/review-2026-12-06`. Neither has been run on the merged branch: the run for the visitor limits was stopped part way, and 333 entries now stand (181 before the fixes of 2026-12-06).
2. The proof page links (change 6), with the deployment.
3. Hosting, wallets, deployment, source verification, proof page.
