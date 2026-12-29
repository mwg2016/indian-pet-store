// Clicks through everyday staff tasks in a real headless Chrome, the way a person would:
//   1. create a product with a variant and opening stock, then publish it
//   2. take a walk-in order for it on the "New order" page
//   3. move that store-pickup order through confirm → packed → ready for pickup → collected → completed
//   4. part-refund that order (preview, then confirm)
//   5. receive stock with a batch and expiry in Inventory
//   6. collect cash on a pay-at-store phone order
//   7. create a category
//   8. create a coupon in Discounts
//   9. draft a WhatsApp campaign, preview the audience and approve the send (typed SEND)
//  10. tag a customer
//  11. switch through every Settings tab
// Each step is checked against the server (not just the screen). Creates test data: run on dev/staging only.
// Usage: node tests/e2e/admin-flows.mjs [uiBaseUrl] [outDir]
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, signIn, sleep } from "./browser.mjs";

const BASE = process.argv[2] ?? "http://localhost:5173";
const OUT = process.argv[3] ?? join(tmpdir(), "petstore-admin-flows");
const page = await launch({ base: BASE, out: OUT, port: 9334 });
const op = await signIn(page, process.env.ADMIN_EMAIL ?? "owner@petstore.test");

const stamp = Date.now().toString(36).slice(-5).toUpperCase();
const results = [];
const ctx = {};

async function flow(name, fn) {
  page.reset();
  try {
    await fn();
    const noise = [...page.log.console, ...page.log.api.map((a) => `API ${a}`)];
    if (noise.length) throw new Error(`worked, but with errors on the page:\n      ${noise.join("\n      ")}`);
    results.push([name, true]);
    console.log(`✓ ${name}`);
  } catch (e) {
    results.push([name, false]);
    console.log(`✗ ${name}\n    ${e.message}`);
    await page.screenshot(`fail-${name.replace(/\W+/g, "-").toLowerCase()}`).catch(() => {});
  }
}
const h1 = () => page.evaluate(`document.querySelector("main h1")?.innerText ?? ""`);
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

await flow("Create a product with a variant and publish it", async () => {
  const name = `UI Flow Kibble ${stamp}`;
  ctx.productName = name;
  await page.open("/admin/products/new");
  await page.fill("Product name", name);
  await page.fill("Brand", "FlowBrand");
  await page.click("Add a size");
  await page.waitFor(`!!document.querySelector("dialog[open]")`, "the size form");
  await page.fill("SKU", `UIF-${stamp}`);
  await page.fill("Pack / size label", "1 kg");
  await page.fill("MRP (incl. GST)", "500");
  await page.fill("Selling price (incl. GST)", "450");
  await page.fill("Opening stock", "12");
  await page.click("Add size", { sel: "dialog[open] button" });
  await page.waitFor(`!document.querySelector("dialog[open]")`, "size form closed");
  await page.click("Publish");
  const id = await page.waitFor(`location.pathname.match(/^\\/admin\\/products\\/(\\d+)$/)?.[1]`, "redirect to the new product");
  ctx.productId = Number(id);
  await page.waitFor(`document.querySelector("main h1")?.innerText.includes(${JSON.stringify(name)})`, "product heading");
  const p = await op("get_product", { id: ctx.productId });
  expect(p.status === "published", `server status is ${p.status}`);
  const v = p.variants[0];
  expect(v?.sku === `UIF-${stamp}` && v.price_paise === 45000 && v.mrp_paise === 50000, `variant saved wrong: ${JSON.stringify(v)}`);
  expect(v.stock_on_hand === 12 || v.available === 12, `opening stock not recorded: ${JSON.stringify(v)}`);
  ctx.variantId = v.id;
});

