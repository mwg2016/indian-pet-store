import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS, MCP_SCOPES, permsForMcp, permsForRole } from "../../src/worker/lib/context";
import { signToken, verifyToken } from "../../src/worker/lib/crypto";
import { parseCsv, toCsv } from "../../src/worker/lib/csv";
import { mapDbError } from "../../src/worker/lib/errors";
import { maskPhone, normalizePhone } from "../../src/worker/lib/phone";
import { computeReminderDue, inSendWindow, istDate, nextSendWindow } from "../../src/worker/lib/time";
import { allocate, discountAmount } from "../../src/worker/services/discounts";
import { classifyKeyword } from "../../src/worker/services/messaging";
import { allowedTransitions, canTransition, TRANSITIONS } from "../../src/worker/services/orders";
import { inclusiveTax } from "../../src/worker/services/pricing";
import { isSensitivePatch, whatsappLive } from "../../src/worker/services/settings";
import { z } from "zod";

describe("phone normalization (SRS: E.164 dedupe)", () => {
  it.each([
    ["9876543210", "+919876543210"],
    ["98765 43210", "+919876543210"],
    ["098765-43210", "+919876543210"],
    ["+91 98765 43210", "+919876543210"],
    ["919876543210", "+919876543210"],
    ["(+91) 98765-43210", "+919876543210"],
  ])("%s → %s", (input, expected) => expect(normalizePhone(input)).toBe(expected));

  it.each(["12345", "5876543210", "+1 415 555 0100", "98765432101", "", null, "abcdefghij"])("rejects %s", (input) => {
    expect(normalizePhone(input as string | null)).toBeNull();
  });

  it("masks all but a few digits", () => {
    expect(maskPhone("+919876543210")).toBe("+91 98•••••210");
    expect(maskPhone(null)).toBeNull();
  });
});

describe("reminder schedule (SRS §5, Asia/Kolkata)", () => {
  it("delivered + duration − lead days, at send-window start IST", () => {
    // Delivered 1 Jan 2027 15:00 IST (09:30 UTC); 10 days, 2 lead → 9 Jan 10:00 IST = 04:30 UTC
    const r = computeReminderDue("2027-01-01T09:30:00.000Z", 10, 2, 10);
    expect(r.dueDate).toBe("2027-01-09");
    expect(r.dueAt).toBe("2027-01-09T04:30:00.000Z");
  });

  it("uses the IST calendar date, not the UTC date", () => {
    // 31 Dec 2026 20:00 UTC is already 1 Jan 2027 01:30 IST
    expect(istDate("2026-12-31T20:00:00.000Z")).toBe("2027-01-01");
    expect(computeReminderDue("2026-12-31T20:00:00.000Z", 30, 3).dueDate).toBe("2027-01-28");
  });

  it("never schedules before delivery when lead ≥ duration", () => {
    expect(computeReminderDue("2027-03-10T06:00:00.000Z", 2, 5).dueDate).toBe("2027-03-10");
  });

  it("crosses month and leap-year boundaries", () => {
    expect(computeReminderDue("2028-02-20T06:00:00.000Z", 10, 0).dueDate).toBe("2028-03-01");
  });

  it("send window is evaluated in IST", () => {
    expect(inSendWindow("2027-01-01T04:30:00.000Z", 10, 20)).toBe(true); // 10:00 IST
    expect(inSendWindow("2027-01-01T14:30:00.000Z", 10, 20)).toBe(false); // 20:00 IST
    expect(nextSendWindow("2027-01-01T16:00:00.000Z", 10, 20)).toBe("2027-01-02T04:30:00.000Z"); // 21:30 IST → next day 10:00
    expect(nextSendWindow("2027-01-01T00:00:00.000Z", 10, 20)).toBe("2027-01-01T04:30:00.000Z"); // 05:30 IST → same day 10:00
  });
});

