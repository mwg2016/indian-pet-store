import { z } from "zod";
import { all, assert, audit, auditStmt, batch, type Ctx, can, canSeePII, first, LIKE_ESC, likeText, paging, pageResult, parseJson, pick, requirePerm, run, stmt } from "../lib/context";
import { jf, jpath, jsonEach, jsonLength, jsonValues } from "../lib/variants";
import { conflict, invalid, notFound } from "../lib/errors";
import { maskPhone, normalizePhone } from "../lib/phone";
import { nowIso } from "../lib/time";
import { getSettings } from "./settings";
import type { Db, DbStatement } from "../lib/db";

export const CONSENT_CATEGORIES = ["order_updates", "reminders", "marketing"] as const;
export type ConsentCategory = (typeof CONSENT_CATEGORIES)[number];

const phoneField = z.string().min(8).max(20).describe("Indian mobile number; normalized to +91XXXXXXXXXX");

export const AddressInput = z.object({
  name: z.string().trim().min(2).max(100),
  line1: z.string().trim().min(3).max(200),
  line2: z.string().trim().max(200).optional().nullable(),
  landmark: z.string().trim().max(120).optional().nullable(),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  pincode: z.string().regex(/^[1-9]\d{5}$/, "6-digit PIN code"),
  label: z.string().max(30).optional().nullable(),
});

export const CustomerCreateInput = z.object({
  phone: phoneField,
  name: z.string().trim().min(1).max(100),
  email: z.string().email().max(200).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
  address: AddressInput.optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});

export const CustomerPatch = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  email: z.string().email().max(200).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
  phone: phoneField.optional().describe("Changing the number requires phone_change_verified=true (number confirmed with the customer)"),
  phone_change_verified: z.boolean().optional(),
});

