/**
 * The addresses wallets on a phone are reached through (WalletConnect), which the content security policy
 * allows while a WalletConnect project number is set. Each is a whole origin: no scheme alone is allowed.
 *
 * The list is read from the installed libraries, not tried: the addresses named in `@walletconnect/core`,
 * `ethereum-provider` and `utils` (2.21), and in `@reown/appkit` and its parts (1.7.8), the modal that the
 * WalletConnect choice of RainbowKit opens (`showQrModal`). The phone path itself has not been run yet,
 * because no project number is set anywhere: until it is, this list is unproven. A library update that
 * reaches another address needs its entry here; the browser's console names each address the policy refused.
 *
 * Not listed on purpose: `secure-mobile.walletconnect.*`, which the modal names only as sites allowed to
 * embed its own frame, and web links such as the wallet explorer, which a visitor opens in a tab.
 */

/** Where the page connects: the relay that carries messages to the phone, the modal's wallet list, and the checks. */
export const WALLETCONNECT_CONNECT: readonly string[] = [
  "wss://relay.walletconnect.org",
  "https://api.web3modal.org",
  "https://verify.walletconnect.org",
  "https://verify.walletconnect.com",
  "https://pulse.walletconnect.org",
  "https://rpc.walletconnect.org",
];

/** What the page may show in a frame: the check that tells the phone which site is asking, and the modal's own site. */
export const WALLETCONNECT_FRAMES: readonly string[] = [
  "https://verify.walletconnect.org",
  "https://verify.walletconnect.com",
  "https://secure.walletconnect.org",
];