describe("money math (integer paise)", () => {
  it("GST-inclusive tax extraction", () => {
    expect(inclusiveTax(11800, 1800)).toBe(1800); // ₹118 incl. 18% → ₹18 tax
    expect(inclusiveTax(10500, 500)).toBe(500);
    expect(inclusiveTax(10000, 0)).toBe(0);
  });

  it("percent discount with cap, never more than subtotal", () => {
    expect(discountAmount({ type: "percent", value: 1000, max_discount_paise: 15000 }, 90900)).toBe(9090);
    expect(discountAmount({ type: "percent", value: 1000, max_discount_paise: 15000 }, 500000)).toBe(15000);
    expect(discountAmount({ type: "fixed", value: 5000, max_discount_paise: null }, 3000)).toBe(3000);
    expect(discountAmount({ type: "fixed", value: 5000, max_discount_paise: null }, 0)).toBe(0);
  });

  it("allocates a discount across lines exactly (largest remainder)", () => {
    const m = allocate(1000, [{ key: 1, weight: 1 }, { key: 2, weight: 1 }, { key: 3, weight: 1 }]);
    expect([...m.values()].reduce((a, b) => a + b, 0)).toBe(1000);
    expect([...m.values()].sort()).toEqual([333, 333, 334]);
    const n = allocate(9090, [{ key: 1, weight: 59900 }, { key: 2, weight: 31000 }]);
    expect((n.get(1) ?? 0) + (n.get(2) ?? 0)).toBe(9090);
  });
});

describe("order lifecycle (SRS §4)", () => {
  it("allows the main path and blocks skipping/backwards moves", () => {
    for (const [a, b] of [["pending_payment", "confirmed"], ["placed", "confirmed"], ["confirmed", "processing"], ["processing", "out_for_delivery"], ["out_for_delivery", "delivered"], ["delivered", "completed"]]) {
      expect(canTransition(a, b)).toBe(true);
    }
    expect(canTransition("placed", "delivered")).toBe(false);
    expect(canTransition("delivered", "processing")).toBe(false);
    expect(canTransition("cancelled", "confirmed")).toBe(false);
    expect(canTransition("completed", "cancelled")).toBe(false);
  });

  it("lets store-pickup orders be collected any time after confirmation (ready-for-pickup step optional)", () => {
    expect(canTransition("confirmed", "delivered", "pickup")).toBe(true); // counter sale
    expect(canTransition("processing", "delivered", "pickup")).toBe(true);
    expect(canTransition("processing", "out_for_delivery", "pickup")).toBe(true); // = ready for pickup
    expect(canTransition("out_for_delivery", "delivered", "pickup")).toBe(true);
    expect(canTransition("placed", "delivered", "pickup")).toBe(false);
    expect(canTransition("processing", "delivered", "delivery")).toBe(false);
    expect(allowedTransitions("delivered", "pickup")).toEqual(TRANSITIONS.delivered);
  });

  it("terminal states have no exits", () => {
    expect(TRANSITIONS.cancelled).toEqual([]);
    expect(TRANSITIONS.returned ?? []).toEqual([]);
  });
});

describe("signed links", () => {
  const secret = "x".repeat(40);
  it("round-trips and binds purpose", async () => {
    const t = await signToken(secret, { p: "order", o: "PS2612-ABCDE" }, 60);
    expect(await verifyToken(secret, t, "order")).toMatchObject({ o: "PS2612-ABCDE" });
    expect(await verifyToken(secret, t, "prefs")).toBeNull();
  });
  it("rejects tampering, wrong secret and expiry", async () => {
    const t = await signToken(secret, { p: "order", o: "A" }, 60);
    const [body, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ p: "order", o: "B", exp: 9999999999 })).toString("base64url");
    expect(await verifyToken(secret, `${forged}.${sig}`, "order")).toBeNull();
    expect(await verifyToken("y".repeat(40), t, "order")).toBeNull();
    expect(await verifyToken(secret, `${body}.`, "order")).toBeNull();
    const expired = await signToken(secret, { p: "order", o: "A" }, -1);
    expect(await verifyToken(secret, expired, "order")).toBeNull();
  });
  it("refuses short secrets", async () => {
    await expect(signToken("short", { p: "x" }, 60)).rejects.toThrow();
  });
});

describe("WhatsApp consent keywords", () => {
  it.each([
    ["STOP", "stop_all"], [" stop ", "stop_all"], ["Unsubscribe", "stop_all"], ["band karo", "stop_all"],
    ["STOP PROMO", "stop_promo"], ["stop offers", "stop_promo"], ["STOP REMINDERS", "stop_reminders"], ["START", "start"],
  ])("%s → %s", (text, kw) => expect(classifyKeyword(text)).toBe(kw));
  it("does not treat ordinary sentences as opt-outs", () => {
    expect(classifyKeyword("please don't stop my order")).toBeNull();
    expect(classifyKeyword("start my order")).toBeNull();
  });
});

