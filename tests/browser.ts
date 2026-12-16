/**
 * Drives an installed Chromium browser (Edge or Chrome) without a window, through its debugging protocol.
 * It runs with an empty profile of its own, so nothing of the user's browser is read or changed.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sleep } from "../utils/time.ts";

/** No single request to the browser may take longer, so a stuck browser fails the check instead of hanging it. */
const ANSWER_WITHIN_MS = 30_000;

const KNOWN_PLACES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

function findBrowser(): string {
  const wanted = process.env.BROWSER_PATH;
  const found = wanted ? [wanted].filter((p) => fs.existsSync(p)) : KNOWN_PLACES.filter((p) => fs.existsSync(p));
  if (found[0] === undefined) throw new Error("no Chrome or Edge found; set BROWSER_PATH to one");
  return found[0];
}

/** The promise's result, or an error naming what did not answer in time. */
async function inTime<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: the browser did not answer within ${ANSWER_WITHIN_MS / 1000} s`)), ANSWER_WITHIN_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

interface Exception {
  text: string;
  exception?: { description?: string };
}

/** The parts of the browser's messages this file reads. */
interface Details {
  type: string;
  args: Array<{ value?: unknown; description?: string }>;
  exceptionDetails: Exception;
  entry: { level: string; text: string; url?: string };
  request: { url: string; postData?: string };
  url: string;
}

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
}

interface Target {
  type: string;
  webSocketDebuggerUrl: string;
}

export interface Page {
  /** Errors and warnings the page reported. */
  readonly problems: string[];
  /** Every address the page asked for. */
  readonly requests: string[];
  /** What the page sent, and where to. */
  readonly posts: Array<{ url: string; body: string }>;
  /** Runs before the page's own scripts, on every load. */
  beforeLoad(script: string): Promise<void>;
  goto(url: string): Promise<void>;
  run<T>(expression: string): Promise<T>;
  /** Waits until the expression is true; fails with what the page shows. */
  until(expression: string, what: string, timeoutMs?: number): Promise<void>;
  press(key: "ArrowLeft" | "ArrowRight"): Promise<void>;
  screen(width: number, height: number, mobile?: boolean): Promise<void>;
  scheme(value: "light" | "dark"): Promise<void>;
  picture(file: string): Promise<void>;
  close(): Promise<void>;
}

/** Removes a profile this file made. The browser lets go of its files a moment after it ends. */
function removeProfile(profileDir: string): void {
  try {
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (err) {
    process.stderr.write(`the browser profile could not be removed: ${profileDir} (${(err as Error).message})\n`);
  }
}

export async function openBrowser(): Promise<Page> {
  // In the system's temporary folder: with a new profile on a slow disk the browser can fail to open any page.
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "swap-lab-browser-"));
  const child = spawn(
    findBrowser(),
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  const portFile = path.join(profileDir, "DevToolsActivePort");
  let target: Target | undefined;
  for (let attempt = 0; attempt < 150 && target === undefined; attempt++) {
    await sleep(200);
    if (!fs.existsSync(portFile)) continue;
    const port = fs.readFileSync(portFile, "utf-8").split("\n")[0];
    const pageList = fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    const list = (await inTime(pageList, "the list of pages")) as Target[];
    target = list.find((entry) => entry.type === "page");
  }
  if (target === undefined) {
    child.kill();
    removeProfile(profileDir);
    throw new Error("the browser did not start");
  }

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("no connection to the browser")));
  });
  await inTime(opened, "the connection");

  const problems: string[] = [];
  const requests: string[] = [];
  const posts: Array<{ url: string; body: string }> = [];
  const waiting = new Map<number, (message: Message) => void>();
  let nextId = 0;

  const send = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const id = ++nextId;
    const answer = new Promise<Record<string, unknown>>((resolve, reject) => {
      waiting.set(id, (message) =>
        message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result ?? {}),
      );
      socket.send(JSON.stringify({ id, method, params }));
    });
    return inTime(answer, method).finally(() => waiting.delete(id));
  };

  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data)) as Message;
    if (message.id !== undefined) {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
      return;
    }
    const params = (message.params ?? {}) as unknown as Details;
    if (message.method === "Runtime.consoleAPICalled" && ["error", "warning", "assert"].includes(params.type)) {
      const text = params.args
        .map((a) => String(a.value ?? a.description ?? ""))
        .join(" ");
      problems.push(`console ${params.type}: ${text}`);
    } else if (message.method === "Runtime.exceptionThrown") {
      const detail = params.exceptionDetails;
      problems.push(`uncaught: ${detail.exception?.description ?? detail.text}`);
    } else if (message.method === "Log.entryAdded" && ["error", "warning"].includes(params.entry.level)) {
      problems.push(`browser ${params.entry.level}: ${params.entry.text} ${params.entry.url ?? ""}`);
    } else if (message.method === "Network.requestWillBeSent") {
      requests.push(params.request.url);
      if (params.request.postData !== undefined) posts.push({ url: params.request.url, body: params.request.postData });
    } else if (message.method === "Network.webSocketCreated") {
      requests.push(params.url);
    }
  });

  for (const domain of ["Page", "Runtime", "Network", "Log"]) await send(`${domain}.enable`);

  const run = async <T>(expression: string): Promise<T> => {
    const answer = (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })) as {
      result?: { value?: unknown };
      exceptionDetails?: Exception;
    };
    if (answer.exceptionDetails) {
      throw new Error(`in the page: ${answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text}`);
    }
    return answer.result?.value as T;
  };

  const until = async (expression: string, what: string, timeoutMs = 20_000): Promise<void> => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      // A page that is loading again can refuse one evaluation.
      if (await run<boolean>(`Boolean(${expression})`).catch(() => false)) return;
      await sleep(150);
    }
    const text = await run<string>("document.body.innerText").catch(() => "(unreadable)");
    throw new Error(`${what} did not happen within ${timeoutMs / 1000} s. The page shows:\n${text}\n${problems.join("\n")}`);
  };

  return {
    problems,
    requests,
    posts,
    run,
    until,
    beforeLoad: async (script) => {
      await send("Page.addScriptToEvaluateOnNewDocument", { source: script });
    },
    goto: async (url) => {
      await send("Page.navigate", { url });
      await until(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`, `loading ${url}`);
    },
    press: async (key) => {
      const code = key === "ArrowLeft" ? 37 : 39;
      for (const type of ["keyDown", "keyUp"]) {
        await send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
      }
    },
    screen: async (width, height, mobile = false) => {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    },
    scheme: async (value) => {
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
    },
    picture: async (file) => {
      const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      fs.writeFileSync(file, Buffer.from(String(data), "base64"));
    },
    close: async () => {
      const ended = new Promise((resolve) => child.once("exit", resolve));
      await send("Browser.close").catch(() => child.kill());
      socket.close();
      await Promise.race([ended, sleep(5_000).then(() => child.kill())]);
      removeProfile(profileDir);
    },
  };
}
