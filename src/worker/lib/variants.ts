/**
 * Sizes/packs (variants) and photos live inside the product row, as the JSON arrays products.variants
 * and products.images (migrations/0001_init.sql). These helpers read them as rows and change one variant
 * in place.
 *
 * Ids carry the product: variant id = product_id * 1000 + n. So the product holding a variant is
 * `products.id = variant_id / 1000`, a primary-key lookup (D1 bills every row a query reads).
 *
 * The products triggers guard every write: stock can't go negative or be over-reserved (the error maps to
 * OUT_OF_STOCK), SKUs stay unique across the catalogue, and the listing columns (min_price_paise, in_stock,
 * primary_image_url, search_text) are recomputed. No code refreshes them.
 *
 * D1 and PostgreSQL hold the same JSON; the helpers that take `db` write the SQL for the one in use
 * (json_each/json_extract/json_set in SQLite, jsonb_array_elements/->>/the migrations-pg functions in PostgreSQL).
 */
import { first, pick, stmt } from "./context";
import type { Db, DbStatement } from "./db";

/** One variant as stored in products.variants. */
export interface VariantRow {
  id: number;
  sku: string;
  barcode: string | null;
  title: string;
  weight_grams: number | null;
  pack_size: number | null;
  mrp_paise: number;
  price_paise: number;
  stock_on_hand: number;
  stock_reserved: number;
  low_stock_threshold: number;
  is_active: number;
  sort_order: number;
  expiry_date: string | null;
  created_at: string;
  updated_at: string;
}

/** One photo as stored in products.images. */
export interface ImageRow {
  id: number;
  url: string;
  alt: string | null;
  label: string | null;
  /** Older uploads kept in the database (stored_files); new uploads use github_path. */
  file_key: string | null;
  /** Uploaded to the GitHub images repository (lib/github.ts): path and blob sha, for deleting it later. */
  github_path?: string | null;
  github_sha?: string | null;
  sort_order: number;
  created_at: string;
}

/** Ids per product: variant and photo ids are product_id * ID_SPAN + n. */
export const ID_SPAN = 1000;

/** The product a variant (or photo) id belongs to. */
export const productOf = (id: number) => Math.floor(Number(id) / ID_SPAN);

/** SQL (both databases): the product id of a variant id bound as ? (works for text input too). */
export const PRODUCT_OF = `(CAST(? AS BIGINT) / ${ID_SPAN})`;

/** A product's variants as rows: `FROM products p ${variantJoin()}` gives v.id, v.sku, … (view product_variants). */
export const variantJoin = (p = "p", as = "v", kind: "JOIN" | "LEFT JOIN" = "JOIN") => `${kind} product_variants ${as} ON ${as}.product_id = ${p}.id`;

/**
 * For a subquery on the product row already at hand (no extra row read): `(SELECT … FROM ${variantEach(db, "p")}
 * WHERE ${vf(db, "is_active")} = 1)`; fields are read with vf(), typed as in the product_variants view.
 */
export const variantEach = (db: Db, p = "p", as = "ve") => jsonEach(db, `${p}.variants`, as);

/** A JSON array as rows, each `as.value` (SQLite json_each, PostgreSQL jsonb_array_elements). */
export const jsonEach = (db: Db, expr: string, as: string) => pick(db, `json_each(${expr}) AS ${as}`, `jsonb_array_elements(${expr}) AS ${as}(value)`);
/** The scalars of a JSON array as rows, each `as.value` (text on PostgreSQL: CAST(… AS BIGINT) for numbers). */
export const jsonValues = (db: Db, expr: string, as: string) => pick(db, `json_each(${expr}) AS ${as}`, `jsonb_array_elements_text(${expr}) AS ${as}(value)`);
/** A value inside a JSON column by path, e.g. jpath(db, "consents", "reminders.granted", "int"). */
export const jpath = (db: Db, expr: string, path: string, type: "text" | "int" = "text") =>
  pick(db, `json_extract(${expr}, '$.${path}')`, type === "int" ? `(${expr} #>> '{${path.split(".").join(",")}}')::bigint` : `(${expr} #>> '{${path.split(".").join(",")}}')`);
