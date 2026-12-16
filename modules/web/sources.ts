/** The settings that a page's content security policy is made from, loaded once and not for every page view. */

import type { WebSettings } from "../../consts/web.ts";
import { ConfigError } from "../../utils/env.ts";
import { safeError } from "../../utils/errors.ts";
import type { Logger } from "../../utils/logger.ts";
import type { PolicySources } from "./policy.ts";

/**
 * Returns what the policy needs, or null while the settings cannot be loaded: a page may then connect to nothing
 * but itself. A good result is kept; a failure is tried again at the next page view, so that setting the app up
 * needs no restart, and is logged once for each kind, with its code.
 */
export function createSourcesLoader(load: () => WebSettings, log: Logger): () => PolicySources | null {
  let loaded: PolicySources | undefined;
  let told: string | null = null;
  return () => {
    if (loaded !== undefined) return loaded;
    try {
      const { rpcUrl, apiUrl, walletConnectId } = load();
      loaded = { rpcUrl, apiUrl, phoneWallets: walletConnectId !== null };
      told = null;
      return loaded;
    } catch (err) {
      const code = err instanceof ConfigError ? err.code : "WEB_SETTINGS_FAILED";
      if (code !== told) {
        told = code;
        log.error("the pages' settings cannot be loaded, so pages may connect to nothing but themselves", {
          code,
          setting: err instanceof ConfigError ? err.key : undefined,
          error: safeError(err),
        });
      }
      return null;
    }
  };
}
