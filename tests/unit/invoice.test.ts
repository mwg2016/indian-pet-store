import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { describe, expect, it } from "vitest";
import { invoiceCsp, invoiceHtml } from "../../src/worker/services/invoice";
import { gstinStateCode, gstSplit, stateCode } from "../../src/worker/lib/gst";
import { INDIAN_STATES } from "../../src/web/store/checkout-utils";
import { D1_FREE_LIMIT_MB, storageLimitBytes } from "../../src/worker/services/housekeeping";

const order = {
  order_number: "PS2612-4Z9S6", payment_status: "unpaid", payment_method: "cod", placed_at: "2026-12-28T10:55:36.000Z",
  customer_name: "Asha <b>Rao</b>", customer_phone: "+919876543210",
  shipping_address: { line1: "12 Hill Road", line2: "Flat 3", city: "Zirakpur", state: "Punjab", pincode: "140603" },
  items: [{ product_name: "Drools Adult Veg Dry Food for Dogs", variant_title: "20 kg", sku: "12359", hsn_code: null, quantity: 1,
    unit_price_paise: 364900, line_discount_paise: 0, tax_rate_bp: 1800, line_tax_paise: 55663, line_total_paise: 364900 }],
  subtotal_paise: 364900, discount_paise: 0, delivery_fee_paise: 0, total_paise: 364900, tax_paise: 55663, amount_paid_paise: 0, amount_refunded_paise: 0,
};
const store = { name: "Pawsome Pet Store", address: "Shop 1, Main Market", phone: "+919800000000", gstin: "" };

describe("printable invoice", () => {
  it("works under its own nonce policy: no inline style attribute or event handler", () => {
    const html = invoiceHtml(order, store, "abc123");
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toMatch(/\son[a-z]+="/);
    expect(html.match(/<style nonce="abc123">/g)).toHaveLength(1);
    expect(html.match(/<script nonce="abc123">/g)).toHaveLength(1);
    expect(invoiceCsp("abc123")).toBe("default-src 'none'; style-src 'nonce-abc123'; script-src 'nonce-abc123'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  });

  it("shows the order, with Indian digit grouping, and escapes what customers typed", () => {
    const html = invoiceHtml(order, store, "n");
    expect(html).toContain("Order Receipt");
    expect(html).toContain("₹3,649.00");
    expect(html).toContain("₹556.63");
    expect(html).toContain("Asha &#60;b&#62;Rao&#60;/b&#62;");
    expect(html).toContain("12 Hill Road, Flat 3, Zirakpur, Punjab 140603");
    expect(invoiceHtml({ ...order, payment_status: "paid", shipping_address: null }, store, "n")).toMatch(/Tax Invoice[\s\S]*Store pickup/);
  });

  it("keeps the policy a route sets when /api/* adds its own (overwrite: false, as in src/worker/index.ts)", async () => {
    const app = new Hono();
    app.use("/api/*", secureHeaders({ contentSecurityPolicy: { defaultSrc: ["'none'"] }, overwrite: false }));
    app.get("/api/json", (c) => c.json({ ok: true }));
    app.get("/api/invoice", (c) => {
      c.header("Content-Security-Policy", invoiceCsp("n1"));
      return c.html("<p>x</p>");
    });
    expect((await app.request("/api/json")).headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    expect((await app.request("/api/invoice")).headers.get("Content-Security-Policy")).toBe(invoiceCsp("n1"));
  });
});

describe("GST split on the invoice", () => {
  const punjab = { ...store, state: "Punjab" };
  it("knows every state the checkout offers, and other spellings", () => {
    expect(INDIAN_STATES.filter((s) => !stateCode(s))).toEqual([]);
    expect([stateCode("Jammu & Kashmir"), stateCode(" NEW DELHI "), stateCode("Your State"), stateCode("constructor"), stateCode(null)]).toEqual(["01", "07", null, null, null]);
    expect([gstinStateCode("27AAPFU0939F1ZV"), gstinStateCode("99AAPFU0939F1ZV"), gstinStateCode("27")]).toEqual(["27", null, null]);
  });
  it("uses the GSTIN's state first, IGST across states, UTGST in a union territory", () => {
    expect(gstSplit({ gstin: "27AAPFU0939F1ZV", state: "Punjab" }, "Maharashtra", false)).toEqual({ kind: "intra", local: "SGST" });
    expect(gstSplit({ state: "Punjab" }, "Haryana", false)).toEqual({ kind: "inter" });
    expect(gstSplit({ state: "Chandigarh" }, "Chandigarh", false)).toEqual({ kind: "intra", local: "UTGST" });
    expect(gstSplit({ state: "Punjab" }, undefined, true)).toEqual({ kind: "intra", local: "SGST" });
    expect(gstSplit({ state: "Your State" }, "Punjab", false)).toBeNull();
  });
  it("prints two halves that add up to the GST charged, or one IGST amount", () => {
    const same = invoiceHtml(order, punjab, "n"); // 55,663 paise is odd: 278.31 + 278.32
    expect(same).toMatch(/CGST[\s\S]*SGST[\s\S]*₹3,092\.37[\s\S]*₹278\.31[\s\S]*@ 9%[\s\S]*₹278\.32/);
    expect(same).toContain("Place of supply: Punjab");
    const other = invoiceHtml({ ...order, shipping_address: { ...order.shipping_address, state: "Haryana" } }, punjab, "n");
    expect(other).toMatch(/IGST[\s\S]*₹556\.63<small> @ 18%/);
    expect(other).not.toContain("CGST");
  });
  it("groups lines by rate and does not guess when the store's state is not set", () => {
    const two = { ...order, items: [order.items[0], { ...order.items[0], tax_rate_bp: 500, line_tax_paise: 500, line_total_paise: 10500 }, order.items[0]] };
    const html = invoiceHtml(two, punjab, "n");
    expect(html).toMatch(/<td>5%<\/td><td class="num">₹100\.00<\/td>[\s\S]*@ 2\.5%[\s\S]*<td>18%<\/td><td class="num">₹6,184\.74/);
    expect(invoiceHtml(order, { ...store, state: "Your State" }, "n")).not.toMatch(/CGST|IGST/);
  });
});

describe("database storage limit", () => {
  it("uses DB_STORAGE_LIMIT_MB, else D1's Free-plan size on D1 and none on PostgreSQL", () => {
    expect(storageLimitBytes("250", "postgres")).toBe(250_000_000);
    expect(storageLimitBytes("250", "sqlite")).toBe(250_000_000);
    expect(storageLimitBytes(undefined, "sqlite")).toBe(D1_FREE_LIMIT_MB * 1_000_000);
    expect(storageLimitBytes("", "sqlite")).toBe(500_000_000);
    expect(storageLimitBytes(undefined, "postgres")).toBeNull();
    expect(storageLimitBytes("abc", "postgres")).toBeNull();
  });
});