await flow("Take a walk-in order on the New order page", async () => {
  expect(ctx.variantId, "needs the published product from step 1");
  const phone = `98${String(Date.now()).slice(-8)}`;
  const c = await op("create_customer", { name: `Flow Buyer ${stamp}`, phone });
  await page.open("/admin/orders/new");
  await page.click("Walk-in", { exact: false });
  await page.fill("#cust-q", phone);
  await page.click(c.phone_e164 ?? phone, { exact: false, timeout: 10000 });
  await page.waitFor(`document.body.innerText.includes("Flow Buyer ${stamp}") && !!__find("Change")`, "customer selected");
  await page.fill("#prod-q", ctx.productName);
  await page.click(ctx.productName, { exact: false, timeout: 10000 });
  await page.click("Add");
  await page.waitFor(`__norm(document.body.innerText).includes("₹450")`, "line in the order summary");
  await page.click("Create order");
  const id = await page.waitFor(`location.pathname.match(/^\\/admin\\/orders\\/(\\d+)$/)?.[1]`, "redirect to the new order", 15000);
  ctx.orderId = Number(id);
  const o = await op("get_order", { order_id: ctx.orderId });
  expect(o.status === "placed" && o.total_paise === 45000, `order is ${o.status} ₹${o.total_paise / 100}`);
  expect(o.source === "walkin" && o.fulfillment_type === "pickup" && o.payment_status === "paid", `source/fulfilment/payment ${o.source}/${o.fulfillment_type}/${o.payment_status}`);
  ctx.orderNumber = o.order_number;
});

await flow("Move the order through every status with the buttons", async () => {
  expect(ctx.orderId, "needs the order from step 2");
  await page.open(`/admin/orders/${ctx.orderId}`);
  const seen = [];
  for (const [button, status, label] of [["Confirm order", "confirmed", "Confirmed"], ["Mark packed", "processing", "Packed"], ["Mark ready for pickup", "out_for_delivery", "Ready for pickup"], ["Mark collected", "delivered", "Collected"], ["Mark completed", "completed", "Completed"]]) {
    await page.click(button);
    await page.click(button, { sel: "dialog[open] button" });
    await page.waitFor(`!document.querySelector("dialog[open]") && document.querySelector("main h1")?.innerText.includes(${JSON.stringify(label)})`, `status "${label}" on screen`);
    const o = await op("get_order", { order_id: ctx.orderId });
    expect(o.status === status, `after "${button}" the server says ${o.status}`);
    seen.push(label);
  }
  const o = await op("get_order", { order_id: ctx.orderId });
  expect(o.history.length === 6, `timeline has ${o.history.length} entries`);
  expect(!(await page.text()).includes("Send out for delivery"), "pickup order still offers delivery");
});

await flow("Part-refund the order (preview, then confirm)", async () => {
  expect(ctx.orderId, "needs the order from step 2");
  await page.open(`/admin/orders/${ctx.orderId}`);
  await page.click("Refund");
  await page.fill("Refund amount", "100");
  await page.fill("Reason", "Damaged pack returned by customer");
  await page.click("Preview refund", { sel: "dialog[open] button" });
  await page.click("Confirm refund", { sel: "dialog[open] button", exact: false });
  await page.waitFor(`document.querySelector("dialog[open]")?.innerText.includes("Refund of")`, "refund done message");
  await page.click("Done", { sel: "dialog[open] button" });
  const o = await op("get_order", { order_id: ctx.orderId });
  expect(o.amount_refunded_paise === 10000 && o.refunds.length === 1, `refunded ${o.amount_refunded_paise}, ${o.refunds.length} refund rows`);
  await page.waitFor(`document.querySelector("main").innerText.includes("Refunded")`, "refund shown on the order");
});

await flow("Receive stock with a batch and expiry in Inventory", async () => {
  expect(ctx.variantId, "needs the product from step 1");
  const before = (await op("get_product", { id: ctx.productId })).variants[0].stock_on_hand;
  await page.open("/admin/inventory");
  await page.click("Adjust stock");
  await page.fill("#vp-q", `UIF-${stamp}`);
  await page.click(ctx.productName, { sel: "dialog[open] button", exact: false, timeout: 10000 });
  // A product with one variant is picked straight away; otherwise choose the variant.
  await page.waitFor(`!!(__find("Change", "dialog[open] button") || __find(${JSON.stringify(`UIF-${stamp}`)}, "dialog[open] button", false))`, "variant list or picked variant");
  if (!(await page.evaluate(`!![...document.querySelectorAll("dialog[open] button")].find((b) => b.innerText.trim() === "Change")`))) await page.click(`UIF-${stamp}`, { sel: "dialog[open] button", exact: false });
  await page.click("Received from supplier", { sel: "dialog[open] label", exact: false });
  await page.fill("Quantity to add", "5");
  await page.fill("Batch / lot number", `B-${stamp}`);
  await page.fill("Expiry date", "2027-12-31");
  await page.click("Save adjustment", { sel: "dialog[open] button" });
  await page.waitFor(`!document.querySelector("dialog[open]")`, "modal closed");
  const v = (await op("get_product", { id: ctx.productId })).variants[0];
  expect(v.stock_on_hand === before + 5, `stock ${before} → ${v.stock_on_hand}`);
  const batches = await op("list_batches", { variant_id: ctx.variantId });
  const b = (batches.items ?? batches).find((x) => x.batch_no === `B-${stamp}`);
  expect(b && b.quantity === 5 && b.expiry_date === "2027-12-31", `batch ${JSON.stringify(b)}`);
});

