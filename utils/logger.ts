import fs from "node:fs";
import path from "node:path";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

export interface FileSinkOptions {
  /** Directory for log files; created if missing. File name is `<service>.log`. */
  dir: string;
  /** Rotate when the active file would exceed this size. Default 10 MB. */
  maxBytes?: number;
  /** Rotated archives to keep (`<service>.log.1..N`). Default 5. */
  maxFiles?: number;
  /** Pause after a failed write before the file is tried again. Default 60 s. */
  retryDelayMs?: number;
}

export interface LoggerOptions {
  level?: LogLevel;
  baseFields?: Record<string, unknown>;
  file?: FileSinkOptions;
}

interface Sink {
  write(line: string): void;
}

function sinkNotice(level: LogLevel, msg: string, fields: Record<string, unknown>): string {
  return JSON.stringify({ ts: new Date().toISOString(), level, service: "logger", msg, ...fields }) + "\n";
}

/**
 * Size-rotated append-only file sink. Synchronous writes are deliberate: log volume here is
 * a few lines per minute, and losing the tail of a crash is worse than the sync cost.
 * After a filesystem error the sink pauses (one stderr notice per outage) instead of crash-looping,
 * tries again after the delay, and records how many lines the file missed.
 */
class FileSink implements Sink {
  private readonly dir: string;
  private readonly filePath: string;
  private readonly maxBytes: number;
  private readonly maxFiles: number;
  private readonly retryDelayMs: number;
  private size: number;
  private retryAtMs: number | null = null;
  private droppedLines = 0;

  constructor(service: string, opts: FileSinkOptions) {
    this.maxBytes = opts.maxBytes ?? 10_000_000;
    this.maxFiles = opts.maxFiles ?? 5;
    this.retryDelayMs = opts.retryDelayMs ?? 60_000;
    this.dir = opts.dir;
    fs.mkdirSync(/*turbopackIgnore: true*/ this.dir, { recursive: true });
    this.filePath = path.join(this.dir, `${service}.log`);
    this.size = this.sizeOnDisk();
  }

  write(line: string): void {
    const recovering = this.retryAtMs !== null;
    if (this.retryAtMs !== null && Date.now() < this.retryAtMs) {
      this.droppedLines += 1;
      return;
    }
    try {
      if (recovering) {
        fs.mkdirSync(/*turbopackIgnore: true*/ this.dir, { recursive: true });
        this.size = this.sizeOnDisk();
        const notice = sinkNotice("warn", "file sink writing again", {
          code: "LOG_FILE_SINK_RECOVERED",
          file: this.filePath,
          droppedLines: this.droppedLines,
        });
        this.append(notice);
        process.stderr.write(notice);
        this.retryAtMs = null;
        this.droppedLines = 0;
      }
      this.append(line);
    } catch (err) {
      if (this.retryAtMs === null) {
        process.stderr.write(
          sinkNotice("error", "file sink write failed; retrying after a delay", {
            code: "LOG_FILE_SINK_FAILED",
            file: this.filePath,
            retryDelayMs: this.retryDelayMs,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
      this.retryAtMs = Date.now() + this.retryDelayMs;
      this.droppedLines += 1;
    }
  }

  private append(line: string): void {
    const bytes = Buffer.byteLength(line, "utf8");
    if (this.size + bytes > this.maxBytes && this.size > 0) this.rotate();
    fs.appendFileSync(/*turbopackIgnore: true*/ this.filePath, line, "utf8");
    this.size += bytes;
  }

  private sizeOnDisk(): number {
    return fs.existsSync(/*turbopackIgnore: true*/ this.filePath) ? fs.statSync(/*turbopackIgnore: true*/ this.filePath).size : 0;
  }

  /** The active file moves aside first: if it is locked, the rotation fails before any archive is shifted. */
  private rotate(): void {
    const staging = `${this.filePath}.rotating`;
    fs.renameSync(/*turbopackIgnore: true*/ this.filePath, staging);
    try {
      const oldest = `${this.filePath}.${this.maxFiles}`;
      if (fs.existsSync(/*turbopackIgnore: true*/ oldest)) fs.rmSync(/*turbopackIgnore: true*/ oldest);
      for (let i = this.maxFiles - 1; i >= 1; i--) {
        const from = `${this.filePath}.${i}`;
        if (fs.existsSync(/*turbopackIgnore: true*/ from)) fs.renameSync(/*turbopackIgnore: true*/ from, `${this.filePath}.${i + 1}`);
      }
      fs.renameSync(/*turbopackIgnore: true*/ staging, `${this.filePath}.1`);
    } catch (err) {
      fs.renameSync(/*turbopackIgnore: true*/ staging, this.filePath);
      throw err;
    }
    this.size = 0;
  }
}

function buildLogger(
  service: string,
  level: LogLevel,
  baseFields: Record<string, unknown>,
  sink: Sink | null,
): Logger {
  const threshold = LEVEL_ORDER[level];

  function emit(lvl: LogLevel, msg: string, fields?: Record<string, unknown>): void {
    if (LEVEL_ORDER[lvl] < threshold) return;
    const line =
      JSON.stringify({
        ts: new Date().toISOString(),
        level: lvl,
        service,
        msg,
        ...baseFields,
        ...fields,
      }) + "\n";
    if (lvl === "error") process.stderr.write(line);
    else process.stdout.write(line);
    sink?.write(line);
  }

  return {
    debug: (msg, fields) => emit("debug", msg, fields),
    info: (msg, fields) => emit("info", msg, fields),
    warn: (msg, fields) => emit("warn", msg, fields),
    error: (msg, fields) => emit("error", msg, fields),
    child: (fields) => buildLogger(service, level, { ...baseFields, ...fields }, sink),
  };
}

/**
 * Structured JSON-lines logger (stdout/stderr, plus an optional size-rotated file sink).
 * Zero dependencies by design: log output is a monitoring contract, so we keep full control.
 *
 * `createLogger(service, "info")` — console only (CLIs, tests).
 * `createLogger(service, { level, file: { dir } })` — console + `<dir>/<service>.log` (long-running services).
 */
export function createLogger(
  service: string,
  levelOrOptions: LogLevel | LoggerOptions = "info",
  baseFields: Record<string, unknown> = {},
): Logger {
  const opts: LoggerOptions =
    typeof levelOrOptions === "string" ? { level: levelOrOptions, baseFields } : levelOrOptions;
  const sink = opts.file !== undefined ? new FileSink(service, opts.file) : null;
  return buildLogger(service, opts.level ?? "info", opts.baseFields ?? {}, sink);
}

export function isLogLevel(v: string): v is LogLevel {
  return v === "debug" || v === "info" || v === "warn" || v === "error";
}
