import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

export const options = { skip: !process.env.GITHUB_ACTIONS && !process.env.CHROME_BIN };

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Chrome with every request answered here, so the real page runs on its real host names without a network. */
export async function browser(t, serve) {
  const dir = mkdtempSync(tmpdir() + "/pulse-browser-");
  const chrome = spawn(process.env.CHROME_BIN || "google-chrome", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--disable-background-networking",
    "--user-data-dir=" + dir, "--remote-debugging-port=0", "about:blank",
  ], { stdio: "ignore" });
  const ended = new Promise(resolve => chrome.once("exit", resolve));
  let ws, close;
  t.after(async () => {
    // Closing the browser lets its helper processes finish before their profile is removed.
    if (close) await close().catch(() => {});
    else chrome.kill();
    await ended;
    ws?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const portFile = dir + "/DevToolsActivePort";
  let address;
  for (let i = 0; i < 150 && !address; i++) {
    const [port, path] = existsSync(portFile) ? readFileSync(portFile, "utf8").split("\n") : [];
    if (path) address = "ws://127.0.0.1:" + port + path;
    else await pause(100);
  }
  assert.ok(address, "Chrome did not start");
  ws = new WebSocket(address);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let next = 0, sessionId;
  const pending = new Map();
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++next, { resolve, reject });
    ws.send(JSON.stringify({ id: next, method, params, sessionId }));
  });
  ws.onmessage = async ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (id) {
      const { resolve, reject } = pending.get(id);
      pending.delete(id);
      return error ? reject(Error(error.message)) : resolve(result);
    }
    if (method !== "Fetch.requestPaused") return;
    const { url, method: verb, headers, postData } = params.request;
    const response = await serve(new Request(url, { method: verb, headers, body: postData }));
    await send("Fetch.fulfillRequest", {
      requestId: params.requestId, responseCode: response.status,
      responseHeaders: [...response.headers].map(([name, value]) => ({ name, value })),
      body: Buffer.from(await response.arrayBuffer()).toString("base64"),
    }).catch(() => {}); // the page may have moved on
  };
  close = () => {
    sessionId = undefined;
    return send("Browser.close");
  };
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  ({ sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }));
  await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  async function run(expression) {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    assert.ok(!exceptionDetails, exceptionDetails?.exception?.description);
    return result.value;
  }
  async function until(expression) {
    for (let i = 0; i < 100; i++) {
      if (await run(expression).catch(() => false)) return;
      await pause(50);
    }
    assert.fail("Timed out: " + expression + " at " + await run("location.href"));
  }
  const open = async (url, ready) => {
    await send("Page.navigate", { url });
    await until("location.href.startsWith(" + JSON.stringify(url) + ") && document.readyState === 'complete' && (" + ready + ")");
  };
  const size = (width, mobile) => send("Emulation.setDeviceMetricsOverride", { width, height: 812, deviceScaleFactor: 1, mobile });
  const key = async (key, modifiers = 0) => {
    for (const type of ["rawKeyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", { type, key, modifiers, windowsVirtualKeyCode: { Escape: 27, Enter: 13, k: 75 }[key] });
  };
  const tap = async selector => {
    // A touch goes to what is on screen, so wait until the menu has stopped moving and is painted.
    const [x, y] = await run(`(async () => { const node = document.querySelector(${JSON.stringify(selector)});
      node.scrollIntoView({ block: "nearest" });
      await Promise.all(document.getAnimations().map(animation => animation.finished));
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      const box = node.getBoundingClientRect();
      return [box.x + box.width / 2, box.y + box.height / 2]; })()`);
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  return { send, run, until, open, size, key, tap };
}