await flow("Collect cash on a pay-at-store phone order", async () => {
  expect(ctx.variantId, "needs the product from step 1");
  const phone = `97${String(Date.now()).slice(-8)}`;
  const r = await op("create_order", { customer: { name: `Flow COD ${stamp}`, phone }, items: [{ variant_id: ctx.variantId, quantity: 1 }], fulfillment: "pickup", payment_method: "cod", source: "phone" });
  const id = r.order?.id ?? r.id;
  await page.open(`/admin/orders/${id}`);
  await page.waitFor(`document.querySelector("main").innerText.includes("Collect payment")`, "collect payment panel");
  await page.click("Record collection");
  await page.waitFor(`!document.querySelector("main").innerText.includes("Collect payment")`, "panel gone after collection");
  const o = await op("get_order", { order_id: id });
  expect(o.payment_status === "paid" && o.amount_paid_paise === o.total_paise, `payment ${o.payment_status}, paid ${o.amount_paid_paise}/${o.total_paise}`);
});

await flow("Create a category", async () => {
  const name = `Flow Cat ${stamp}`;
  await page.open("/admin/categories");
  await page.click("New category");
  await page.fill("Name", name);
  await page.click("Save", { sel: "dialog[open] button" });
  await page.waitFor(`!document.querySelector("dialog[open]") && document.querySelector("main").innerText.includes(${JSON.stringify(name)})`, "category in the list");
  const cats = await op("list_categories", { include_inactive: true });
  expect((cats.items ?? cats).some((c) => c.name === name), "category not on the server");
});

await flow("Create a coupon in Discounts", async () => {
  const code = `FLOW${stamp}`;
  await page.open("/admin/discounts");
  await page.click("New discount");
  await page.fill("Code", code);
  await page.fill("Name", `Flow test ${stamp}`);
  await page.fill("Percent off", "10");
  await page.click("Create discount", { sel: "dialog[open] button" });
  await page.waitFor(`!document.querySelector("dialog[open]") && document.querySelector("main").innerText.includes(${JSON.stringify(code)})`, "coupon in the list");
  const list = await op("list_discounts", { q: code });
  const d = (list.items ?? list).find((x) => x.code === code);
  expect(d && d.type === "percent" && d.value === 1000 && d.is_active === 1, `server has ${JSON.stringify(d)}`); // percent in basis points
  ctx.discountId = d.id;
});

// The new-campaign page: template and its values, name; audience stays "Everyone".
const WHAT = 'section[aria-label="What it says"]';
const WHO = 'section[aria-label="Who gets it"]';
const COST = 'section[aria-label="Cost and confirm"]';
const CAMPAIGN_ID = "location.pathname.match(/^\\/admin\\/campaigns\\/(\\d+)$/)?.[1]";

// Someone who agreed to offers, so a campaign has an audience in a fresh store.
async function optedInCustomer() {
  const c = await op("create_customer", { name: `Flow Offers ${stamp}`, phone: `96${String(Date.now()).slice(-8)}` });
  await op("update_notification_preferences", { customer_id: c.customer?.id ?? c.id, marketing: true, evidence: "Automated UI test on a dev store" });
}

