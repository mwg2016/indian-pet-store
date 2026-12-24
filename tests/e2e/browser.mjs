// Minimal headless-Chrome driver over the DevTools protocol (no Playwright/Puppeteer dependency).
// Used by admin-ui.mjs (page smoke test) and admin-flows.mjs (clicks through real staff tasks).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

export async function launch({ base, out, port = 9333 }) {
  mkdirSync(out, { recursive: true });
  const chrome = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].find((p) => p && existsSync(p));
  if (!chrome) throw new Error("Chrome/Edge not found; set CHROME_PATH");
  const proc = spawn(chrome, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${join(out, "profile")}`, "--no-first-run", "--disable-gpu", "--window-size=1366,900", "about:blank"], { stdio: "ignore" });

  let wsUrl;
  for (let i = 0; i < 50 && !wsUrl; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
      if (r.ok) wsUrl = (await r.json()).webSocketDebuggerUrl;
    } catch {}
    if (!wsUrl) await sleep(200);
  }
  if (!wsUrl) throw new Error("Chrome DevTools not reachable");

  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    } else if (m.method) onEvent(m);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(J({ id, method, params })); });

  // Problems seen since the last reset(): uncaught exceptions, console.error, API calls with 4xx/5xx.
  let log = { console: [], api: [] };
  function onEvent(m) {
    if (m.method === "Runtime.exceptionThrown") log.console.push(`exception: ${m.params.exceptionDetails?.exception?.description?.split("\n")[0] ?? m.params.exceptionDetails?.text}`);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") log.console.push(`console.error: ${m.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)}`);
    if (m.method === "Network.responseReceived") {
      const { url, status } = m.params.response;
      if (url.includes("/api/") && status >= 400) log.api.push(`${status} ${new URL(url).pathname}`);
    }
  }
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");

  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] ?? r.exceptionDetails.text);
    return r.result?.value;
  };

  // In-page helpers. Searches inside an open <dialog> first, since modals sit on top of the page.
  const H = `
    const __scope = () => document.querySelector("dialog[open]") ?? document;
    const __norm = (s) => (s ?? "").replace(/\\s+/g, " ").trim();
    const __find = (text, sel, exact) => [...__scope().querySelectorAll(sel || "button, a, [role=tab], [role=radio]")]
      .find((e) => !e.disabled && (exact === false ? __norm(e.innerText).includes(text) : __norm(e.innerText) === text));
    const __field = (label) => {
      if (label.startsWith("#") || label.startsWith("[")) return document.querySelector(label);
      const l = [...__scope().querySelectorAll("label")].find((x) => __norm(x.innerText).startsWith(label));
      if (!l) throw new Error("No field labelled " + label);
      return l.htmlFor ? document.getElementById(l.htmlFor) : l.querySelector("input, textarea, select");
    };
    const __set = (el, value) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };`;
  // Each call gets its own function scope, so the helper consts can be declared again next time.
  const run = (expr) => evaluate(`(() => { ${H}\n return ${expr}; })()`);

  const page = {
    base,
    send,
    evaluate,
    get log() { return log; },
    reset() { log = { console: [], api: [] }; },
    async open(path) {
      await send("Page.navigate", { url: base + path });
      for (let i = 0; i < 40; i++) {
        await sleep(250);
        if (await evaluate(`!!document.querySelector("main h1, h1") && !document.querySelector('[role="status"]')`).catch(() => false)) break;
      }
      await sleep(500);
    },
    async click(text, { sel, exact = true, timeout = 8000 } = {}) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        if (await run(`(() => { const e = __find(${J(text)}, ${J(sel ?? "")}, ${exact}); if (!e) return false; e.scrollIntoView({ block: "center" }); e.click(); return true; })()`)) return;
        await sleep(150);
      }
      throw new Error(`No enabled button/link "${text}"`);
    },
    async fill(label, value) {
      await run(`(() => { const el = __field(${J(label)}); if (!el) throw new Error("No field ${label.replace(/"/g, "")}"); __set(el, ${J(String(value))}); })()`);
    },
    async press(label, key) {
      await run(`(() => { const el = __field(${J(label)}); el.focus(); for (const t of ["keydown", "keypress", "keyup"]) el.dispatchEvent(new KeyboardEvent(t, { key: ${J(key)}, code: ${J(key)}, bubbles: true, cancelable: true })); })()`);
    },
    async waitFor(expression, what, timeout = 10000) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        // DOM nodes can't be returned by value, so return primitives (use !! for elements).
        const v = await run(`(() => { try { const v = ${expression}; return v instanceof Node ? true : v; } catch { return null; } })()`).catch(() => null);
        if (v) return v;
        await sleep(200);
      }
      throw new Error(`Timed out waiting for ${what}`);
    },
    text: (selector = "main") => evaluate(`(document.querySelector(${J(selector)}) ?? document.body).innerText`),
    async screenshot(name) {
      const shot = await send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(out, `${name}.png`), Buffer.from(shot.data, "base64"));
    },
    async viewport(width, height, mobile = false) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
    },
    close() {
      ws.close();
      proc.kill();
    },
  };
  await page.viewport(1366, 900);
  return page;
}

/**
 * Sign in as a staff user through the page's own origin (sets the HttpOnly session cookie) and return an op() caller.
 * The password comes from ADMIN_PASSWORD unless given (the owner sets it with scripts/staff-password.mjs or in Staff users).
 */
export async function signIn(page, email, password = process.env.ADMIN_PASSWORD) {
  if (!password) throw new Error("Set ADMIN_PASSWORD to this staff member's admin password.");
  await page.open("/admin/login");
  const status = await page.evaluate(`fetch("/api/admin/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: ${J(J({ email, password }))} }).then((r) => r.status)`);
  if (status !== 200) throw new Error(`Sign-in failed (${status}). Check ADMIN_EMAIL / ADMIN_PASSWORD and that the Worker is running.`);
  const csrf = await page.evaluate(`fetch("/api/admin/auth/session").then((r) => r.json()).then((j) => j.csrf)`);
  return async (name, input = {}) => {
    const r = await page.evaluate(`fetch("/api/admin/op/${name}", { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": ${J(csrf)} }, body: ${J(J(input))} }).then((r) => r.json())`);
    if (r.error) throw new Error(`${name}: ${r.error.code} ${r.error.message}`);
    return r.result;
  };
}
