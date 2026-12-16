# Swap Lab: putting it on the public test network (plan)

Checked 2026-11-29. Nothing is deployed, published or paid for.

## 1. What must change in the app first

Changes 1 and 2 are made (branch `feat/fast-blocks`, 2026-11-30): in the same simulation a trade is now stored after about 4 seconds. Change 3 is made (branch `feat/grouped-reads`): an open page without a wallet asks the node 5 questions in 21 seconds, where it asked 16. Change 4 is made (branch `feat/one-address`): `pnpm start` runs every part behind one address, tried in a browser on a local chain. Change 5 is made (branch `feat/visitor-limits`): a request limit for each visitor, and a content security policy for each page view that covers scripts. Change 6 waits for the deployment: it links to the deployed contracts.

| # | Change | Why |
|---|---|---|
| 1 | The chain reader reads blocks in ranges, a few seconds behind the newest one, not one request for each new block. Its safety against a lagging node then rests on the pool's reserves check | The test network makes a block every 0.2 s since 21 October 2026 ([Base: Denim](https://docs.base.org/upgrades/denim/overview); measured 104 blocks in 20.8 s). The app assumes 2 s. In a local simulation with 0.2 s blocks and 250 ms for each request, today's reader stayed 111 to 184 blocks (22 to 37 s) behind for 90 s. A trade must show within 15 s |
| 2 | Settings for this network: at most 200 blocks in one request, and a larger "behind" limit than 10 blocks (2 s here) | The public node refused larger requests: "limited to a 200 range" |
| 3 | The pages ask for several values in one call, through the network's shared contract for this (present at `0xca11bde05977b3631167028862be2a173976ca11`) | Each open page now sends about 8 to 15 calls every 10 s to a rate-limited node (counted from the code) |
| 4 | The pages and the data service under one web address, one start script for all programs, one health address | The programs share one database file and must run on one machine |
| 5 | A limit on requests, and a content security policy that covers scripts | Left from the review |
| 6 | Links and real results on the "How it is built" page | Requirement 11 |

## 2. What the app needs

Measured on a Windows PC with the app running; Linux may differ.

| Item | Measured |
|---|---|
| Memory | chain reader 80, watch 70, data service 79, pages 113, demo trader 87 MB: about 430 MB together |
| Disk | dependencies 814 MB, built pages 175 MB, database small |
| Server | always on, with a disk that survives restarts. 1 GB of memory is enough to run it; building the pages was not measured and may need more |

## 3. Blockchain node