async function fillCampaign(name) {
  await page.open("/admin/campaigns");
  await page.click("New campaign");
  await page.waitFor(`location.pathname === "/admin/campaigns/new"`, "the new-campaign page");
  const tpl = await page.waitFor(`[...document.querySelectorAll(${JSON.stringify(WHAT + " select option")})].find((o) => o.textContent.startsWith("weekend offer"))?.value`, "weekend_offer in the template list");
  await page.fill("Approved template", tpl);
  await sleep(300);
  // Template values: every input in "What it says" except the campaign name and the product search.
  const vars = await page.evaluate(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(WHAT + " label")})].filter((l) => l.querySelector("input")).map((l) => [l.innerText.trim(), l.querySelector("input").type]).filter(([t]) => !/^(Campaign name|Featured products)/.test(t)))`);
  for (const [label, type] of JSON.parse(vars)) await page.fill(label, type === "date" ? "2027-01-05" : "FLOW10");
  await page.fill("Campaign name", name);
  await page.waitFor(`document.querySelector(${JSON.stringify(WHO)})?.innerText.includes("will get this message")`, "audience count");
}

await flow("New WhatsApp campaign page: check, confirm and send", async () => {
  await optedInCustomer();
  await fillCampaign(`Flow campaign ${stamp}`);
  // Tick the check box and press "Send to N people". If the final server count differs, the page shows it and asks again.
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.evaluate(`(() => { const c = document.querySelector(${JSON.stringify(COST + " input[type=checkbox]")}); if (!c.checked) c.click(); })()`);
    await sleep(200);
    await page.click("Send to", { sel: COST + " button", exact: false });
    const where = await page.waitFor(`${CAMPAIGN_ID} || (document.querySelector(${JSON.stringify(COST)})?.innerText.includes("final check counts") && "recount")`, "redirect to the campaign", 15000);
    if (where === "recount") continue;
    const c = await op("get_campaign", { campaign_id: Number(where) });
    expect(["sending", "scheduled", "completed"].includes(c.status), `campaign status ${c.status}`);
    return;
  }
  throw new Error("The send was not confirmed after a recount");
});

await flow("Save a campaign draft, then preview and approve it on its page", async () => {
  await fillCampaign(`Flow draft ${stamp}`);
  await page.click("Save draft");
  const id = await page.waitFor(CAMPAIGN_ID, "redirect to the campaign");
  await page.click("Run preview");
  await page.click("Approve & start sending", { timeout: 10000 });
  await page.fill("Type", "SEND");
  await page.click("Approve & send", { sel: "dialog[open] button" });
  await page.waitFor(`!document.querySelector("dialog[open]")`, "confirm dialog closed");
  const c = await op("get_campaign", { campaign_id: Number(id) });
  expect(["sending", "scheduled", "completed"].includes(c.status), `campaign status ${c.status}`);
});

await flow("Tag a customer", async () => {
  const c = (await op("list_customers", { limit: 1 })).items[0];
  await page.open(`/admin/customers/${c.id}`);
  const tag = `flow${stamp.toLowerCase()}`;
  await page.fill(`[placeholder="Add a tag"]`, tag);
  await page.press(`[placeholder="Add a tag"]`, "Enter");
  await sleep(800);
  const after = await op("get_customer", { id: c.id });
  expect(after.tags.includes(tag), `tags on server: ${after.tags.join(", ")}`);
  await op("manage_tags", { customer_ids: [c.id], remove: [tag] }).catch(() => {});
});

await flow("Switch through every Settings tab", async () => {
  await page.open("/admin/settings");
  const tabs = await page.evaluate(`[...document.querySelectorAll('[role="tab"]')].map((t) => t.innerText.trim())`);
  expect(tabs.length >= 5, `only ${tabs.length} tabs`);
  for (const t of tabs) {
    await page.click(t, { sel: '[role="tab"]' });
    await page.waitFor(`document.querySelector('[role="tab"][aria-selected="true"]')?.innerText.trim() === ${JSON.stringify("__T__")}`.replace("__T__", t), `tab ${t}`, 4000);
    await sleep(300);
  }
});

const failed = results.filter(([, ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} flows passed.${failed ? ` Failure screenshots: ${OUT}` : ""}`);
if (ctx.orderNumber) console.log(`Test data: product #${ctx.productId}, order ${ctx.orderNumber}, discount #${ctx.discountId ?? "-"}`);
page.close();
process.exit(failed ? 1 : 0);
