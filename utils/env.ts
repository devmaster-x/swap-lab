import fs from "node:fs";
import path from "node:path";

/** Thrown for any invalid setting; carries a machine-readable code for monitoring. */
export class ConfigError extends Error {
  readonly code: string;
  readonly key: string;
  constructor(code: string, key: string, message: string) {
    super(message);
    this.name = "ConfigError";
    this.code = code;
    this.key = key;
  }
}

/** Load `.env` from the project folder if present (Node built-in; no dependency). */
export function loadDotEnv(root: string): void {
  const envPath = path.join(root, ".env");
  if (!fs.existsSync(envPath)) return;
  process.loadEnvFile(envPath);
}

export type Env = Record<string, string | undefined>;

export function envString(env: Env, key: string, fallback: string): string {
  const v = env[key];
  return v === undefined || v.trim() === "" ? fallback : v.trim();
}

/** `true` or `false`. Anything else is refused, so a mistyped word does not silently mean no. */
export function envFlag(env: Env, key: string, fallback: boolean): boolean {
  const raw = envString(env, key, String(fallback));
  if (raw !== "true" && raw !== "false") {
    throw new ConfigError("CONFIG_NOT_FLAG", key, `${key} must be true or false, got "${raw}"`);
  }
  return raw === "true";
}

export function envInt(env: Env, key: string, fallback: number, opts: { min: number; max: number }): number {
  const raw = envString(env, key, String(fallback));
  const n = Number(raw);
  if (!Number.isInteger(n)) {
    throw new ConfigError("CONFIG_NOT_INT", key, `${key} must be an integer, got "${raw}"`);
  }
  if (n < opts.min || n > opts.max) {
    throw new ConfigError("CONFIG_OUT_OF_RANGE", key, `${key} must be from ${opts.min} to ${opts.max}, got ${n}`);
  }
  return n;
}