| Option | Cost | Finding |
|---|---|---|
| Public node `https://sepolia.base.org` | free | 200 blocks in one request (measured). Base calls it rate limited, best effort and "not suitable for production apps"; no number given ([source](https://docs.base.org/base-chain/quickstart/connecting-to-base)) |
| Alchemy free plan | free | 30 million units a month and 10 blocks in one request for this network ([pricing](https://www.alchemy.com/pricing), [limit](https://www.alchemy.com/docs/reference/eth-getlogs)). Its events alone would need about 78 million units a month at 60 each ([costs](https://www.alchemy.com/docs/reference/compute-unit-costs)): not enough |
| Infura free plan | free | The page states its daily quota in two ways; no block range found ([pricing](https://www.infura.io/pricing)) |

Plan: start with the public node, measure it for some days, and pay only after approval.

## 4. Hosting

| Option | Cost a month | Finding |
|---|---|---|
| Railway, Hobby | about $6 to $7 (estimate) | $5 including $5 of use; memory about $10 per GB-month, disk $0.15 per GB-month, CPU $20 per vCPU-month, outbound data $0.05 per GB ([pricing](https://railway.com/pricing)). Estimate from the measured memory; CPU use not measured |
| Fly.io | $6.70 plus disk | 1 GB machine; disk $0.15 per GB-month. The page also mentions monthly usage credit once a card is added; its effect on this bill was not settled ([pricing](https://docs.fly.io/about/pricing)) |
| Google Cloud free machine | $0 to about $4 | One small machine (its memory is not stated on the page read), 30 GB disk and 1 GB of outbound data a month, in three US regions ([free tier](https://docs.cloud.google.com/free/docs/free-cloud-features)). A charge for its public address is reported by a [third party](https://yangworks.dev/guides/google-cloud-free-tier-e2-micro), not confirmed. Requests to the node alone may pass 1 GB (estimate). Linux, HTTPS and a domain are ours to keep |
| Oracle Cloud always free | $0 | May take back machines whose CPU, network (and memory on Arm) stay under 20% for 7 days, which a quiet demo can ([rules](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)). Whether a card is needed was not found |
| Hetzner, smallest | €5.99 | Every plan showed "currently unavailable" ([page](https://www.hetzner.com/cloud/)) |

Pages alone on Vercel's free plan are limited to "personal or non-commercial use" ([terms](https://vercel.com/legal/terms)). Not needed if one host serves everything.

Railway's own pages say ([networking](https://docs.railway.com/networking/public-networking/specs-and-limits), [health checks](https://docs.railway.com/guides/healthchecks)): the app listens on the `PORT` it is given; the visitor's address comes in the `X-Real-IP` header; a health check is asked only when a new version starts, and waits up to 300 seconds for a 2xx answer; a request may last 15 minutes while data flows, so a page's live connection is reopened by the browser about that often. Whether one service can open a second public port is not stated: the app needs one.

Settings for any host: start with `pnpm start`; health check path `/` (pages and data service answer; `/api/health` also says whether the data is current, and answers 503 while a history is still being read); `MAX_CONNECTIONS_PER_ADDRESS=0`, `CLIENT_ADDRESS_HEADER` set to the header in which the host's proxy gives the visitor's address (Railway: `X-Real-IP`), and `TRUSTED_PROXIES` naming the proxy (the address its connections come from, a range such as `10.0.0.0/8`, or a name: `loopback` is 127.0.0.0/8 and ::1; `private` is 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 and fc00::/7; `hosting` is `private` and also 100.64.0.0/10, 169.254.0.0/16 and fe80::/10), because every connection arrives from that proxy; a range of no bits (`0.0.0.0/0`, `::/0`) is refused, and one wider than a /8 of IPv4 or a /32 of IPv6 is warned about at the start; a disk for `DB_PATH`. The header is believed only on a connection from a listed proxy, and the host's proxy must replace it with the address it saw, not pass on one that a visitor sent: with a proxy that does not, a visitor can make a new identity at every request. To check on the host: that its proxy replaces this header (Railway's pages do not say), and which address its connections come from. To read that: set `CLIENT_ADDRESS_HEADER`, leave `TRUSTED_PROXIES` empty, and open the site once; the data service logs one JSON line with `"code":"API_CLIENT_ADDRESS_UNTRUSTED"` (once an hour), and its `connection` field is the address the proxy connected from, for example `"connection":"100.64.0.12"`. List that address, or the narrowest range or name that holds it (`100.64.0.0/10`, or `hosting`), and check that the line does not come again. A host whose proxy connects from addresses that change keeps to a range; the line then names whichever one the request came from.

**Suggested:** Railway: one service, least upkeep, can be cancelled. **Free choice:** Google Cloud, with more setup and perhaps a small charge.

## 5. Test coins

At the price seen (0.006 gwei, including the data fee), which can change:

| Use | Needs |
|---|---|
| Deployment (17 transactions) | about 0.00005 ETH |
| Demo trader, one trade every 3 minutes | about 0.00037 ETH a day |

Base lists these [faucets](https://docs.base.org/base-chain/network-information/network-faucets): Coinbase Developer Platform (up to 0.1 ETH a day), Alchemy (free account), Chainstack (key), thirdweb, QuickNode, ethfaucet.com. One claim of 0.1 ETH covers months.

## 6. Verified source

The Etherscan service behind BaseScan offers this network to [paid plans only](https://docs.etherscan.io/supported-chains). Free ways to try after deployment: [Sourcify](https://docs.sourcify.dev/docs/verify-via-foundry/) (support for this network not confirmed) or [Blockscout](https://docs.blockscout.com/devs/verification/foundry-verification) without a key (not tried).

## 7. Wallets and deployment

Use new wallets for this alone, never one that has held real money. Never share a private key or a password.

1. **Deployer.** It will own the pool. Its key is stored encrypted and is not shown.
   ```
   mkdir <folder for keys, outside the project>
   cast wallet new <that folder> deployer
   ```
   Choose a strong password. Note the address. Keep the file and the password safe: without them nobody can pause or repair the pool.
2. **Demo trader.** `cast wallet new` prints an address and a private key. Put the key only into the host's secret setting `DEMO_TRADER_KEY`, then close the window.
3. **Coins.** Claim test ETH for both addresses from a faucet.
4. **Deploy**, after the changes above are made and reviewed:
   ```
   forge script scripts/Deploy.s.sol --rpc-url https://sepolia.base.org --keystore <that folder>/deployer --sender <deployer address> --broadcast --slow
   node scripts/save-deployment.ts 84532
   ```
   If it stops part way, run the first command again with `--resume`.
5. **Check** (PowerShell): `$env:CHAIN_ID="84532"; node scripts/check-deployment.ts`

Making the stored wallet, deploying with it and the check were tried with a throwaway wallet on a local chain (17 transactions, check passed; the password was given on the command line there, and is asked for otherwise). Not run on the public network.

## 8. Order of work

1. The remaining changes in section 1.
2. One independent review of everything since the last one.
3. Hosting account, wallets and test coins.
4. Deploy, check, verify the source, fill the proof page.
5. Run it for a few days. Publish and link it only after approval. Publishing the source code is a separate decision.

## Not checked

The public node under continuous load; verification on this network; real hosting costs and setup; the memory of Google's free machine; each faucet's own conditions; rules in your country for publishing a test-network trading demo.