/** Number of entries of a JSON array. */
export const jsonLength = (db: Db, expr: string) => pick(db, `json_array_length(${expr})`, `jsonb_array_length(${expr})`);

const INT_FIELDS = new Set<string>(["id", "mrp_paise", "price_paise", "stock_on_hand", "stock_reserved", "low_stock_threshold", "is_active", "sort_order"]);
const NUM_FIELDS = new Set<string>(["weight_grams", "pack_size"]);
/** One field of a JSON object `as.value` (a variant, photo, address, pet …): integers and numbers typed on PostgreSQL. */
export const jf = (db: Db, field: string, as = "ve", type: "text" | "int" | "num" = INT_FIELDS.has(field) ? "int" : NUM_FIELDS.has(field) ? "num" : "text") =>
  pick(db, `json_extract(${as}.value, '$.${field}')`, type === "text" ? `(${as}.value->>'${field}')` : `(${as}.value->>'${field}')::${type === "int" ? "bigint" : "numeric"}`);
export const vf = (db: Db, field: keyof VariantRow, as = "ve") => jf(db, field, as);

/** SQL condition: product `p` holds one of `n` variant ids, bound as ? (a primary-key lookup). */
export const holdsVariant = (p: string, n = 1) => `${p}.id IN (${Array(n).fill(PRODUCT_OF).join(",")})`;

/** SQL condition: product `p` has a variant with this SKU, bound as ? (case-insensitive; reads every product). */
export const holdsSku = (db: Db, p: string) => `EXISTS (SELECT 1 FROM ${variantEach(db, p, "s")} WHERE lower(${jf(db, "sku", "s")}) = lower(?))`;

/** Variants (with product_id) by id, in one query. Bind the ids twice: `...ids, ...ids`. */
export const VARIANTS_BY_ID = (n: number) =>
  `SELECT v.* FROM product_variants v WHERE v.product_id IN (${Array(n).fill(PRODUCT_OF).join(",")}) AND v.id IN (${Array(n).fill("?").join(",")})`;

/** One variant with its product_id, by id or SKU; null when there is none. */
export async function findVariant(db: Db, ref: { id?: number | null; sku?: string | null }): Promise<(VariantRow & { product_id: number }) | null> {
  if (ref.id) return first(db, VARIANTS_BY_ID(1), ref.id, ref.id);
  if (ref.sku) return first(db, "SELECT v.* FROM product_variants v WHERE lower(v.sku) = lower(?)", ref.sku);
  return null;
}

/** Variants and photos of a product row read with SELECT *: the columns arrive as JSON text. */
export function parseVariants(raw: unknown): VariantRow[] {
  const list = (typeof raw === "string" ? JSON.parse(raw) : raw ?? []) as VariantRow[];
  return [...list].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
}

export function parseImages(raw: unknown): ImageRow[] {
  const list = (typeof raw === "string" ? JSON.parse(raw) : raw ?? []) as ImageRow[];
  return [...list].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
}

/** SQL condition on the products row being updated: its `col` array has an item whose id is bound as ?1. */
export const HOLDS_ITEM = (db: Db, col: string) =>
  pick(db,
    `EXISTS (SELECT 1 FROM json_each(products.${col}) WHERE json_extract(value, '$.id') = CAST(?1 AS INTEGER))`,
    `EXISTS (SELECT 1 FROM jsonb_array_elements(products.${col}) AS hi(value) WHERE (hi.value->>'id')::bigint = CAST(?1 AS BIGINT))`);

