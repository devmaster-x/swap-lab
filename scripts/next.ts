/**
 * Runs the web framework with its usage reporting switched off.
 * Usage: node scripts/next.ts <dev|build|start> [options]
 */

import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import { PROJECT_ROOT } from "../consts/config.ts";

export function startNext(args: string[], options: SpawnOptions = {}): ChildProcess {
  const program = createRequire(import.meta.url).resolve("next/dist/bin/next");
  return spawn(process.execPath, [program, ...args], {
    // The folder's name as the disk writes it: a differently typed one makes the framework see two copies.
    cwd: fs.realpathSync.native(PROJECT_ROOT),
    stdio: "inherit",
    ...options,
    env: { ...(options.env ?? process.env), NEXT_TELEMETRY_DISABLED: "1" },
  });
}

if (import.meta.main) {
  startNext(process.argv.slice(2)).on("exit", (code) => (process.exitCode = code ?? 1));
}
