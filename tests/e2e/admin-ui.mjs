// Admin UI smoke test in a real headless Chrome: opens every admin page as the owner, waits for data,
// and reports render crashes, console errors, failed API calls, visible error banners and sideways
// scrolling. Screenshots go to the output folder.
// Usage: node tests/e2e/admin-ui.mjs [uiBaseUrl] [outDir]
//   uiBaseUrl: the Vite dev server (e.g. http://localhost:5173) or a deployed staging site. Sign-in: ADMIN_EMAIL (default owner@petstore.test) + ADMIN_PASSWORD.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, signIn } from "./browser.mjs";

const BASE = process.argv[2] ?? "http://localhost:5173";
const OUT = process.argv[3] ?? join(tmpdir(), "petstore-admin-ui");
const page = await launch({ base: BASE, out: OUT });
const op = await signIn(page, process.env.ADMIN_EMAIL ?? "owner@petstore.test");

// Real ids for detail pages.
const firstId = async (name) => {
  const r = await op(name, { limit: 1 });
  return (r.items ?? r)[0]?.id ?? 1;
};
const ids = {
  order: await firstId("list_orders"),
  product: await firstId("list_products"),
  customer: await firstId("list_customers"),
  campaign: await firstId("list_campaigns"),
  conversation: await firstId("list_conversations"),
};

const PAGES = [
  ["dashboard", "/admin"],
  ["orders", "/admin/orders"],
  ["prescriptions", "/admin/prescriptions"],
  ["order-new", "/admin/orders/new"],
  ["order-detail", `/admin/orders/${ids.order}`],
  ["products", "/admin/products"],
  ["product-new", "/admin/products/new"],
  ["product-detail", `/admin/products/${ids.product}`],
  ["categories", "/admin/categories"],
  ["inventory", "/admin/inventory"],
  ["discounts", "/admin/discounts"],
  ["delivery", "/admin/delivery"],
  ["reports", "/admin/reports"],
  ["approvals", "/admin/approvals"],
  ["audit", "/admin/audit"],
  ["customers", "/admin/customers"],
  ["customer-detail", `/admin/customers/${ids.customer}`],
  ["reminders", "/admin/reminders"],
  ["inbox", "/admin/inbox"],
  ["inbox-thread", `/admin/inbox/${ids.conversation}`],
  ["templates", "/admin/templates"],
  ["campaigns", "/admin/campaigns"],
  ["campaign-new", "/admin/campaigns/new"],
  ["campaign-detail", `/admin/campaigns/${ids.campaign}`],
  ["outbox", "/admin/outbox"],
  ["settings", "/admin/settings"],
  ["users", "/admin/users"],
  ["mcp", "/admin/mcp"],
  ["import-export", "/admin/import-export"],
];
const MOBILE = [["m-dashboard", "/admin"], ["m-orders", "/admin/orders"], ["m-order-detail", `/admin/orders/${ids.order}`], ["m-customer", `/admin/customers/${ids.customer}`], ["m-campaign-new", "/admin/campaigns/new"]];

async function check(name, path, label) {
  page.reset();
  await page.open(path);
  const info = await page.evaluate(`(() => {
    const t = document.body.innerText || "";
    return {
      h1: document.querySelector("main h1, h1")?.innerText ?? null,
      crashed: /Unexpected Application Error|Something went wrong|Minified React error/i.test(t),
      alerts: [...document.querySelectorAll('[role="alert"]')].map((e) => e.innerText.trim()).filter(Boolean).slice(0, 3),
      textLen: (document.querySelector("main") ?? document.body).innerText.length,
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
    };
  })()`);
  await page.screenshot(name);
  const problems = [
    !info?.h1 && "no heading rendered",
    info?.crashed && "render crash",
    info?.textLen < 40 && "almost empty page",
    info?.overflowX && "horizontal overflow",
    ...(info?.alerts ?? []).map((a) => `alert: ${a.slice(0, 160)}`),
    ...page.log.console.map((c) => c.slice(0, 200)),
    ...page.log.api.map((a) => `API ${a}`),
  ].filter(Boolean);
  console.log(`${problems.length ? "✗" : "✓"} ${name.padEnd(16)} ${path.padEnd(28)} ${label ?? (info?.h1 ?? "").split("\n")[0]}${problems.length ? "\n    - " + problems.join("\n    - ") : ""}`);
  return { name, path, h1: info?.h1, problems };
}

const report = [];
for (const [name, path] of PAGES) report.push(await check(name, path));
await page.viewport(390, 844, true); // phone: sidebar collapses, no sideways scrolling
for (const [name, path] of MOBILE) report.push(await check(name, path, "(390px)"));

writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
const bad = report.filter((r) => r.problems.length).length;
console.log(`\n${report.length - bad} pages clean, ${bad} with problems. Screenshots: ${OUT}`);
page.close();
process.exit(bad ? 1 : 0);