describe("roles and MCP scopes", () => {
  it("owner has every permission; marketing cannot touch orders or refunds", () => {
    expect(permsForRole("owner").size).toBe(ALL_PERMISSIONS.length);
    const m = permsForRole("marketing");
    expect(m.has("orders:write")).toBe(false);
    expect(m.has("refunds:approve")).toBe(false);
    expect(m.has("campaigns:write")).toBe(true);
    expect(m.has("customers:pii")).toBe(false);
  });
  it("operations can request but not approve refunds", () => {
    const o = permsForRole("operations");
    expect(o.has("refunds:request")).toBe(true);
    expect(o.has("refunds:approve")).toBe(false);
    expect(o.has("users:manage")).toBe(false);
  });
  it("MCP permissions are role ∩ scopes (no AI escalation)", () => {
    const p = permsForMcp("marketing", Object.keys(MCP_SCOPES));
    expect(p.has("orders:write")).toBe(false);
    expect(p.has("campaigns:write")).toBe(true);
    const q = permsForMcp("owner", ["catalog.read"]);
    expect([...q]).toEqual(["catalog:read"]);
    expect(permsForMcp("owner", []).size).toBe(0);
  });
  it("no scope grants user management", () => {
    expect(Object.values(MCP_SCOPES).some((s) => s.perms.includes("users:manage"))).toBe(false);
  });
});

describe("CSV", () => {
  it("escapes quotes/newlines and neutralises formulas", () => {
    const csv = toCsv([{ a: 'He said "hi"', b: "=HYPERLINK(\"x\")", c: "line1\nline2", d: "-5" }]);
    expect(csv).toContain('"He said ""hi"""');
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain("'-5");
    const back = parseCsv(csv);
    expect(back[0].a).toBe('He said "hi"');
    expect(back[0].c).toBe("line1\nline2");
  });
  it("parses BOM, CRLF and blank lines", () => {
    expect(parseCsv("\uFEFFname,phone\r\nA,1\r\n\r\nB,2\r\n")).toEqual([{ name: "A", phone: "1" }, { name: "B", phone: "2" }]);
  });
});

describe("errors", () => {
  it("maps D1 CHECK failures to OUT_OF_STOCK and zod errors to VALIDATION_ERROR", () => {
    const e = mapDbError(new Error("D1_ERROR: CHECK constraint failed: variants_reserved_le_on_hand: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)")) as any;
    expect(e.code).toBe("OUT_OF_STOCK");
    const z1 = z.object({ phone: z.string().min(8) }).safeParse({ phone: "1" });
    const v = mapDbError(z1.error) as any;
    expect(v.code).toBe("VALIDATION_ERROR");
    expect(v.status).toBe(400);
    expect(v.message).toMatch(/^phone:/);
  });
});

describe("sensitive settings", () => {
  it("flags compliance and MCP confirmation mode changes", () => {
    expect(isSensitivePatch({ compliance: { regulated_sales_approved: true } } as any)).toBe(true);
    expect(isSensitivePatch({ messaging: { mcp_confirm_mode: "client" } } as any)).toBe(true);
    expect(isSensitivePatch({ store: { name: "New name" } } as any)).toBe(false);
  });
});

describe("update patches never reset omitted fields", () => {
  it("product patch keeps medicine class / tax untouched when only the name changes", async () => {
    const { ProductPatch } = await import("../../src/worker/services/catalog");
    expect(ProductPatch.parse({ name: "New name" })).toEqual({ name: "New name" });
  });
  it("discount patch does not reset min order / eligibility", async () => {
    const { DiscountPatch } = await import("../../src/worker/services/discounts");
    expect(DiscountPatch.parse({ value: 500 })).toEqual({ value: 500 });
  });
});

describe("storefront promises WhatsApp only when messages really go out", () => {
  it("needs the Meta credentials, or the mock outside production", () => {
    expect(whatsappLive({ ENVIRONMENT: "production", WHATSAPP_PROVIDER: "meta" })).toBe(false);
    expect(whatsappLive({ ENVIRONMENT: "production", WHATSAPP_PROVIDER: "meta", WA_PHONE_NUMBER_ID: "1" })).toBe(false);
    expect(whatsappLive({ ENVIRONMENT: "production", WHATSAPP_PROVIDER: "meta", WA_PHONE_NUMBER_ID: "1", WA_ACCESS_TOKEN: "t" })).toBe(true);
    expect(whatsappLive({ ENVIRONMENT: "development", WHATSAPP_PROVIDER: "mock" })).toBe(true);
    expect(whatsappLive({ ENVIRONMENT: "production", WHATSAPP_PROVIDER: "mock" })).toBe(false);
  });
});
