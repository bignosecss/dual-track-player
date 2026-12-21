// Headless Chrome over the DevTools Protocol. No dependencies; node 22+.
// Shared by render.mjs, check-page.mjs and measure-text.mjs.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { toolPath } from "./spec.mjs";

export const CHROME = toolPath(
  "CHROME_PATH",
  [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ],
  "google-chrome",
);

/**
 * Launch a throwaway headless Chrome with one page target.
 * Returns { send, evaluate, screenshot, setMetrics, setEmulatedMedia, close }.
 */
export async function launchChrome({ width = 1440, height = 1080 } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "arch-diagram-profile-"));
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--disable-gpu",
      "--force-device-scale-factor=1",
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const portFile = join(profile, "DevToolsActivePort");
  let port = 0;
  for (let i = 0; i < 200 && !port; i++) {
    if (existsSync(portFile)) port = Number(readFileSync(portFile, "utf8").split("\n")[0]) || 0;
    if (!port) await sleep(50);
  }
  const cleanup = () => {
    chrome.kill("SIGKILL");
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  };
  if (!port) {
    cleanup();
    throw new Error(`Chrome did not open a DevTools port (CHROME_PATH=${CHROME})`);
  }
  let target;
  try {
    target = await (
      await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })
    ).json();
  } catch (error) {
    cleanup();
    throw error;
  }
  let ws;
  try {
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
  } catch (error) {
    cleanup();
    throw error;
  }
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    const job = msg.id && pending.get(msg.id);
    if (!job) return;
    pending.delete(msg.id);
    if (msg.error) job.reject(new Error(msg.error.message));
    else job.resolve(msg.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const i = ++id;
      pending.set(i, { resolve, reject });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const evaluate = async (expression) => {
    const res = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) {
      throw new Error(
        `page error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`,
      );
    }
    return res.result?.value;
  };
  const screenshot = async (format = "png") => {
    const { data } = await send("Page.captureScreenshot", { format });
    return Buffer.from(data, "base64");
  };
  const setMetrics = (m) =>
    send("Emulation.setDeviceMetricsOverride", {
      width: m.width,
      height: m.height,
      deviceScaleFactor: m.dsf ?? 1,
      mobile: false,
    });
  const setEmulatedMedia = (features) => send("Emulation.setEmulatedMedia", { features });
  const close = () => {
    try {
      ws.close();
    } catch {
      /* already closed */
    }
    cleanup();
  };
  await send("Page.enable");
  await send("Runtime.enable");
  return { send, evaluate, screenshot, setMetrics, setEmulatedMedia, close };
}

/** Poll an expression in the page until it returns truthy. */
export async function waitFor(cdp, expression, { timeoutMs = 10000, intervalMs = 50 } = {}) {
  const start = Date.now();
  for (;;) {
    try {
      if (await cdp.evaluate(expression)) return true;
    } catch {
      /* navigating; try again */
    }
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for: ${expression}`);
    await sleep(intervalMs);
  }
}
