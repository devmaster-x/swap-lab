# Swap Lab: similar projects

Checked 2026-11-29. Star counts and licences come from the GitHub public API on that day. Stars show interest, not success.

## Proven examples

| Project | Evidence | Link |
|---|---|---|
| Uniswap v2 core, the pool design used here | 3,367 stars; GPL-3.0 licence | https://github.com/Uniswap/v2-core |
| Scaffold-ETH 2, a starter kit for such apps | 2,067 stars; MIT; updated 2026-11-27 | https://github.com/scaffold-eth/scaffold-eth-2 |
| "Build a DEX" challenge: swap app on a public test network | Official learning challenge | https://speedrunethereum.com/challenge/dex |
| OpenZeppelin Contracts, tested contract parts | 27,369 stars; MIT | https://github.com/OpenZeppelin/openzeppelin-contracts |
| Foundry, contract build and test tool | 10,782 stars; Apache-2.0 | https://github.com/foundry-rs/foundry |
| wagmi and viem, wallet and chain libraries | 6,770 and 3,634 stars | https://github.com/wevm/wagmi, https://github.com/wevm/viem |
| RainbowKit, wallet connection screens | 2,837 stars; MIT | https://github.com/rainbow-me/rainbowkit |
| Lightweight Charts, price charts | 18,021 stars; Apache-2.0 | https://github.com/tradingview/lightweight-charts |

## Their experience

| Lesson (worked, failed, avoid) | Source | What we do |
|---|---|---|
| Price can change while a trade waits, so a trade needs a minimum output and a time limit | https://docs.uniswap.org/concepts/protocol/swaps (search summary) | The contract requires both |
| A basic swap app is a common learning exercise, so it alone shows little (our judgement) | The challenge above | Add safety limits, strong tests, an activity record and a health page |
| A live contract without tests or a documented process is weak proof (one author's opinion) | https://slategit.com/blog/blockchain-web3-developer-portfolio-credibility (search summary) | Publish tests, verified source and explorer links |
| Public network addresses are rate limited and "not suitable for production apps" | https://docs.base.org/base-chain/quickstart/connecting-to-base | One server reads the chain and stores events; the address is a setting |
| Faucets limit claims, mostly one per day, and some need an account | https://docs.base.org/base-chain/network-information/network-faucets | The market shows without a wallet; clear help for test funds |
| Reports on the end of the Sepolia test network disagree; the official page still recommends it (updated 2026-09-23) | https://ethereum.org/developers/docs/networks/ | The network is one setting and deployment is scripted |
| Copying Uniswap v2 code brings GPL-3.0 duties | Licence above | Write our own pool, using OpenZeppelin parts |
| The chart library asks for credit with a link to TradingView | https://github.com/tradingview/lightweight-charts (notice and readme, search summary) | Link under the chart; the full notice (read 2026-11-29) is on the "How it is built" page |

## Not checked

- Terms and limits of free hosting and free network access keys: partly checked, see `docs/DEPLOY.md`.
- Rules in your country for publishing a test-network trading demo.
- Public usage figures for comparable demo apps.