export const CustomerListInput = z.object({
  q: z.string().max(100).optional().describe("Name, phone (any format) or email"),
  tag: z.string().max(40).optional(),
  group_id: z.number().int().optional(),
  segment: z.lazy(() => SegmentFilter).optional(),
  sort: z.enum(["recent", "name", "top_spend", "last_order"]).default("recent"),
  page: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

/** Saved-filter definition used for segments and campaign audiences. */
export const SegmentFilter = z.object({
  tags_any: z.array(z.string()).optional(),
  group_ids: z.array(z.number().int()).optional(),
  pet_species: z.array(z.string()).optional(),
  purchased_category_ids: z.array(z.number().int()).optional(),
  purchased_product_ids: z.array(z.number().int()).optional(),
  last_order_after: z.string().optional().describe("ISO date"),
  last_order_before: z.string().optional(),
  min_order_count: z.number().int().optional(),
  min_total_spent_paise: z.number().int().optional(),
  pincodes: z.array(z.string()).optional(),
  city: z.string().optional(),
  consent: z.enum(CONSENT_CATEGORIES).optional().describe("Only customers who currently consent to this category"),
});
export type Segment = z.infer<typeof SegmentFilter>;

// A customer's addresses, pets, consent state, tags and groups live in the customers row (JSON text):
// addresses / pets are arrays of {id, …} (ids unique per customer), consents is {category: {granted, event_id,
// updated_at}}, tags is an array of strings and group_ids an array of group ids.
// Every consent change is also appended to consent_events (the evidence log).

/** SQL: customer `c` consents to marketing right now. */
export const MARKETING_OK = (db: Db, c = "c") => `${jpath(db, `${c}.consents`, "marketing.granted", "int")} = 1`;

type ConsentState = Partial<Record<ConsentCategory, { granted: number; event_id: number; updated_at: string }>>;

/** customers.consents as the rows the API has always returned: [{category, granted, updated_at}]. */
function consentRows(raw: unknown) {
  const state = (typeof raw === "string" ? JSON.parse(raw) : raw ?? {}) as ConsentState;
  return CONSENT_CATEGORIES.filter((cat) => state[cat]).map((cat) => ({ category: cat, granted: Number(state[cat]!.granted), updated_at: state[cat]!.updated_at }));
}

const sortAddresses = (list: any[]) => [...list].sort((a, b) => b.is_default - a.is_default || b.id - a.id);

async function customerJson(db: Db, id: number) {
  const row = await first<{ addresses: string; pets: string; consents: string }>(db, "SELECT addresses, pets, consents FROM customers WHERE id = ?", id);
  return {
    addresses: sortAddresses(parseJson<any[]>(row?.addresses, [])).map((a) => ({ ...a, customer_id: id })),
    pets: parseJson<any[]>(row?.pets, []).map((p) => ({ ...p, customer_id: id })),
    consents: consentRows(row?.consents ?? "{}"),
  };
}

/** SQL: customers.<col> with `entry` (SQL giving a JSON object, e.g. ?) appended under the next id (ids are unique per customer). */
const APPEND_ENTRY = (db: Db, col: "addresses" | "pets", entry: string) =>
  pick(db,
    `json_insert(${col}, '$[#]', json_set(json(${entry}), '$.id', (SELECT COALESCE(MAX(json_extract(value, '$.id')), 0) + 1 FROM json_each(customers.${col}))))`,
    `${col} || jsonb_build_array(CAST(${entry} AS JSONB) || jsonb_build_object('id', jsonb_next_id(customers.${col}, 0)))`);
/** SQL: the JSON array `arr` with every entry's is_default set to 0. */
const CLEAR_DEFAULT = (db: Db, arr: string) =>
  pick(db,
    `(SELECT json_group_array(json_set(value, '$.is_default', 0)) FROM (SELECT value FROM json_each(${arr}) ORDER BY key))`,
    `(SELECT COALESCE(jsonb_agg(t.e || '{"is_default": 0}'::jsonb ORDER BY t.n), '[]') FROM jsonb_array_elements(${arr}) WITH ORDINALITY AS t(e, n))`);
/** SQL: the JSON array `arr` without the entry whose id is the next bound value. */
const WITHOUT_ID = (db: Db, arr: string) =>
  pick(db,
    `(SELECT json_group_array(json(value)) FROM (SELECT value FROM json_each(${arr}) WHERE json_extract(value, '$.id') != ? ORDER BY key))`,
    `jsonb_item_remove(${arr}, CAST(? AS BIGINT))`);
/**
 * SQL: customers.<col> followed by the entries of `other` (SQL giving a JSON array), renumbered after the
 * highest id already there so ids stay unique per customer; `clearDefault` sets their is_default to 0.
 */
const APPEND_RENUMBERED = (db: Db, col: "addresses" | "pets", other: string, clearDefault = false) =>
  pick(db,
    `(SELECT json_group_array(json(v)) FROM (
      SELECT value AS v, 0 AS src, key AS k FROM json_each(customers.${col})
      UNION ALL
      SELECT json_set(o.value, '$.id', (SELECT COALESCE(MAX(json_extract(value, '$.id')), 0) FROM json_each(customers.${col})) + o.key + 1${clearDefault ? ", '$.is_default', 0" : ""}), 1, o.key
      FROM json_each(${other}) AS o
      ORDER BY src, k))`,
    `(customers.${col} || COALESCE((SELECT jsonb_agg(o.e || jsonb_build_object('id',
        (SELECT COALESCE(MAX((x.value->>'id')::bigint), 0) FROM jsonb_array_elements(customers.${col}) AS x(value)) + o.n)${clearDefault ? ` || '{"is_default": 0}'::jsonb` : ""} ORDER BY o.n)
      FROM jsonb_array_elements(${other}) WITH ORDINALITY AS o(e, n)), '[]'::jsonb))`);

/** Build a WHERE clause over customers c from a segment. Every value is bound. */
export function segmentWhere(db: Db, seg: Segment | undefined): { sql: string; params: unknown[] } {
  const w: string[] = ["c.status = 'active'"];
  const p: unknown[] = [];
  if (!seg) return { sql: w.join(" AND "), params: p };
  const inList = (n: number) => Array(n).fill("?").join(",");
  if (seg.tags_any?.length) {
    w.push(`EXISTS (SELECT 1 FROM ${jsonValues(db, "c.tags", "t")} WHERE lower(t.value) IN (SELECT lower(x.value) FROM ${jsonValues(db, pick(db, "?", "CAST(? AS JSONB)"), "x")}))`);
    p.push(JSON.stringify(seg.tags_any));
  }
  if (seg.group_ids?.length) { w.push(`EXISTS (SELECT 1 FROM ${jsonValues(db, "c.group_ids", "g")} WHERE CAST(g.value AS BIGINT) IN (${inList(seg.group_ids.length)}))`); p.push(...seg.group_ids); }
  if (seg.pet_species?.length) { w.push(`EXISTS (SELECT 1 FROM ${jsonEach(db, "c.pets", "pet")} WHERE ${jf(db, "species", "pet")} IN (${inList(seg.pet_species.length)}))`); p.push(...seg.pet_species); }
  if (seg.purchased_category_ids?.length) {
    w.push(`c.id IN (SELECT o.customer_id FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.status IN ('delivered','completed') AND oi.is_gift = 0 AND oi.category_id IN (${inList(seg.purchased_category_ids.length)}))`);
    p.push(...seg.purchased_category_ids);
  }
  if (seg.purchased_product_ids?.length) {
    w.push(`c.id IN (SELECT o.customer_id FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.status IN ('delivered','completed') AND oi.is_gift = 0 AND oi.product_id IN (${inList(seg.purchased_product_ids.length)}))`);
    p.push(...seg.purchased_product_ids);
  }
  if (seg.last_order_after) { w.push("c.last_order_at >= ?"); p.push(seg.last_order_after); }
  if (seg.last_order_before) { w.push("c.last_order_at < ?"); p.push(seg.last_order_before); }
  if (seg.min_order_count) { w.push("c.order_count >= ?"); p.push(seg.min_order_count); }
  if (seg.min_total_spent_paise) { w.push("c.total_spent_paise >= ?"); p.push(seg.min_total_spent_paise); }
  if (seg.pincodes?.length) { w.push(`c.pincode IN (${inList(seg.pincodes.length)})`); p.push(...seg.pincodes); }
  if (seg.city) { w.push("lower(c.city) = lower(?)"); p.push(seg.city); }
  if (seg.consent) { w.push(`${jpath(db, "c.consents", `${seg.consent}.granted`, "int")} = 1`); }
  return { sql: w.join(" AND "), params: p };
}

export function presentCustomer(ctx: Ctx, c: Record<string, any>) {
  const pii = canSeePII(ctx);
  return {
    ...c,
    phone_e164: pii ? c.phone_e164 : maskPhone(c.phone_e164),
    email: pii ? c.email : c.email ? c.email.replace(/^(.).*(@.*)$/, "$1•••$2") : null,
    pii_masked: !pii,
  };
}

function presentAddress(ctx: Ctx, a: Record<string, any>) {
  if (canSeePII(ctx)) return a;
  return { id: a.id, label: a.label, city: a.city, state: a.state, pincode: a.pincode, is_default: a.is_default, masked: true };
}

export async function listCustomers(ctx: Ctx, input: z.infer<typeof CustomerListInput>) {
  requirePerm(ctx, "customers:read");
  const p = paging(input);
  const seg = segmentWhere(ctx.db, input.segment);
  const where = [seg.sql];
  const params = [...seg.params];
  if (input.q) {
    const phone = normalizePhone(input.q);
    if (phone) { where.push("c.phone_e164 = ?"); params.push(phone); }
    else if (/^\d{3,}$/.test(input.q.replace(/\D/g, "")) && input.q.replace(/\D/g, "").length >= 4) { where.push("c.phone_e164 LIKE ?"); params.push(`%${input.q.replace(/\D/g, "")}%`); }
    else { where.push(`(c.name LIKE ? ${LIKE_ESC} OR c.email LIKE ? ${LIKE_ESC})`); params.push(`%${likeText(input.q)}%`, `%${likeText(input.q)}%`); }
  }
  if (input.tag) { where.push(`EXISTS (SELECT 1 FROM ${jsonValues(ctx.db, "c.tags", "t")} WHERE lower(t.value) = lower(?))`); params.push(input.tag); }
  if (input.group_id) { where.push(`EXISTS (SELECT 1 FROM ${jsonValues(ctx.db, "c.group_ids", "g")} WHERE CAST(g.value AS BIGINT) = ?)`); params.push(input.group_id); }
  const order = { recent: "c.id DESC", name: "c.name", top_spend: "c.total_spent_paise DESC", last_order: "c.last_order_at DESC" }[input.sort];
  const rows = await all<any>(
    ctx.db,
    `SELECT c.id, c.name, c.phone_e164, c.email, c.city, c.pincode, c.order_count, c.total_spent_paise, c.last_order_at, c.created_at, c.tags
     FROM customers c WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...params, p.limit + 1, p.offset,
  );
  const res = pageResult(rows, p);
  return { ...res, items: res.items.map((r) => presentCustomer(ctx, { ...r, tags: parseJson<string[]>(r.tags, []) })) };
}

export async function getCustomer(ctx: Ctx, ref: { id?: number; phone?: string }) {
  requirePerm(ctx, "customers:read");
  let c: Record<string, any> | null = null;
  if (ref.id) c = await first(ctx.db, "SELECT * FROM customers WHERE id = ?", ref.id);
  else if (ref.phone) {
    const phone = normalizePhone(ref.phone);
    if (!phone) throw invalid("Invalid Indian mobile number");
    c = await first(ctx.db, "SELECT * FROM customers WHERE phone_e164 = ?", phone);
  }
  assert(c, notFound("Customer"));
  const { addresses: rawAddresses, pets: rawPets, consents: rawConsents, group_ids: rawGroupIds, ...row } = c;
  const id = c.id as number;
  const addresses = sortAddresses(parseJson<any[]>(rawAddresses, [])).map((a) => ({ ...a, customer_id: id }));
  const pets = parseJson<any[]>(rawPets, []).map((p) => ({ ...p, customer_id: id }));
  const consents = consentRows(rawConsents ?? "{}");
  const [groups, orders, reminders, consentHistory] = await Promise.all([
    all(ctx.db, `SELECT g.id, g.name FROM customer_groups g WHERE g.id IN (SELECT CAST(x.value AS BIGINT) FROM ${jsonValues(ctx.db, pick(ctx.db, "?", "CAST(? AS JSONB)"), "x")}) ORDER BY g.name`, rawGroupIds ?? "[]"),
    all(ctx.db, "SELECT id, order_number, status, payment_status, payment_method, fulfillment_type, total_paise, placed_at FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 20", c.id),
    all(ctx.db, "SELECT id, product_name, status, due_at, sent_at FROM reminders WHERE customer_id = ? ORDER BY id DESC LIMIT 20", c.id),
    all(ctx.db, "SELECT category, granted, source, evidence, actor, policy_version, created_at FROM consent_events WHERE customer_id = ? ORDER BY id DESC LIMIT 30", c.id),
  ]);
  // Link to the WhatsApp thread (if any) so the admin page needs no extra lookup.
  const conversation = can(ctx, "messages:read")
    ? await first<{ id: number; unread_count: number }>(ctx.db, "SELECT id, unread_count FROM whatsapp_conversations WHERE customer_id = ? OR phone_e164 = ? ORDER BY customer_id IS NULL LIMIT 1", c.id, c.phone_e164)
    : undefined;
  return {
    ...presentCustomer(ctx, row),
    addresses: addresses.map((a) => presentAddress(ctx, a as any)),
    pets,
    tags: parseJson<string[]>(c.tags, []),
    groups,
    consents: Object.fromEntries(CONSENT_CATEGORIES.map((cat) => [cat, !!consents.find((x) => x.category === cat && x.granted)])),
    consent_detail: consents,
    consent_history: consentHistory,
    recent_orders: orders,
    reminders,
    ...(conversation !== undefined ? { conversation: conversation ?? null } : {}),
  };
}

/**
 * Find a customer by normalized phone or create one. Never creates duplicates: the UNIQUE
 * constraint on phone_e164 resolves races, and a concurrent insert falls back to the existing row.
 */
export async function findOrCreateCustomer(
  db: Db,
  data: { phone: string; name: string; email?: string | null; city?: string | null; pincode?: string | null; source: string },
): Promise<{ id: number; created: boolean }> {
  const phone = normalizePhone(data.phone);
  if (!phone) throw invalid("Enter a valid 10-digit Indian mobile number");
  const existing = await first<{ id: number; status: string; merged_into_id: number | null }>(db, "SELECT id, status, merged_into_id FROM customers WHERE phone_e164 = ?", phone);
  if (existing) {
    if (existing.status === "merged" && existing.merged_into_id) return { id: existing.merged_into_id, created: false };
    if (existing.status === "deleted") {
      // A previously erased customer ordering again: reactivate the (anonymized) record.
      await run(db, "UPDATE customers SET status = 'active', name = ?, email = ?, deleted_at = NULL, updated_at = ? WHERE id = ?", data.name, data.email ?? null, nowIso(), existing.id);
    } else if (data.email) {
      await run(db, "UPDATE customers SET email = COALESCE(email, ?), updated_at = ? WHERE id = ?", data.email, nowIso(), existing.id);
    }
    return { id: existing.id, created: false };
  }
  const now = nowIso();
  const r = await db
    .prepare("INSERT INTO customers (phone_e164, name, email, city, pincode, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(phone_e164) DO NOTHING")
    .bind(phone, data.name, data.email ?? null, data.city ?? null, data.pincode ?? null, data.source, now, now)
    .run();
  if (r.meta.changes) return { id: r.meta.last_row_id as number, created: true };
  const again = await first<{ id: number }>(db, "SELECT id FROM customers WHERE phone_e164 = ?", phone);
  return { id: again!.id, created: false };
}

export async function createCustomer(ctx: Ctx, input: z.infer<typeof CustomerCreateInput>) {
  requirePerm(ctx, "customers:write");
  const phone = normalizePhone(input.phone);
  if (!phone) throw invalid("Enter a valid 10-digit Indian mobile number");
  const existing = await first<{ id: number }>(ctx.db, "SELECT id FROM customers WHERE phone_e164 = ?", phone);
  if (existing) {
    // Search-first behaviour: return the existing record instead of creating a duplicate.
    return { existing: true, customer: await getCustomer(ctx, { id: existing.id }) };
  }
  const { id } = await findOrCreateCustomer(ctx.db, { phone, name: input.name, email: input.email, city: input.address?.city, pincode: input.address?.pincode, source: ctx.source === "mcp" ? "mcp" : "admin" });
  const stmts: DbStatement[] = [];
  if (input.notes) stmts.push(stmt(ctx.db, "UPDATE customers SET notes = ? WHERE id = ?", input.notes, id));
  if (input.address) stmts.push(addressInsertStmt(ctx.db, id, input.address, phone, true));
  if (input.tags?.length) stmts.push(addTagsStmt(ctx.db, [id], input.tags));
  stmts.push(auditStmt(ctx, { action: "customer.create", resourceType: "customer", resourceId: id, after: { name: input.name, tags: input.tags } }));
  await batch(ctx.db, stmts);
  return { existing: false, customer: await getCustomer(ctx, { id }) };
}

/** Append an address to customers.addresses (id = the customer's highest address id + 1). */
export function addressInsertStmt(db: Db, customerId: number, a: z.infer<typeof AddressInput>, phone: string | null, isDefault: boolean) {
  const entry = {
    label: a.label ?? null, name: a.name, phone_e164: phone, line1: a.line1, line2: a.line2 ?? null, landmark: a.landmark ?? null,
    city: a.city, state: a.state, pincode: a.pincode, is_default: isDefault ? 1 : 0, created_at: nowIso(),
  };
  return stmt(
    db,
    `UPDATE customers SET addresses = ${APPEND_ENTRY(db, "addresses", "?")} WHERE id = ?`,
    JSON.stringify(entry), customerId,
  );
}

export async function updateCustomer(ctx: Ctx, id: number, patch: z.infer<typeof CustomerPatch>) {
  requirePerm(ctx, "customers:write");
  const before = await first<Record<string, any>>(ctx.db, "SELECT * FROM customers WHERE id = ? AND status = 'active'", id);
  assert(before, notFound("Customer"));
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.name !== undefined) { sets.push("name = ?"); params.push(patch.name); }
  if (patch.email !== undefined) { sets.push("email = ?"); params.push(patch.email); }
  if (patch.notes !== undefined) { sets.push("notes = ?"); params.push(patch.notes); }
  if (patch.phone !== undefined) {
    const phone = normalizePhone(patch.phone);
    if (!phone) throw invalid("Invalid Indian mobile number");
    if (phone !== before.phone_e164) {
      if (!patch.phone_change_verified) throw invalid("Changing a customer's number requires confirming the new number with the customer (phone_change_verified: true)");
      const clash = await first<{ id: number }>(ctx.db, "SELECT id FROM customers WHERE phone_e164 = ?", phone);
      if (clash) throw conflict(`Another customer (#${clash.id}) already has this number. Use merge_customers instead.`, { customer_id: clash.id });
      sets.push("phone_e164 = ?", "phone_verified_at = NULL");
      params.push(phone);
    }
  }
  if (!sets.length) return getCustomer(ctx, { id });
  await batch(ctx.db, [
    stmt(ctx.db, `UPDATE customers SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...params, nowIso(), id),
    auditStmt(ctx, { action: "customer.update", resourceType: "customer", resourceId: id, before: { name: before.name, email: before.email, phone: maskPhone(before.phone_e164) }, after: { ...patch, phone: patch.phone ? maskPhone(normalizePhone(patch.phone)) : undefined } }),
  ]);
  return getCustomer(ctx, { id });
}

export async function addCustomerAddress(ctx: Ctx, customerId: number, a: z.infer<typeof AddressInput>, makeDefault = false) {
  requirePerm(ctx, "customers:write");
  const c = await first<{ phone_e164: string }>(ctx.db, "SELECT phone_e164 FROM customers WHERE id = ?", customerId);
  assert(c, notFound("Customer"));
  const stmts = [];
  if (makeDefault) {
    stmts.push(stmt(ctx.db, `UPDATE customers SET addresses = ${CLEAR_DEFAULT(ctx.db, "customers.addresses")} WHERE id = ?`, customerId));
  }
  stmts.push(addressInsertStmt(ctx.db, customerId, a, c.phone_e164, makeDefault));
  stmts.push(stmt(ctx.db, "UPDATE customers SET city = ?, pincode = ?, updated_at = ? WHERE id = ?", a.city, a.pincode, nowIso(), customerId));
  stmts.push(auditStmt(ctx, { action: "customer.address_add", resourceType: "customer", resourceId: customerId }));
  await batch(ctx.db, stmts);
  return (await customerJson(ctx.db, customerId)).addresses;
}

export const PetInput = z.object({
  customer_id: z.number().int(),
  action: z.enum(["add", "update", "remove"]),
  pet_id: z.number().int().optional().describe("Required for update/remove"),
  name: z.string().trim().min(1).max(60).optional(),
  species: z.enum(["dog", "cat", "bird", "fish", "small_animal", "other"]).optional(),
  age_range: z.enum(["young", "adult", "senior"]).optional().nullable(),
  breed: z.string().trim().max(60).optional().nullable(),
  birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").optional().nullable(),
  weight_kg: z.number().positive().max(150).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable().describe("Diet, allergies, vet — no medical records"),
});

export async function managePet(ctx: Ctx, input: z.infer<typeof PetInput>) {
  requirePerm(ctx, "customers:write");
  const grams = input.weight_kg == null ? null : Math.round(input.weight_kg * 1000);
  const now = nowIso();
  const fields = { age_range: input.age_range ?? null, breed: input.breed ?? null, birth_date: input.birth_date ?? null, weight_grams: grams, notes: input.notes ?? null, updated_at: now };
  if (input.action === "add") {
    if (!input.name || !input.species) throw invalid("name and species are required");
    const r = await run(
      ctx.db,
      `UPDATE customers SET pets = ${APPEND_ENTRY(ctx.db, "pets", "?")} WHERE id = ?`,
      JSON.stringify({ name: input.name, species: input.species, ...fields, created_at: now }), input.customer_id,
    );
    if (!r.meta.changes) throw notFound("Customer");
  } else if (input.action === "update") {
    // name and species stay as they are when not given; the other fields take the value sent (or null).
    const r = await run(
      ctx.db,
      pick(ctx.db,
        `UPDATE customers SET pets = (SELECT json_set(customers.pets, '$[' || e.key || ']',
          json_set(e.value, ${Object.keys(fields).map((k) => `'$.${k}', json_extract(?2, '$.${k}')`).join(", ")},
            '$.name', COALESCE(?3, json_extract(e.value, '$.name')), '$.species', COALESCE(?4, json_extract(e.value, '$.species'))))
          FROM json_each(customers.pets) AS e WHERE json_extract(e.value, '$.id') = ?1)
       WHERE id = ?5 AND EXISTS (SELECT 1 FROM json_each(customers.pets) WHERE json_extract(value, '$.id') = ?1)`,
        // The fields sent replace (nulls included); name and species only when given.
        `UPDATE customers SET pets = jsonb_item_patch(pets, CAST(?1 AS BIGINT),
          CAST(?2 AS JSONB) || jsonb_strip_nulls(jsonb_build_object('name', CAST(?3 AS TEXT), 'species', CAST(?4 AS TEXT))))
       WHERE id = ?5 AND EXISTS (SELECT 1 FROM jsonb_array_elements(customers.pets) AS x(value) WHERE (x.value->>'id')::bigint = CAST(?1 AS BIGINT))`),
      input.pet_id ?? 0, JSON.stringify(fields), input.name ?? null, input.species ?? null, input.customer_id,
    );
    if (!r.meta.changes) throw notFound("Pet");
  } else {
    await run(ctx.db, `UPDATE customers SET pets = ${WITHOUT_ID(ctx.db, "customers.pets")} WHERE id = ?`, input.pet_id ?? 0, input.customer_id);
  }
  await audit(ctx, { action: `pet.${input.action}`, resourceType: "customer", resourceId: input.customer_id, after: input });
  return (await customerJson(ctx.db, input.customer_id)).pets;
}

// ── Tags & groups ──
export const TagsInput = z.object({
  customer_ids: z.array(z.number().int()).min(1).max(500),
  add: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  remove: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});

// Tags are a JSON array of strings on customers. They keep the case they were first typed in but compare
// case-insensitively; the list stays sorted and holds each tag once. `extra` is SQL giving a JSON array.
// (SQLite: with MIN() the bare column t comes from the row holding the minimum, i.e. the first spelling;
// PostgreSQL: DISTINCT ON keeps the first row of each lower(t) in the order given.)
const tagUnion = (db: Db, extra: string) =>
  pick(db,
    `(SELECT json_group_array(t) FROM (SELECT t, MIN(o) FROM (SELECT value AS t, key AS o FROM json_each(customers.tags)
     UNION ALL SELECT value, 1000000 + key FROM json_each(${extra})) GROUP BY lower(t) ORDER BY lower(t)))`,
    `(SELECT COALESCE(jsonb_agg(d.t ORDER BY lower(d.t)), '[]') FROM (
       SELECT DISTINCT ON (lower(s.t)) s.t FROM (
         SELECT x.value AS t, x.n AS o FROM jsonb_array_elements_text(customers.tags) WITH ORDINALITY AS x(value, n)
         UNION ALL SELECT y.value, 1000000 + y.n FROM jsonb_array_elements_text(CAST(${extra} AS JSONB)) WITH ORDINALITY AS y(value, n)) AS s
       ORDER BY lower(s.t), s.o) AS d)`);
const qs = (n: number) => Array(n).fill("?").join(",");

export function addTagsStmt(db: Db, customerIds: number[], tags: string[]) {
  return stmt(db, `UPDATE customers SET tags = ${tagUnion(db, "?")} WHERE id IN (${qs(customerIds.length)})`, JSON.stringify(tags), ...customerIds);
}

function removeTagsStmt(db: Db, customerIds: number[], tags: string[]) {
  return stmt(
    db,
    pick(db,
      `UPDATE customers SET tags = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(customers.tags)
         WHERE lower(value) NOT IN (SELECT lower(value) FROM json_each(?1)) ORDER BY key))
     WHERE id IN (${qs(customerIds.length)}) AND EXISTS (SELECT 1 FROM json_each(customers.tags) WHERE lower(value) IN (SELECT lower(value) FROM json_each(?1)))`,
      `UPDATE customers SET tags = (SELECT COALESCE(jsonb_agg(x.value ORDER BY x.n), '[]') FROM jsonb_array_elements_text(customers.tags) WITH ORDINALITY AS x(value, n)
         WHERE lower(x.value) NOT IN (SELECT lower(r.value) FROM jsonb_array_elements_text(CAST(?1 AS JSONB)) AS r(value)))
     WHERE id IN (${qs(customerIds.length)}) AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(customers.tags) AS y(value)
         WHERE lower(y.value) IN (SELECT lower(r.value) FROM jsonb_array_elements_text(CAST(?1 AS JSONB)) AS r(value)))`),
    JSON.stringify(tags), ...customerIds,
  );
}

export async function manageTags(ctx: Ctx, input: z.infer<typeof TagsInput>) {
  requirePerm(ctx, "customers:write");
  const stmts: DbStatement[] = [];
  if (input.add?.length) stmts.push(addTagsStmt(ctx.db, input.customer_ids, input.add));
  if (input.remove?.length) stmts.push(removeTagsStmt(ctx.db, input.customer_ids, input.remove));
  stmts.push(auditStmt(ctx, { action: "customer.tags", resourceType: "customer", resourceId: input.customer_ids.slice(0, 20).join(","), after: { add: input.add, remove: input.remove, count: input.customer_ids.length } }));
  await batch(ctx.db, stmts);
  return { updated: input.customer_ids.length, tags: await all(ctx.db, `SELECT MIN(t.value) AS tag, COUNT(*) AS customers FROM customers c, ${jsonValues(ctx.db, "c.tags", "t")} GROUP BY lower(t.value) ORDER BY lower(t.value)`) };
}

export const GroupInput = z.object({
  action: z.enum(["list", "create", "rename", "delete", "add_members", "remove_members"]),
  group_id: z.number().int().optional(),
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().max(300).optional().nullable(),
  customer_ids: z.array(z.number().int()).max(1000).optional(),
});

/** Members of group g (customers.group_ids). Reads every customer row: admin screens only. */
const MEMBER_COUNT = (db: Db) => `SELECT COUNT(*) FROM customers c, ${jsonValues(db, "c.group_ids", "gi")} WHERE CAST(gi.value AS BIGINT) = g.id`;
/** SQL: customers.group_ids holds group ?1. */
const IN_GROUP = (db: Db) => `EXISTS (SELECT 1 FROM ${jsonValues(db, "customers.group_ids", "gx")} WHERE CAST(gx.value AS BIGINT) = CAST(?1 AS BIGINT))`;
const WITHOUT_GROUP = (db: Db) =>
  pick(db,
    "(SELECT json_group_array(value) FROM json_each(customers.group_ids) WHERE value != ?1)",
    "(SELECT COALESCE(jsonb_agg(x.e ORDER BY x.n), '[]') FROM jsonb_array_elements(customers.group_ids) WITH ORDINALITY AS x(e, n) WHERE (x.e #>> '{}')::bigint <> CAST(?1 AS BIGINT))");

export async function manageGroups(ctx: Ctx, input: z.infer<typeof GroupInput>) {
  if (input.action === "list") {
    requirePerm(ctx, "customers:read");
    return all(ctx.db, `SELECT g.*, (${MEMBER_COUNT(ctx.db)}) AS member_count FROM customer_groups g ORDER BY g.name`);
  }
  requirePerm(ctx, "segments:write");
  const now = nowIso();
  if (input.action === "create") {
    if (!input.name) throw invalid("name is required");
    const r = await run(ctx.db, "INSERT INTO customer_groups (name, description, created_at) VALUES (?,?,?)", input.name, input.description ?? null, now);
    await audit(ctx, { action: "group.create", resourceType: "group", resourceId: r.meta.last_row_id, after: input });
    return first(ctx.db, "SELECT * FROM customer_groups WHERE id = ?", r.meta.last_row_id);
  }
  if (!input.group_id) throw invalid("group_id is required");
  assert(await first(ctx.db, "SELECT 1 FROM customer_groups WHERE id = ?", input.group_id), notFound("Group"));
  const stmts: DbStatement[] = [];
  if (input.action === "rename") stmts.push(stmt(ctx.db, "UPDATE customer_groups SET name = COALESCE(?, name), description = COALESCE(?, description) WHERE id = ?", input.name ?? null, input.description ?? null, input.group_id));
  if (input.action === "delete") {
    stmts.push(
      stmt(ctx.db, `UPDATE customers SET group_ids = ${WITHOUT_GROUP(ctx.db)} WHERE ${IN_GROUP(ctx.db)}`, input.group_id),
      stmt(ctx.db, "DELETE FROM customer_groups WHERE id = ?", input.group_id),
    );
  }
  const ids = input.customer_ids ?? [];
  if (ids.length && input.action === "add_members") {
    const joined = pick(ctx.db,
      "(SELECT json_group_array(x) FROM (SELECT value AS x FROM json_each(customers.group_ids) UNION SELECT ?1 ORDER BY 1))",
      "(SELECT jsonb_agg(u.x ORDER BY u.x) FROM (SELECT CAST(g.value AS BIGINT) AS x FROM jsonb_array_elements_text(customers.group_ids) AS g(value) UNION SELECT CAST(?1 AS BIGINT)) AS u)");
    stmts.push(stmt(ctx.db, `UPDATE customers SET group_ids = ${joined}, updated_at = ? WHERE id IN (${qs(ids.length)}) AND NOT ${IN_GROUP(ctx.db)}`, input.group_id, now, ...ids));
  }
  if (ids.length && input.action === "remove_members") {
    stmts.push(stmt(ctx.db, `UPDATE customers SET group_ids = ${WITHOUT_GROUP(ctx.db)}, updated_at = ? WHERE id IN (${qs(ids.length)}) AND ${IN_GROUP(ctx.db)}`, input.group_id, now, ...ids));
  }
  stmts.push(auditStmt(ctx, { action: `group.${input.action}`, resourceType: "group", resourceId: input.group_id, after: { name: input.name, members: input.customer_ids?.length } }));
  await batch(ctx.db, stmts);
  return first(ctx.db, `SELECT g.*, (${MEMBER_COUNT(ctx.db)}) AS member_count FROM customer_groups g WHERE id = ?`, input.group_id);
}

// ── Segments (saved filters) ──
export async function previewSegment(ctx: Ctx, seg: Segment) {
  requirePerm(ctx, "customers:read");
  const w = segmentWhere(ctx.db, seg);
  const total = await first<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM customers c WHERE ${w.sql}`, ...w.params);
  const withMarketing = await first<{ n: number }>(
    ctx.db,
    `SELECT COUNT(*) AS n FROM customers c WHERE ${w.sql} AND ${MARKETING_OK(ctx.db)}`,
    ...w.params,
  );
  return { matching: total?.n ?? 0, marketing_opted_in: withMarketing?.n ?? 0, suppressed: (total?.n ?? 0) - (withMarketing?.n ?? 0) };
}

export const SegmentSaveInput = z.object({ id: z.number().int().optional(), name: z.string().trim().min(2).max(60), filter: SegmentFilter, delete: z.boolean().optional() });
export async function saveSegment(ctx: Ctx, input: z.infer<typeof SegmentSaveInput>) {
  requirePerm(ctx, "segments:write");
  const now = nowIso();
  if (input.delete && input.id) {
    await run(ctx.db, "DELETE FROM saved_segments WHERE id = ?", input.id);
  } else if (input.id) {
    await run(ctx.db, "UPDATE saved_segments SET name = ?, filter_json = ?, updated_at = ? WHERE id = ?", input.name, JSON.stringify(input.filter), now, input.id);
  } else {
    await run(ctx.db, "INSERT INTO saved_segments (name, filter_json, created_at, updated_at) VALUES (?,?,?,?)", input.name, JSON.stringify(input.filter), now, now);
  }
  await audit(ctx, { action: "segment.save", resourceType: "segment", resourceId: input.id ?? input.name, after: input });
  return listSegments(ctx);
}
export async function listSegments(ctx: Ctx) {
  requirePerm(ctx, "customers:read");
  const rows = await all<any>(ctx.db, "SELECT * FROM saved_segments ORDER BY name");
  return rows.map((r) => ({ ...r, filter: parseJson(r.filter_json, {}) }));
}

// ── Consent ledger ──
/**
 * Record a consent decision. Consent is never fabricated: callers must pass the real source
 * and evidence (checkbox, preference page, inbound keyword, documented staff conversation).
 */
export async function recordConsent(
  ctx: Ctx,
  customerId: number,
  changes: Partial<Record<ConsentCategory, boolean>>,
  source: string,
  evidence: string,
): Promise<DbStatement[]> {
  const settings = await getSettings(ctx.db);
  const now = nowIso();
  const stmts: DbStatement[] = [];
  for (const [cat, granted] of Object.entries(changes)) {
    if (granted === undefined) continue;
    stmts.push(
      stmt(ctx.db, "INSERT INTO consent_events (customer_id, category, granted, source, policy_version, evidence, actor, created_at) VALUES (?,?,?,?,?,?,?,?)", customerId, cat, granted ? 1 : 0, source, settings.compliance.policy_version, evidence, ctx.actor.label, now),
      // Latest state in customers.consents, pointing at the event just written (the newest one for this
      // customer and category: same batch, idx_consent_events_customer).
      stmt(
        ctx.db,
        pick(ctx.db,
          `UPDATE customers SET consents = json_set(consents, ?1, json_object('granted', ?2,
           'event_id', (SELECT MAX(id) FROM consent_events WHERE customer_id = ?4 AND category = ?5), 'updated_at', ?3))
         WHERE id = ?4`,
          `UPDATE customers SET consents = jsonb_set(consents, CAST(?1 AS TEXT[]), jsonb_build_object('granted', CAST(?2 AS BIGINT),
           'event_id', (SELECT MAX(id) FROM consent_events WHERE customer_id = ?4 AND category = ?5), 'updated_at', CAST(?3 AS TEXT)))
         WHERE id = ?4`),
        pick(ctx.db, `$.${cat}`, `{${cat}}`), granted ? 1 : 0, now, customerId, cat,
      ),
    );
    if (!granted) {
      // Suppress anything already queued for this category before it is delivered.
      if (cat === "reminders") stmts.push(stmt(ctx.db, "UPDATE reminders SET status = 'cancelled', status_reason = 'opted_out', updated_at = ? WHERE customer_id = ? AND status IN ('scheduled','queued','paused')", now, customerId));
      const kinds = cat === "reminders" ? ["reminder"] : cat === "marketing" ? ["campaign"] : ["order"];
      stmts.push(
        stmt(
          ctx.db,
          `UPDATE outbox_jobs SET status = 'cancelled', last_error = 'opted_out', updated_at = ?
           WHERE status = 'pending' AND related_type IN (${kinds.map(() => "?").join(",")}) AND ${pick(ctx.db, "CAST(json_extract(payload, '$.customer_id') AS INTEGER)", "CAST(payload::jsonb ->> 'customer_id' AS BIGINT)")} = ?`,
          now, ...kinds, customerId,
        ),
      );
      // Only campaigns still sending can have pending recipients; looking them up by campaign uses the
      // (campaign_id, customer_id) key instead of scanning every recipient of every past campaign.
      if (cat === "marketing") stmts.push(stmt(ctx.db, "UPDATE campaign_recipients SET status = 'skipped', skip_reason = 'opted_out', updated_at = ? WHERE campaign_id IN (SELECT id FROM campaigns WHERE status IN ('scheduled','sending','paused')) AND customer_id = ? AND status IN ('pending','queued')", now, customerId));
    }
  }
  return stmts;
}

export const PreferencesInput = z.object({
  customer_id: z.number().int(),
  order_updates: z.boolean().optional(),
  reminders: z.boolean().optional(),
  marketing: z.boolean().optional(),
  evidence: z.string().min(10).max(500).describe("How the customer expressed this choice, e.g. 'Customer asked on phone call 22 Dec to stop promotions'. Required: consent is never fabricated."),
});

export async function updateNotificationPreferences(ctx: Ctx, input: z.infer<typeof PreferencesInput>) {
  requirePerm(ctx, "customers:write");
  assert(await first(ctx.db, "SELECT 1 FROM customers WHERE id = ?", input.customer_id), notFound("Customer"));
  const grants = [input.order_updates, input.reminders, input.marketing].some((v) => v === true);
  if (grants && ctx.source === "mcp") {
    // An AI client cannot opt a customer IN; only revocations are accepted over MCP.
    throw invalid("Opt-ins can only come from the customer (checkout, preference link or WhatsApp START). Over MCP you may only record opt-outs.");
  }
  const stmts = await recordConsent(ctx, input.customer_id, { order_updates: input.order_updates, reminders: input.reminders, marketing: input.marketing }, ctx.source === "mcp" ? "mcp" : "admin", input.evidence);
  stmts.push(auditStmt(ctx, { action: "customer.preferences", resourceType: "customer", resourceId: input.customer_id, after: { order_updates: input.order_updates, reminders: input.reminders, marketing: input.marketing } }));
  await batch(ctx.db, stmts);
  return (await customerJson(ctx.db, input.customer_id)).consents;
}

export async function currentConsents(db: Db, customerId: number): Promise<Record<ConsentCategory, boolean>> {
  const row = await first<{ consents: string }>(db, "SELECT consents FROM customers WHERE id = ?", customerId);
  const out = { order_updates: false, reminders: false, marketing: false };
  for (const r of consentRows(row?.consents ?? "{}")) out[r.category] = !!r.granted;
  return out;
}

// ── Merge duplicates (preview → approval → confirm) ──
export async function previewMerge(ctx: Ctx, keepId: number, mergeId: number) {
  requirePerm(ctx, "customers:merge");
  if (keepId === mergeId) throw invalid("Choose two different customers");
  const [keep, merge] = await Promise.all([
    first<any>(ctx.db, "SELECT * FROM customers WHERE id = ? AND status = 'active'", keepId),
    first<any>(ctx.db, "SELECT * FROM customers WHERE id = ? AND status = 'active'", mergeId),
  ]);
  assert(keep && merge, notFound("Customer"));
  const counts = await first<any>(
    ctx.db,
    `SELECT (SELECT COUNT(*) FROM orders WHERE customer_id = ?) AS orders, (SELECT ${jsonLength(ctx.db, "addresses")} FROM customers WHERE id = ?) AS addresses,
            (SELECT COUNT(*) FROM reminders WHERE customer_id = ?) AS reminders, (SELECT ${jsonLength(ctx.db, "pets")} FROM customers WHERE id = ?) AS pets`,
    mergeId, mergeId, mergeId, mergeId,
  );
  const brief = ({ addresses: _a, pets: _p, consents: _c, group_ids: _g, ...rest }: Record<string, any>) => rest;
  return {
    keep: presentCustomer(ctx, brief(keep)),
    merge: presentCustomer(ctx, brief(merge)),
    will_move: counts,
    note: "Orders, addresses, pets, tags, groups, reminders and messages move to the kept customer. The merged record keeps its phone number as an alias (status=merged) so future orders from that number link to the kept customer. Consent is NOT copied; the kept customer's consent stays as recorded.",
  };
}

export async function executeMerge(ctx: Ctx, keepId: number, mergeId: number) {
  requirePerm(ctx, "customers:merge");
  const preview = await previewMerge(ctx, keepId, mergeId);
  const now = nowIso();
  await batch(ctx.db, [
    stmt(ctx.db, "UPDATE orders SET customer_id = ? WHERE customer_id = ?", keepId, mergeId),
    stmt(ctx.db, "UPDATE reminders SET customer_id = ? WHERE customer_id = ?", keepId, mergeId),
    stmt(ctx.db, "UPDATE messages SET customer_id = ? WHERE customer_id = ?", keepId, mergeId),
    stmt(ctx.db, "UPDATE whatsapp_conversations SET customer_id = ? WHERE customer_id = ?", keepId, mergeId),
    stmt(ctx.db, `UPDATE customers SET tags = ${tagUnion(ctx.db, "(SELECT m.tags FROM customers AS m WHERE m.id = ?)")} WHERE id = ?`, mergeId, keepId),
    // Addresses (no longer default) and pets move over; groups are joined.
    stmt(
      ctx.db,
      `UPDATE customers SET
         addresses = ${APPEND_RENUMBERED(ctx.db, "addresses", "(SELECT m.addresses FROM customers AS m WHERE m.id = ?1)", true)},
         pets = ${APPEND_RENUMBERED(ctx.db, "pets", "(SELECT m.pets FROM customers AS m WHERE m.id = ?1)")},
         group_ids = ${pick(ctx.db,
           `(SELECT json_group_array(x) FROM (SELECT value AS x FROM json_each(customers.group_ids)
                       UNION SELECT value FROM json_each((SELECT m.group_ids FROM customers AS m WHERE m.id = ?1)) ORDER BY 1))`,
           `(SELECT COALESCE(jsonb_agg(u.x ORDER BY u.x), '[]') FROM (SELECT CAST(a.value AS BIGINT) AS x FROM jsonb_array_elements_text(customers.group_ids) AS a(value)
                       UNION SELECT CAST(b.value AS BIGINT) FROM jsonb_array_elements_text((SELECT m.group_ids FROM customers AS m WHERE m.id = ?1)) AS b(value)) AS u)`)}
       WHERE id = ?2`,
      mergeId, keepId,
    ),
    stmt(ctx.db, "UPDATE customers SET tags = '[]', addresses = '[]', pets = '[]', group_ids = '[]' WHERE id = ?", mergeId),
    stmt(ctx.db, "UPDATE customers SET status = 'merged', merged_into_id = ?, updated_at = ? WHERE id = ?", keepId, now, mergeId),
    stmt(
      ctx.db,
      `UPDATE customers SET order_count = (SELECT COUNT(*) FROM orders WHERE customer_id = ? AND status NOT IN ('cancelled','pending_payment')),
         total_spent_paise = (SELECT COALESCE(SUM(total_paise - amount_refunded_paise),0) FROM orders WHERE customer_id = ? AND status IN ('delivered','completed')),
         last_order_at = (SELECT MAX(placed_at) FROM orders WHERE customer_id = ?), updated_at = ? WHERE id = ?`,
      keepId, keepId, keepId, now, keepId,
    ),
    auditStmt(ctx, { action: "customer.merge", resourceType: "customer", resourceId: keepId, before: preview, after: { kept: keepId, merged: mergeId } }),
  ]);
  return getCustomer(ctx, { id: keepId });
}

/** Erasure request: anonymize PII while keeping legally required order/tax records. */
export async function eraseCustomer(ctx: Ctx, id: number, reason: string) {
  requirePerm(ctx, "customers:delete");
  const c = await first<any>(ctx.db, "SELECT * FROM customers WHERE id = ?", id);
  assert(c, notFound("Customer"));
  const now = nowIso();
  const anonPhone = `+00${id.toString().padStart(10, "0")}`;
  const stmts = await recordConsent(ctx, id, { order_updates: false, reminders: false, marketing: false }, "admin", `Erasure request: ${reason}`);
  stmts.push(
    stmt(
      ctx.db,
      `UPDATE customers SET name = 'Deleted customer', email = NULL, notes = NULL, tags = '[]', addresses = '[]', pets = '[]', group_ids = '[]',
         phone_e164 = ?, status = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ?`,
      anonPhone, now, now, id,
    ),
    stmt(ctx.db, "UPDATE whatsapp_conversations SET customer_id = NULL WHERE customer_id = ?", id),
    stmt(ctx.db, "UPDATE customer_sessions SET revoked_at = ? WHERE customer_id = ?", now, id),
    auditStmt(ctx, { action: "customer.erase", resourceType: "customer", resourceId: id, detail: reason }),
  );
  await batch(ctx.db, stmts);
  return { erased: id, note: "PII removed; order and tax records retained as legally required (name/phone on past invoices are retained per retention policy)." };
}
