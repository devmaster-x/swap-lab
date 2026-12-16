"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSettings } from "./settings.tsx";

const PAGES = [
  ["/", "Trade"],
  ["/activity", "Activity and health"],
  ["/how-it-is-built", "How it is built"],
] as const;

function WalletButton() {
  return (
    <ConnectButton.Custom>
      {({ account, chain, mounted, openAccountModal, openChainModal, openConnectModal }) => {
        if (!mounted || account === undefined || chain === undefined) {
          return (
            <button type="button" onClick={openConnectModal} disabled={!mounted}>
              Connect wallet
            </button>
          );
        }
        if (chain.unsupported) {
          return (
            <button type="button" onClick={openChainModal}>
              Wrong network
            </button>
          );
        }
        return (
          <button type="button" onClick={openAccountModal} aria-label={`Wallet ${account.displayName}`}>
            {account.displayName}
          </button>
        );
      }}
    </ConnectButton.Custom>
  );
}

export function Header() {
  const path = usePathname();
  const { network } = useSettings();
  return (
    <header>
      <Link className="brand" href="/">
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="var(--series)" strokeWidth="2.4"
          strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 8h14l-4-4M20 16H6l4 4" />
        </svg>
        Swap Lab
      </Link>
      <nav aria-label="Pages">
        {PAGES.map(([href, name]) => (
          <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
            {name}
          </Link>
        ))}
      </nav>
      <span className="spacer" />
      <span className="pill">
        <i aria-hidden="true" />
        {network.name}
      </span>
      <WalletButton />
    </header>
  );
}
