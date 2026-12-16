/**
 * A browser wallet for tests only: it offers one account that the local test chain unlocks, and passes every
 * request to that chain. It holds no key. The page finds it the way it finds a real wallet.
 */

export interface TestWallet {
  rpcUrl: string;
  account: string;
}

export function testWalletScript({ rpcUrl, account }: TestWallet): string {
  const install = (rpc: string, own: string): void => {
    const listeners: Record<string, Array<(value: unknown) => void>> = {};
    const emit = (event: string, value: unknown): void => (listeners[event] ?? []).forEach((f) => f(value));
    // Kept across page loads, as a real wallet keeps them.
    const kept = {
      get chain(): string {
        return sessionStorage.getItem("test-wallet-chain") ?? "0x1";
      },
      set chain(value: string) {
        sessionStorage.setItem("test-wallet-chain", value);
      },
      get open(): boolean {
        return sessionStorage.getItem("test-wallet-open") === "yes";
      },
      set open(value: boolean) {
        sessionStorage.setItem("test-wallet-open", value ? "yes" : "no");
      },
    };
    const state = {
      refuseNext: false,
      /** What was sent for signing, each with the network the wallet was on. */
      signed: [] as unknown[],
      /** The owner of the wallet picks another network in it. */
      moveTo: (chain: string): void => {
        kept.chain = chain;
        emit("chainChanged", chain);
      },
      /** The wallet is on another network and the page has not heard of it. */
      driftTo: (chain: string): void => {
        kept.chain = chain;
      },
    };
    const ask = async (method: string, params: unknown): Promise<unknown> => {
      const response = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params ?? [] }),
      });
      const answer = await response.json();
      if (answer.error) throw Object.assign(new Error(answer.error.message), answer.error);
      return answer.result;
    };
    const provider = {
      request: async ({ method, params }: { method: string; params?: Array<{ chainId?: string }> }) => {
        switch (method) {
          case "eth_requestAccounts":
            kept.open = true;
            return [own];
          case "eth_accounts":
            return kept.open ? [own] : [];
          case "eth_chainId":
            return kept.chain;
          case "wallet_requestPermissions":
            kept.open = true;
            return [{ parentCapability: "eth_accounts" }];
          case "wallet_revokePermissions":
            kept.open = false;
            return null;
          case "wallet_switchEthereumChain":
          case "wallet_addEthereumChain":
            kept.chain = params?.[0]?.chainId ?? kept.chain;
            emit("chainChanged", kept.chain);
            return null;
          case "eth_sendTransaction":
            if (state.refuseNext) {
              state.refuseNext = false;
              throw Object.assign(new Error("User rejected the request."), { code: 4001 });
            }
            state.signed.push({ ...params?.[0], chain: kept.chain });
            return ask(method, params);
          default:
            // A wallet that cannot do something says so with this code.
            if (method.startsWith("wallet_")) throw Object.assign(new Error("not supported"), { code: -32601 });
            return ask(method, params);
        }
      },
      on: (event: string, f: (value: unknown) => void) => (listeners[event] ??= []).push(f),
      removeListener: (event: string, f: (value: unknown) => void) => {
        listeners[event] = (listeners[event] ?? []).filter((other) => other !== f);
      },
    };
    const detail = Object.freeze({
      info: {
        uuid: "7d1b6f0e-6a0e-4f1e-9c3a-2b7c0b6a1f10",
        name: "Test Wallet",
        icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
        rdns: "test.wallet",
      },
      provider,
    });
    const announce = (): boolean => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
    window.addEventListener("eip6963:requestProvider", announce);
    announce();
    Object.assign(window, { ethereum: provider, testWallet: state });
  };
  return `(${install.toString()})(${JSON.stringify(rpcUrl)}, ${JSON.stringify(account)});`;
}
