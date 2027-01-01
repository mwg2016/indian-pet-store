import { loadScript } from "./scripts";

/**
 * Microsoft Clarity (visitor recordings and heatmaps) for the storefront.
 *
 * Pages that show a customer's own details are never recorded: their links also carry signed tokens
 * (/order/…?t=…) that open the order, and Clarity stores page addresses. Checkout is recorded with
 * its text masked. Layout masks the private pages too, in case one is still on screen as recording resumes.
 */
const PROJECT_ID = "10244fiuf93";
const PRIVATE = /^\/(order|account|preferences|admin)(\/|$)/;

type Clarity = ((...args: unknown[]) => void) & { q?: unknown[]; v?: string };
declare global {
  interface Window {
    clarity?: Clarity;
  }
}

export const isPrivate = (path: string) => PRIVATE.test(path);
let state: "idle" | "on" | "paused" | "off" = "idle";
let timer: number | undefined;

function load() {
  state = "on";
  const stub: Clarity = (...args) => {
    // On Back the address has already changed when Clarity sends its last batch: keep link tokens out of it.
    if (args[0] === "start") Object.assign(args[1] as object, { drop: ["t", "next"] });
    (stub.q = stub.q || []).push(args);
  };
  window.clarity = stub;
  loadScript(`https://www.clarity.ms/tag/${PROJECT_ID}`).catch(() => {}); // blocked or offline: the store works without it
}

/** Runs before the address changes, so Clarity never sees a private one. */
function pause() {
  window.clearTimeout(timer);
  if (state !== "on") return;
  if (window.clarity?.v) {
    window.clarity("stop");
    state = "paused";
  }
}

/** Runs after the address changed. The short wait lets the new page render first. */
function resume() {
  window.clearTimeout(timer);
  if (isPrivate(window.location.pathname)) {
    // Still loading: a function that looks already loaded makes Clarity's script stand down until the next full page load.
    if (state === "on") {
      window.clarity = Object.assign(() => {}, { v: "off" });
      state = "off";
    }
    return;
  }
  timer = window.setTimeout(() => {
    if (state === "idle") load();
    else if (state === "paused") {
      state = "on";
      window.clarity?.("start", { projectId: PROJECT_ID });
    }
  }, 250);
}

/** Call once, before the router is created (see main.tsx) and before Clarity loads. */
export function startClarity() {
  let current = window.location.pathname + window.location.search;
  for (const method of ["pushState", "replaceState"] as const) {
    const original = window.history[method];
    window.history[method] = function (this: History, data: unknown, unused: string, url?: string | URL | null) {
      const next = url == null ? window.location : new URL(url, window.location.href);
      const changed = next.pathname + next.search !== current;
      if (changed) pause();
      original.call(this, data, unused, url);
      if (!changed) return;
      current = window.location.pathname + window.location.search;
      resume();
    };
  }
  window.addEventListener("popstate", () => {
    const now = window.location.pathname + window.location.search;
    if (now === current) return;
    pause();
    current = now;
    resume();
  });
  resume();
}