/** Add to a variant's stock counters (negative takes away). The trigger refuses negative or over-reserved stock. */
export function variantStockStmt(db: Db, variantId: number, onHand: number, reserved: number, at: string): DbStatement {
  return stmt(
    db,
    pick(db,
      `UPDATE products SET variants = (SELECT json_set(products.variants,
         '$[' || e.key || '].stock_on_hand', json_extract(e.value, '$.stock_on_hand') + CAST(?2 AS INTEGER),
         '$[' || e.key || '].stock_reserved', json_extract(e.value, '$.stock_reserved') + CAST(?3 AS INTEGER),
         '$[' || e.key || '].updated_at', ?4)
       FROM json_each(products.variants) AS e WHERE json_extract(e.value, '$.id') = CAST(?1 AS INTEGER))
     WHERE id = CAST(?1 AS INTEGER) / ${ID_SPAN}
       AND ${HOLDS_ITEM(db, "variants")}`,
      `UPDATE products SET variants = variant_stock(variants, CAST(?1 AS BIGINT), CAST(?2 AS BIGINT), CAST(?3 AS BIGINT), CAST(?4 AS TEXT))
     WHERE id = CAST(?1 AS BIGINT) / ${ID_SPAN}
       AND ${HOLDS_ITEM(db, "variants")}`),
    variantId, onHand, reserved, at,
  );
}

/** Overwrite some fields of one variant (values as stored: flags 1/0). A null value removes the field (= null). */
export function variantPatchStmt(db: Db, variantId: number, patch: Record<string, unknown>): DbStatement {
  return itemPatchStmt(db, "variants", variantId, patch);
}

/** Merge `patch` into the variant or photo with this id; its product follows from the id (id / 1000). */
export function itemPatchStmt(db: Db, col: "variants" | "images", itemId: number, patch: Record<string, unknown>): DbStatement {
  return stmt(
    db,
    pick(db,
      `UPDATE products SET ${col} = (SELECT json_set(products.${col}, '$[' || e.key || ']', json_patch(e.value, ?2))
       FROM json_each(products.${col}) AS e WHERE json_extract(e.value, '$.id') = CAST(?1 AS INTEGER))
     WHERE id = CAST(?1 AS INTEGER) / ${ID_SPAN}
       AND ${HOLDS_ITEM(db, col)}`,
      `UPDATE products SET ${col} = jsonb_item_patch(${col}, CAST(?1 AS BIGINT), CAST(?2 AS JSONB))
     WHERE id = CAST(?1 AS BIGINT) / ${ID_SPAN}
       AND ${HOLDS_ITEM(db, col)}`),
    itemId, JSON.stringify(patch),
  );
}

/** SQL: the next free variant/photo id of the product row being updated (`col` = variants or images). */
export const NEXT_ID = (db: Db, col: "variants" | "images") =>
  pick(db,
    `(SELECT COALESCE(MAX(json_extract(value, '$.id')), products.id * ${ID_SPAN}) + 1 FROM json_each(products.${col}))`,
    `jsonb_next_id(products.${col}, products.id * ${ID_SPAN})`);

/**
 * Append a new variant to a product (product id bound as ?, or an SQL expression such as `(SELECT MAX(id) FROM
 * products)` for a product inserted earlier in the same batch). A later statement in the batch can name the new
 * variant's id as LAST_VARIANT_ID(sameProductSql).
 */
export function variantAppendStmt(db: Db, productId: number | { sql: string }, v: Omit<VariantRow, "id">): DbStatement {
  const target = typeof productId === "number" ? "?2" : productId.sql;
  const params = typeof productId === "number" ? [JSON.stringify(v), productId] : [JSON.stringify(v)];
  return stmt(
    db,
    pick(db,
      `UPDATE products SET variants = json_insert(variants, '$[#]', json_set(json(?1), '$.id', ${NEXT_ID(db, "variants")})) WHERE id = ${target}`,
      `UPDATE products SET variants = variants || jsonb_build_array(jsonb_set(CAST(?1 AS JSONB), '{id}', to_jsonb(${NEXT_ID(db, "variants")}))) WHERE id = ${target}`),
    ...params,
  );
}

/** SQL: the largest variant id of a product (the one just appended), product id given as SQL. */
export const LAST_VARIANT_ID = (db: Db, productSql: string) =>
  `(SELECT MAX(${jf(db, "id", "e")}) FROM products AS lp, ${variantEach(db, "lp", "e")} WHERE lp.id = ${productSql})`;
