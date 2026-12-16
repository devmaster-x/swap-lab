"use client";

/** The wallet, the chain connection and the data cache that every page part shares. */

import { connectorsForWallets, darkTheme, lightTheme, RainbowKitProvider } from "@rainbow-me/rainbowkit";
import { injectedWallet, metaMaskWallet, walletConnectWallet } from "@rainbow-me/rainbowkit/wallets";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { defineChain } from "viem";
import { createConfig, http, WagmiProvider } from "wagmi";
import type { WebSettings } from "../consts/web.ts";
import { useAskAgainAfterWait, useLiveUpdates } from "./api.ts";
import { SettingsContext } from "./settings.tsx";

const ACCENT = { accentColor: "#1b64be" };
const THEME = { lightMode: lightTheme(ACCENT), darkMode: darkTheme(ACCENT) };

function walletConfig({ network, rpcUrl, walletConnectId }: WebSettings) {
  const chain = defineChain({
    id: network.chainId,
    name: network.name,
    nativeCurrency: { name: "Test Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    blockExplorers:
      network.explorerUrl === null ? undefined : { default: { name: "Explorer", url: network.explorerUrl } },
    contracts: network.multicall3 === null ? undefined : { multicall3: { address: network.multicall3 } },
    testnet: true,
  });
  // Browser wallets need no account anywhere; wallets on a phone need a project number.
  const wallets =
    walletConnectId === null ? [injectedWallet] : [injectedWallet, metaMaskWallet, walletConnectWallet];
  const connectors = connectorsForWallets([{ groupName: "Wallets", wallets }], {
    appName: "Swap Lab",
    projectId: walletConnectId ?? "not-used",
  });
  return createConfig({
    chains: [chain],
    connectors,
    transports: { [chain.id]: http(rpcUrl, { batch: true }) },
    // The public node address is shared and limited, so what the pages read at one moment is asked in one
    // call: through the network's contract for this, or with that contract's code where it is not deployed.
    batch: { multicall: network.multicall3 === null ? { deployless: true } : true },
    ssr: true,
  });
}

function LiveUpdates() {
  useLiveUpdates();
  useAskAgainAfterWait();
  return null;
}

export function Providers({ settings, children }: { settings: WebSettings; children: ReactNode }) {
  const [config] = useState(() => walletConfig(settings));
  const [queryClient] = useState(() => new QueryClient());
  return (
    <SettingsContext.Provider value={settings}>
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>
          <RainbowKitProvider theme={THEME} modalSize="compact">
            <LiveUpdates />
            {children}
          </RainbowKitProvider>
        </QueryClientProvider>
      </WagmiProvider>
    </SettingsContext.Provider>
  );
}
