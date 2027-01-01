// The services' SQL, run against a real database of each kind on a throwaway copy (d1.test.ts: local D1 in
// workerd; pg.test.ts: PostgreSQL in PGlite). Test data is created through the services. Nothing leaves the
// machine: WhatsApp is the mock provider and GitHub uploads hit a stubbed fetch.
import { dailyUsage, saveUsage } from "../../src/worker/services/usage";
import { describe, expect, it, vi } from "vitest";
import { type Ctx, permsForRole, pick } from "../../src/worker/lib/context";
import type { Db } from "../../src/worker/lib/db";
import { AppError } from "../../src/worker/lib/errors";
import { jpath } from "../../src/worker/lib/variants";
import { runOp } from "../../src/worker/ops/index";
import { executeMerge, eraseCustomer, getCustomer } from "../../src/worker/services/customers";
import { exportCsv, importProducts } from "../../src/worker/services/importexport";
import { housekeeping } from "../../src/worker/services/housekeeping";
import { queueDueReminders } from "../../src/worker/services/reminders";
import { publicFacets, publicGetProduct, publicListProducts } from "../../src/worker/services/catalog";
import { putGithubBlob } from "../../src/worker/lib/github";
import { checkout } from "../../src/worker/services/orders";
import { publicConfig } from "../../src/worker/services/settings";
import { readPrescription, storePrescription } from "../../src/worker/services/prescriptions";

/** Integration suites run with `npm run test:db` (both), `test:d1` or `test:pg`, or DB_INTEGRATION=1. */
export const integrationEnabled = ["test:db", "test:d1", "test:pg"].includes(process.env.npm_lifecycle_event ?? "") || !!process.env.DB_INTEGRATION || !!process.env.D1_INTEGRATION;

/** Base env for the services; `setup` adds the database. */
export const testEnv = (db: Db, extra: Record<string, unknown> = {}): any => ({
  DB: db, ENVIRONMENT: "development", PUBLIC_BASE_URL: "http://localhost:8787",
  APP_SECRET: "test-secret-test-secret-test-secret-0123", WHATSAPP_PROVIDER: "mock",
  GITHUB_TOKEN: "test-token", GITHUB_API_URL: "https://github.test",
  ...extra,
});

/** Seeds an owner and a delivery zone, then returns the staff context the tests act as. */
export async function ownerCtx(env: any): Promise<Ctx> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (id, email, name, role, status, created_at, updated_at) VALUES (1, 'owner@petstore.test', 'Test Owner', 'owner', 'active', ?, ?)").bind(now, now),
    env.DB.prepare("INSERT INTO delivery_zones (id, name, fee_paise, cod_available, estimated_window, created_at, updated_at) VALUES (1, 'Delhi', 4000, 1, 'Same day', ?, ?)").bind(now, now),
    env.DB.prepare("INSERT INTO delivery_zone_pincodes (pincode, zone_id) VALUES ('110001', 1)"),
  ]);
  if (env.DB.dialect === "postgres") {
    // Explicit ids leave the identity sequences behind: move them on, as the data copy does.
    await env.DB.exec("SELECT setval(pg_get_serial_sequence('users', 'id'), 1); SELECT setval(pg_get_serial_sequence('delivery_zones', 'id'), 1)");
  }
  return { env, db: env.DB, actor: { type: "staff", id: 1, label: "Test Owner" } as any, source: "admin", requestId: "test", perms: permsForRole("owner") } as Ctx;
}

const hex = (n: number, fill: string) => String(n).padStart(40, fill);

/**
 * A stand-in for GitHub's API at https://github.test (Contents API and Git Data API). Blob n gets sha
 * "bbb…n", commit n "ddd…n". With moveOnce, the first branch update is refused as if another upload had
 * committed meanwhile.
 */
function fakeGithub(opts: { moveOnce?: boolean } = {}) {
  const calls: { method: string; url: string; body: any }[] = [];
  const realFetch = globalThis.fetch;
  let blobs = 0;
  let commits = 0;
  let moved = !opts.moveOnce;
  vi.stubGlobal("fetch", async (input: any, init: any = {}) => {
    const url = String(input?.url ?? input);
    if (!url.startsWith("https://github.test/")) return realFetch(input, init);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
    const git = url.split("/git/")[1] ?? "";
    if (method === "POST" && git === "blobs") return json({ sha: hex(++blobs, "b") }, 201);
    if (method === "GET" && git.startsWith("ref/heads/")) return json({ object: { sha: "c".repeat(40) } });
    if (method === "GET" && git.startsWith("commits/")) return json({ sha: git.slice(8), tree: { sha: "e".repeat(40) } });
    if (method === "POST" && git === "trees") return json({ sha: "f".repeat(40) }, 201);
    if (method === "POST" && git === "commits") return json({ sha: hex(++commits, "d") }, 201);
    if (method === "PATCH" && git.startsWith("refs/heads/")) {
      if (!moved) {
        moved = true;
        return json({ message: "Update is not a fast forward" }, 422);
      }
      return json({ object: { sha: body.sha } });
    }
    if (method === "PUT") return json({ content: { sha: "a".repeat(40), path: url.split("/contents/")[1] } }, 201);
    return json({});
  });
  return calls;
}

export function serviceSuite(label: string, setup: () => Promise<{ ctx: Ctx; dispose: () => Promise<void> }>, hooks: { beforeAll: any; afterAll: any }) {
  describe(label, () => {
    let ctx: Ctx;
    let dispose: () => Promise<void> = async () => {};
    const op = (name: string, input: unknown = {}) => runOp(ctx, name, input) as Promise<any>;
    const q = <T = any>(sql: string, ...params: unknown[]) => ctx.db.prepare(sql).bind(...params).all<T>().then((r) => r.results);
    hooks.beforeAll(async () => {
      const r = await setup();
      ctx = r.ctx;
      dispose = r.dispose;
    }, 120_000);
    hooks.afterAll(async () => dispose());

    let productId = 0;
    let v1 = 0;
    let v2 = 0;

    it("creates a product with product-scoped variant ids and listing columns", async () => {
      const p = await op("create_product", {
        name: "Test Kibble Chicken", brand: "Testco", pet_type: "dog", tags: ["Dry Food", "chicken"], publish: true,
        variants: [
          { sku: "TK-1KG", title: "1 kg", mrp_paise: 50000, price_paise: 45000, stock_on_hand: 5 },
          { sku: "TK-3KG", title: "3 kg", mrp_paise: 120000, price_paise: 110000, stock_on_hand: 2, low_stock_threshold: 3 },
        ],
      });
      productId = p.id ?? p.product?.id;
      const got = await op("get_product", { id: productId });
      v1 = got.variants[0].id;
      v2 = got.variants[1].id;
      expect([v1, v2]).toEqual([productId * 1000 + 1, productId * 1000 + 2]);
      const [row] = await q(`SELECT min_price_paise, in_stock, status, ${pick(ctx.db, "typeof(min_price_paise)", "pg_typeof(min_price_paise)::text")} AS t FROM products WHERE id = ?`, productId);
      expect(row).toMatchObject({ min_price_paise: 45000, in_stock: 1, status: "published", t: pick(ctx.db, "integer", "bigint") });
      const moves = await q("SELECT variant_id, delta_on_hand FROM inventory_movements ORDER BY id");
      expect(moves).toEqual([{ variant_id: v1, delta_on_hand: 5 }, { variant_id: v2, delta_on_hand: 2 }]);
    });

    it("finds products by name, tag and SKU, in admin and on the storefront", async () => {
      expect((await op("list_products", { q: "kibble" })).items.map((x: any) => x.id)).toEqual([productId]);
      expect((await op("list_products", { q: "tk-3kg" })).items).toHaveLength(1);
      const pub = await publicListProducts(ctx.db, { q: "dry food", sort: "popular" } as any);
      expect(pub.items.map((x: any) => x.id)).toEqual([productId]);
      const detail = await publicGetProduct(ctx.db, (await op("get_product", { id: productId })).slug);
      expect(detail.variants.map((v: any) => v.id)).toEqual([v1, v2]);
      expect(await publicFacets(ctx.db)).toBeTruthy();
    });

    it("manages variants, duplicates, and reminder rules (upsert on an expression index)", async () => {
      const created = await op("manage_variants", { action: "create", product_id: productId, data: { sku: "TK-10KG", title: "10 kg", mrp_paise: 300000, price_paise: 280000, stock_on_hand: 1 } });
      expect(created).toBeTruthy();
      const ids = (await q("SELECT id FROM product_variants WHERE product_id = ? ORDER BY id", productId)).map((r) => r.id);
      expect(ids).toEqual([v1, v2, productId * 1000 + 3]);
      await op("manage_variants", { action: "update", variant_id: productId * 1000 + 3, data: { price_paise: 270000, title: "10 kg bag" } });
      await op("manage_variants", { action: "deactivate", variant_id: productId * 1000 + 3 });
      const [v3] = await q("SELECT price_paise, title, is_active FROM product_variants WHERE id = ?", productId * 1000 + 3);
      expect(v3).toEqual({ price_paise: 270000, title: "10 kg bag", is_active: 0 });
      await expect(op("manage_variants", { action: "create", product_id: productId, data: { sku: "tk-1kg", title: "dup", mrp_paise: 1, price_paise: 1 } })).rejects.toMatchObject({ code: "CONFLICT" });
      const dup = await op("duplicate_product", { product_id: productId });
      const dupId = dup.id ?? dup.product?.id;
      expect((await q("SELECT id FROM product_variants WHERE product_id = ?", dupId))[0].id).toBe(dupId * 1000 + 1);
      await op("set_reminder_rule", { product_id: productId, is_enabled: true, duration_days: 30 });
      await op("set_reminder_rule", { product_id: productId, is_enabled: true, duration_days: 20 });
      await op("set_reminder_rule", { product_id: productId, variant_id: v2, is_enabled: true, duration_days: 60 });
      expect(await q("SELECT variant_id, duration_days FROM reminder_rules ORDER BY id")).toEqual([{ variant_id: null, duration_days: 20 }, { variant_id: v2, duration_days: 60 }]);
    });

    it("adjusts stock with batches, refuses negatives and reports low stock", async () => {
      await op("adjust_inventory", { variant_id: v1, delta: 10, reason: "receive", batch: { batch_no: "B1", expiry_date: "2030-01-31" } });
      await op("adjust_inventory", { variant_id: v1, delta: -3, reason: "damage", batch: { batch_no: "B1" } });
      const [v] = await q("SELECT stock_on_hand, expiry_date FROM product_variants WHERE id = ?", v1);
      expect(v).toEqual({ stock_on_hand: 12, expiry_date: "2030-01-31" });
      expect((await op("list_batches", { variant_id: v1 }))[0]).toMatchObject({ batch_no: "B1", quantity: 7 });
      await expect(op("adjust_inventory", { variant_id: v2, delta: -5, reason: "correction" })).rejects.toMatchObject({ code: "OUT_OF_STOCK" });
      const low = await op("get_low_stock", {});
      expect(low.items.map((x: any) => x.variant_id)).toContain(v2);
      expect(low.items.find((x: any) => x.variant_id === v2).product_name).toBe("Test Kibble Chicken");
      const moves = await op("list_inventory_movements", { variant_id: v1 });
      expect(moves.items[0]).toMatchObject({ sku: "TK-1KG", product_name: "Test Kibble Chicken" });
      expect((await op("get_inventory_report", {})).totals.active_skus).toBeGreaterThan(0);
    });

    it("adds a save's photos to GitHub in one commit, stores only the links, and removes one again", async () => {
      const calls = fakeGithub({ moveOnce: true });
      try {
        // Each file goes up on its own as a blob: no commit, so the repository does not change yet.
        const shaA = await putGithubBlob(ctx.env, new Uint8Array([1, 2, 3]));
        const shaB = await putGithubBlob(ctx.env, new Uint8Array([4, 5, 6]));
        const shaD = await putGithubBlob(ctx.env, new Uint8Array([7]));
        expect(calls.map((c) => c.method + " " + c.url)).toEqual(Array(3).fill("POST https://github.test/repos/mwg2016/pet-store-images/git/blobs"));
        expect(calls[0].body).toEqual({ content: "AQID", encoding: "base64" });
        const pathA = `products/${productId}/mxa1-aaaaaa.webp`;
        const pathB = `products/${productId}/mxa2-bbbbbb.webp`;
        const pathD = `products/${productId}/d-mxa3-cccccc.webp`;

        // Only names the upload route gives, inside this product's own folder.
        for (const path of [`products/987/mxa1-aaaaaa.webp`, `products/${productId}/../x/mxa1-aaaaaa.webp`, `products/${productId}/t.webp`]) {
          await expect(op("commit_product_photos", { product_id: productId, files: [{ path, sha: shaA }] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        }
        await expect(op("commit_product_photos", { product_id: productId, files: [{ path: pathA, sha: shaA }, { path: pathA, sha: shaB }] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect(calls).toHaveLength(3);

        const r = await op("commit_product_photos", {
          product_id: productId,
          files: [{ path: pathA, sha: shaA, alt: "  Bag,   front " }, { path: pathB, sha: shaB, alt: null }, { path: pathD, sha: shaD }],
        });
        const git = calls.slice(3);
        // The branch moved once meanwhile: the commit is built again on top, and the branch then moves to it.
        expect(git.map((c) => c.method + " " + c.url.split("/git/")[1])).toEqual([
          "GET ref/heads/main", `GET commits/${"c".repeat(40)}`, "POST trees", "POST commits", "PATCH refs/heads/main",
          "GET ref/heads/main", `GET commits/${"c".repeat(40)}`, "POST trees", "POST commits", "PATCH refs/heads/main",
        ]);
        expect(git[2].body).toEqual({
          base_tree: "e".repeat(40),
          tree: [
            { path: pathA, mode: "100644", type: "blob", sha: shaA },
            { path: pathB, mode: "100644", type: "blob", sha: shaB },
            { path: pathD, mode: "100644", type: "blob", sha: shaD },
          ],
        });
        expect(git[3].body).toEqual({ message: `Add 3 pictures for product ${productId}`, tree: "f".repeat(40), parents: ["c".repeat(40)] });
        expect(git[9].body).toEqual({ sha: hex(2, "d"), force: false });
        expect(calls.filter((c) => c.method === "PUT")).toEqual([]); // no commit per file
        // The two photos are in the gallery, in order; the description picture is not, but its link comes back.
        expect(r.images.map((i: any) => [i.id, i.alt, i.sort_order])).toEqual([[productId * 1000 + 1, "Bag, front", 1], [productId * 1000 + 2, null, 2]]);
        expect(r.files[2]).toEqual({ path: pathD, url: `https://raw.githubusercontent.com/mwg2016/pet-store-images/main/${pathD}` });
        const added = (await q("SELECT after_json FROM audit_logs WHERE action = 'product.image_add' AND resource_id = ?", String(productId))).map((x: any) => JSON.parse(x.after_json));
        expect(added).toEqual([{ urls: [`${productId}/mxa1-aaaaaa.webp`, `${productId}/mxa2-bbbbbb.webp`] }]);

        const img = (await op("get_product", { id: productId })).images[0];
        expect(img.id).toBe(productId * 1000 + 1);
        // Sent out whole; stored without the fixed part (src/shared/photos.ts).
        expect(img.url).toBe(`https://raw.githubusercontent.com/mwg2016/pet-store-images/main/${pathA}`);
        const [row] = await q("SELECT images, primary_image_url FROM products WHERE id = ?", productId);
        expect(row.primary_image_url).toBe(`${productId}/mxa1-aaaaaa.webp`);
        expect(JSON.parse(row.images)[0]).toMatchObject({ url: `${productId}/mxa1-aaaaaa.webp`, github_sha: shaA });
        expect(JSON.parse(row.images)[0]).not.toHaveProperty("github_path");
        const card = (await publicListProducts(ctx.db, { q: "test kibble", sort: "popular", limit: 5 } as any)).items.find((p: any) => p.id === productId);
        expect(card?.primary_image_url).toBe(img.url);
        // A description picture is stored short and sent out whole.
        const pic = `<p>Bag</p><img src="https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/${productId}/d-x.webp" alt="bag">`;
        await op("update_product", { product_id: productId, patch: { description: pic } });
        const storedDesc = (await q("SELECT description FROM products WHERE id = ?", productId))[0].description;
        expect(storedDesc).toContain(`src="${productId}/d-x.webp"`);
        expect(storedDesc).not.toContain("raw.githubusercontent.com");
        expect((await op("get_product", { id: productId })).description).toContain(`src="https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/${productId}/d-x.webp"`);
        // The blob sha is the file's sha, so removing a photo deletes the right file.
        await op("remove_product_image", { image_id: img.id });
        expect(calls.at(-1)).toMatchObject({ method: "DELETE", url: `https://github.test/repos/mwg2016/pet-store-images/contents/${pathA}`, body: { sha: shaA } });
        expect((await q("SELECT primary_image_url FROM products WHERE id = ?", productId))[0].primary_image_url).toBe(`${productId}/mxa2-bbbbbb.webp`);
        await op("remove_product_image", { image_id: productId * 1000 + 2 });
        expect((await q("SELECT images, primary_image_url FROM products WHERE id = ?", productId))[0]).toEqual({ images: "[]", primary_image_url: null });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("keeps a category photo short in the database and a product's manufacturer on its page", async () => {
      const full = "https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/categories/c1.webp";
      const imageOf = async (id: number) => (await q("SELECT image_url FROM categories WHERE id = ?", id))[0].image_url;
      const cat = await op("manage_category", { action: "create", name: "Photo Test Category", image_url: full });
      expect(cat.image_url).toBe(full);
      expect(await imageOf(cat.id)).toBe("categories/c1.webp");
      expect((await op("list_categories", { include_inactive: true })).find((c: any) => c.id === cat.id).image_url).toBe(full);
      // A link from elsewhere stays whole; saving with no photo clears it.
      await op("manage_category", { action: "update", id: cat.id, image_url: "https://cdn.example.com/x.png" });
      expect(await imageOf(cat.id)).toBe("https://cdn.example.com/x.png");
      await op("manage_category", { action: "update", id: cat.id, image_url: null });
      expect(await imageOf(cat.id)).toBeNull();

      await op("update_product", { product_id: productId, patch: { manufacturer: "Testco Foods Pvt Ltd, Pune" } });
      const product = await op("get_product", { id: productId });
      expect(product.manufacturer).toBe("Testco Foods Pvt Ltd, Pune");
      expect((await publicGetProduct(ctx.db, product.slug)).manufacturer).toBe("Testco Foods Pvt Ltd, Pune");
      await op("update_product", { product_id: productId, patch: { manufacturer: null } });
      expect((await publicGetProduct(ctx.db, product.slug)).manufacturer).toBeNull();
    });

    it("product import creates a missing category once, adds photo links without duplicates and publishes by status", async () => {
      const head = "product_slug,product_name,category_slug,medicine_class,sku,variant_title,mrp_paise,price_paise,image_urls,status";
      const a1 = "https://cdn.example.com/imp/a1.jpg?width=800", a2 = "https://cdn.example.com/imp/a2.jpg";
      const csv = [head,
        `imp-cat-a,Import Cat A,import-new-shelf,,IMPCAT-A,1 kg,50000,45000,${a1}|${a2}|${a1},published`,
        "imp-cat-b,Import Cat B,import-new-shelf,,IMPCAT-B,2 kg,90000,80000,,",
        "imp-cat-c,Import Cat C,Bad Slug!,,IMPCAT-C,1 kg,100,100,,",
        "imp-cat-d,Import Cat D,,,IMPCAT-D,1 kg,100,100,http://insecure.example.com/d.jpg,",
        "imp-cat-e,Import Cat E,,,IMPCAT-E,1 kg,100,100,,live",
        "imp-cat-f,Import Cat F,,unclassified,IMPCAT-F,1 kg,100,100,,published"].join("\n");
      const pre = await importProducts(ctx, csv, "preview");
      const newCat = 'New category "Import new shelf" (import-new-shelf) will be created';
      const warn = (res: typeof pre, sku: string) => res.results.find((r) => r.sku === sku)?.warning;
      expect(warn(pre, "IMPCAT-A")).toBe(`${newCat}. 2 photos will be added. Will be published`);
      expect(warn(pre, "IMPCAT-B")).toBe(newCat);
      expect(warn(pre, "IMPCAT-F")).toBe("Will be published");
      expect(pre.results.find((r) => r.sku === "IMPCAT-C")?.error).toMatch(/category_slug may only hold/);
      expect(pre.results.find((r) => r.sku === "IMPCAT-D")?.error).toMatch(/image_urls: not an https link/);
      expect(pre.results.find((r) => r.sku === "IMPCAT-E")?.error).toBe("status must be published or draft, not live");
      expect(await q("SELECT id FROM categories WHERE slug = 'import-new-shelf'")).toHaveLength(0);

      const done = await importProducts(ctx, csv, "apply");
      expect(done.errors).toBe(3);
      expect(done.results.filter((r) => r.action === "created")).toHaveLength(3);
      expect(warn(done, "IMPCAT-A")).toBe('New category "Import new shelf" (import-new-shelf) created. 2 photos added. Published');
      // An unclassified medicine is saved but stays a draft, with the reason on its row.
      expect(warn(done, "IMPCAT-F")).toMatch(/^Not published: Unclassified or restricted medicine/);
      const cats = await q("SELECT id, name, parent_id FROM categories WHERE slug = 'import-new-shelf'");
      expect(cats).toHaveLength(1);
      expect(cats[0]).toMatchObject({ name: "Import new shelf", parent_id: null });
      const placed = await q("SELECT slug, category_id, status FROM products WHERE slug IN ('imp-cat-a', 'imp-cat-b', 'imp-cat-f') ORDER BY slug");
      expect(placed.map((p: any) => [p.slug, p.category_id == null ? null : Number(p.category_id), p.status])).toEqual([
        ["imp-cat-a", Number(cats[0].id), "published"], ["imp-cat-b", Number(cats[0].id), "draft"], ["imp-cat-f", null, "draft"]]);
      expect((await publicListProducts(ctx.db, { q: "import cat", sort: "popular", limit: 10 } as any)).items.map((p: any) => p.slug)).toEqual(["imp-cat-a"]);
      const photosOf = async () => (await op("get_product", { slug: "imp-cat-a" })).images.map((im: any) => [im.url, im.alt]);
      expect(await photosOf()).toEqual([[a1, "Import Cat A"], [a2, "Import Cat A"]]);

      // Importing again finds the category, the photos and the status: nothing new is created, added or changed.
      const again = await importProducts(ctx, csv, "preview");
      expect(again.results.filter((r) => /New category|photo|Will be/.test(r.warning ?? "") && r.sku !== "IMPCAT-F")).toHaveLength(0);
      await importProducts(ctx, csv, "apply");
      expect(await photosOf()).toHaveLength(2);
      // status draft unpublishes; blank keeps what the product has.
      await importProducts(ctx, [head, "imp-cat-a,Import Cat A,import-new-shelf,,IMPCAT-A,1 kg,50000,45000,,draft"].join("\n"), "apply");
      await importProducts(ctx, [head, "imp-cat-a,Import Cat A,import-new-shelf,,IMPCAT-A,1 kg,50000,45000,,"].join("\n"), "apply");
      expect((await q("SELECT status FROM products WHERE slug = 'imp-cat-a'"))[0].status).toBe("draft");
      // The export carries the same column, so an exported file imports back as it is.
      const exported = await exportCsv(ctx, "products", {});
      expect(exported.split("\r\n")[0].endsWith(",image_urls")).toBe(true);
      expect(exported).toContain(`${a1}|${a2}`);
    });

    it("tells the storefront whether WhatsApp messages really go out", async () => {
      // The test env uses the mock provider in development; production needs the Meta credentials.
      expect((await publicConfig(ctx.db, ctx.env)).whatsapp).toBe(true);
      expect((await publicConfig(ctx.db, { ...ctx.env, ENVIRONMENT: "production", WHATSAPP_PROVIDER: "meta" })).whatsapp).toBe(false);
    });

    it("publishes and unpublishes many products at once, by the single-product rules", async () => {
      await importProducts(ctx, "product_slug,product_name,sku,mrp_paise,price_paise\nimp-bulk-g,Import Bulk G,IMPBULK-G,100,100", "apply");
      const idOf = async (slug: string) => Number((await q("SELECT id FROM products WHERE slug = ?", slug))[0].id);
      const statusOf = async (slug: string) => (await q("SELECT status FROM products WHERE slug = ?", slug))[0].status;
      const [a, f, g] = [await idOf("imp-cat-a"), await idOf("imp-cat-f"), await idOf("imp-bulk-g")];
      await op("archive_product", { product_id: g, action: "archive" });
      expect(await statusOf("imp-cat-a")).toBe("draft");

      const res = await op("bulk_publish_products", { product_ids: [a, f, g, 987654321, a] });
      expect(res).toMatchObject({ action: "publish", changed: 1, unchanged: 0 });
      expect(Object.fromEntries(res.failed.map((x: any) => [x.id, x.reason.split(":")[0]]))).toEqual({
        [f]: "Unclassified or restricted medicine cannot be published. A compliance professional must classify this SKU first.",
        [g]: "Archived",
        987654321: "Product not found",
      });
      expect([await statusOf("imp-cat-a"), await statusOf("imp-cat-f"), await statusOf("imp-bulk-g")]).toEqual(["published", "draft", "archived"]);
      expect(await op("bulk_publish_products", { product_ids: [a] })).toMatchObject({ changed: 0, unchanged: 1, failed: [] });

      expect(await op("bulk_publish_products", { product_ids: [a, f], action: "unpublish" })).toMatchObject({ changed: 1, unchanged: 1, failed: [] });
      expect(await statusOf("imp-cat-a")).toBe("draft");
    });

    let orderId = 0;
    let orderNumber = "";
    let customerId = 0;

    it("takes a storefront order: reserves stock, saves the address and consent", async () => {
      const res: any = await checkout({ ...ctx, actor: { type: "customer", id: null, label: "storefront" } as any, source: "storefront" as any, perms: new Set() }, {
        items: [{ variant_id: v1, quantity: 2 }], customer: { name: "Asha Test", phone: "9876543210" }, fulfillment: "delivery",
        address: { line1: "12 MG Road", city: "New Delhi", state: "Delhi", pincode: "110001" }, payment_method: "cod",
        consents: { order_updates: true, reminders: true, marketing: false }, idempotency_key: "d1-test-order-1",
      } as any);
      orderNumber = res.order.order_number;
      const [o] = await q("SELECT id, customer_id, reminder_opt_in, total_paise FROM orders WHERE order_number = ?", orderNumber);
      orderId = o.id;
      customerId = o.customer_id;
      expect(o.reminder_opt_in).toBe(1);
      expect((await q("SELECT stock_reserved FROM product_variants WHERE id = ?", v1))[0].stock_reserved).toBe(2);
      const c = await getCustomer(ctx, { id: customerId });
      expect(c.addresses).toHaveLength(1);
      expect(c.addresses[0]).toMatchObject({ id: 1, is_default: 1, pincode: "110001" });
      expect(c.consents).toMatchObject({ order_updates: true, reminders: true, marketing: false });
      const [state] = await q(`SELECT ${jpath(ctx.db, "consents", "reminders.event_id", "int")} AS ev FROM customers WHERE id = ?`, customerId);
      expect((await q("SELECT category FROM consent_events WHERE id = ?", state.ev))[0].category).toBe("reminders");
    });

    it("keeps a prescription encrypted in the GitHub folder and opens it for staff", async () => {
      const files = new Map<string, Uint8Array>();
      const calls: { method: string; url: string; body: any }[] = [];
      const realFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: any, init: any = {}) => {
        const url = String(input?.url ?? input);
        if (!url.startsWith("https://github.test/")) return realFetch(input, init);
        const path = decodeURIComponent(url.split("/contents/")[1].split("?")[0]);
        const method = init.method ?? "GET";
        calls.push({ method, url, body: init.body ? JSON.parse(init.body) : null });
        if (method === "PUT") {
          files.set(path, Uint8Array.from(Buffer.from(JSON.parse(init.body).content, "base64")));
          return new Response(JSON.stringify({ content: { sha: "rx-sha", path } }), { status: 201 });
        }
        if (method === "GET") return files.has(path) ? new Response(files.get(path)!, { status: 200 }) : new Response("{}", { status: 404 });
        files.delete(path);
        return new Response("{}", { status: 200 });
      });
      const [before] = await q("SELECT rx_review_status FROM orders WHERE id = ?", orderId);
      await ctx.db.prepare("UPDATE orders SET rx_review_status = 'pending' WHERE id = ?").bind(orderId).run();
      try {
        const text = "%PDF-1.4 Rx: Asha Test, amoxicillin";
        const pdf = () => new File([new TextEncoder().encode(text)], "rx.pdf", { type: "application/pdf" });
        const r = await storePrescription(ctx, orderId, pdf(), "Test Owner");
        const [row] = await q("SELECT file_key, file_secret FROM prescriptions WHERE id = ?", r.prescription_id);
        expect(row.file_secret).toBeTruthy();
        expect(row.file_key).toMatch(/^[A-Za-z0-9_-]+\.bin$/);
        // In the public repository: a random name, unreadable bytes, a commit message that names nothing.
        expect(calls[0]).toMatchObject({ method: "PUT", url: `https://github.test/repos/mwg2016/pet-store-images/contents/prescriptions/${row.file_key}`, body: { message: "Add file" } });
        const stored = Buffer.from(files.get(`prescriptions/${row.file_key}`)!);
        expect(stored.includes(Buffer.from("%PDF"))).toBe(false);
        expect(stored.includes(Buffer.from("Asha"))).toBe(false);
        expect((await q("SELECT COUNT(*) AS n FROM stored_files WHERE key = ?", row.file_key))[0].n).toBe(0);
        // Staff get the original back; another APP_SECRET cannot open it.
        const opened = await readPrescription(ctx, r.prescription_id);
        expect(new TextDecoder().decode(opened.data)).toBe(text);
        expect(opened.content_type).toBe("application/pdf");
        await expect(readPrescription({ ...ctx, env: { ...ctx.env, APP_SECRET: "another-secret-another-secret-00000" } }, r.prescription_id)).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
        // Without GitHub the file stays in the database.
        const r2 = await storePrescription({ ...ctx, env: { ...ctx.env, GITHUB_TOKEN: undefined } }, orderId, pdf(), "Test Owner");
        const [row2] = await q("SELECT file_key, file_secret FROM prescriptions WHERE id = ?", r2.prescription_id);
        expect(row2.file_secret).toBeNull();
        expect((await q("SELECT COUNT(*) AS n FROM stored_files WHERE key = ?", row2.file_key))[0].n).toBe(1);
        expect(new TextDecoder().decode((await readPrescription(ctx, r2.prescription_id)).data)).toBe(text);
      } finally {
        vi.unstubAllGlobals();
        await ctx.db.prepare("UPDATE orders SET rx_review_status = ? WHERE id = ?").bind(before.rx_review_status, orderId).run();
      }
    });

    it("confirms, collects COD, searches, and cancels with restock (sold_qty follows)", async () => {
      expect((await op("list_orders", { q: orderNumber.slice(-4) })).items.map((x: any) => x.order_number)).toContain(orderNumber);
      expect((await op("list_orders", { q: "asha" })).items).toHaveLength(1);
      await op("update_order_status", { order_id: orderId, to_status: "confirmed" });
      expect((await q("SELECT sold_qty FROM products WHERE id = ?", productId))[0].sold_qty).toBe(2);
      expect((await q("SELECT stock_on_hand, stock_reserved FROM product_variants WHERE id = ?", v1))[0]).toEqual({ stock_on_hand: 10, stock_reserved: 0 });
      const total = (await q("SELECT total_paise FROM orders WHERE id = ?", orderId))[0].total_paise;
      const notesBefore = (await q("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND kind = 'note'", orderId))[0].n;
      await op("record_cod_collection", { order_id: orderId, amount_paise: 1000 });
      const [o] = await q("SELECT amount_paid_paise, payment_status FROM orders WHERE id = ?", orderId);
      expect(o).toEqual({ amount_paid_paise: 1000, payment_status: "partially_paid" });
      expect((await q("SELECT COUNT(*) AS n FROM payments WHERE order_id = ?", orderId))[0].n).toBe(1);
      expect((await q("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND kind = 'note'", orderId))[0].n).toBe(notesBefore + 1);
      await op("add_order_note", { order_id: orderId, note: "Customer asked for evening delivery" });
      const full = await op("get_order", { order_id: orderId });
      expect(full.order_number).toBe(orderNumber);
      await op("update_order_status", { order_id: orderId, to_status: "cancelled", note: "test cancel" });
      expect((await q("SELECT sold_qty FROM products WHERE id = ?", productId))[0].sold_qty).toBe(0);
      expect((await q("SELECT stock_on_hand FROM product_variants WHERE id = ?", v1))[0].stock_on_hand).toBe(12);
      expect(total).toBeGreaterThan(1000);
    });

    it("deletes a product for good with its photo, stock and links, but keeps one that is in an order", async () => {
      const calls = fakeGithub();
      try {
        const p = await op("create_product", { name: "Delete Me Treats", pet_type: "dog", variants: [{ sku: "DM-1", title: "100 g", mrp_paise: 10000, price_paise: 9000, stock_on_hand: 3 }] });
        const id = p.id ?? p.product?.id;
        const vid = id * 1000 + 1;
        await op("adjust_inventory", { variant_id: vid, delta: 2, reason: "receive", batch: { batch_no: "DB1" } });
        await op("set_reminder_rule", { product_id: id, is_enabled: true, duration_days: 15 });
        await op("create_reminder", { customer_id: customerId, variant_id: vid, duration_days: 30 });
        await q("INSERT INTO product_related (product_id, related_product_id) VALUES (?, ?)", productId, id);
        const bagSha = await putGithubBlob(ctx.env, new Uint8Array([1, 2, 3]));
        await op("commit_product_photos", { product_id: id, files: [{ path: `products/${id}/mxb1-bagbag.webp`, sha: bagSha, alt: "Bag" }] });
        // Alt text: trimmed, and kept in the photo's entry of the images list.
        const photoId = id * 1000 + 1;
        expect(await op("update_product_image", { image_id: photoId, alt: "  Bag of   chicken treats " })).toEqual({ id: photoId, alt: "Bag of chicken treats" });
        expect((await op("get_product", { id })).images[0].alt).toBe("Bag of chicken treats");
        await expect(op("update_product_image", { image_id: id * 1000 + 9, alt: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });
        // A photo link pointing into another product's folder must never be deleted from GitHub.
        const imgs = JSON.parse((await q("SELECT images FROM products WHERE id = ?", id))[0].images);
        imgs.push({ ...imgs[0], id: imgs[0].id + 1, url: `${productId}/not-mine.webp`, github_sha: "other-sha", sort_order: 1 });
        await q("UPDATE products SET images = ? WHERE id = ?", JSON.stringify(imgs), id);

        // Operations staff can edit products but not delete them; nor can the AI scopes.
        await expect(runOp({ ...ctx, perms: permsForRole("operations") }, "delete_product", { product_id: id })).rejects.toMatchObject({ code: "FORBIDDEN" });
        // The test product is in an order (placed, then cancelled): kept.
        await expect(op("delete_product", { product_id: productId })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("archive it instead") });

        const r = await op("bulk_delete_products", { product_ids: [productId, id, 987654] });
        expect(r.deleted).toEqual([id]);
        expect(r.photos_left_on_github).toBe(0);
        expect(r.kept).toEqual([
          { id: productId, name: "Test Kibble Chicken", reason: expect.stringMatching(/^In \d+ orders?, .*archive it instead$/) },
          { id: 987654, name: "#987654", reason: "Product not found" },
        ]);
        expect(await q("SELECT id FROM products WHERE id = ?", id)).toEqual([]);
        expect(await q("SELECT id FROM products WHERE id = ?", productId)).toHaveLength(1);
        expect(await q("SELECT id FROM inventory_movements WHERE variant_id = ?", vid)).toEqual([]);
        expect(await q("SELECT id FROM inventory_batches WHERE variant_id = ?", vid)).toEqual([]);
        expect(await q("SELECT id FROM reminder_rules WHERE product_id = ?", id)).toEqual([]);
        expect(await q("SELECT product_id FROM product_related WHERE related_product_id = ?", id)).toEqual([]);
        expect(await q("SELECT status, status_reason FROM reminders WHERE variant_id = ?", vid)).toEqual([{ status: "cancelled", status_reason: "product_deleted" }]);
        const [log] = await q("SELECT before_json FROM audit_logs WHERE action = 'product.delete' AND resource_id = ?", String(id));
        expect(JSON.parse(log.before_json)).toMatchObject({ name: "Delete Me Treats", skus: ["DM-1"] });
        const deletes = calls.filter((c) => c.method === "DELETE");
        expect(deletes).toEqual([{ method: "DELETE", url: `https://github.test/repos/mwg2016/pet-store-images/contents/products/${id}/mxb1-bagbag.webp`, body: expect.objectContaining({ sha: bagSha }) }]);
        await expect(op("delete_product", { product_id: id })).rejects.toMatchObject({ code: "NOT_FOUND" });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("refuses a COD entry made against an amount that changed meanwhile (compare-and-set)", async () => {
      const o = await op("create_order", { customer: { name: "Walk In", phone: "9811111111" }, items: [{ variant_id: v1, quantity: 1 }], fulfillment: "pickup", payment_method: "cod" });
      const id = (o.order ?? o).id;
      const { recordCodCollection } = await import("../../src/worker/services/payments");
      const count = async () => (await q(`SELECT (SELECT COUNT(*) FROM payments WHERE order_id = ?1) AS pay, (SELECT COUNT(*) FROM order_events WHERE order_id = ?1 AND kind = 'note') AS notes,
                                                 (SELECT COUNT(*) FROM audit_logs WHERE action = 'payment.cod_collected') AS audits`, id))[0];
      const before = await count();
      // Someone else records money between the service reading the order and its batch running.
      const racing = Object.create(ctx.db);
      racing.batch = async (stmts: any) => {
        await ctx.db.prepare("UPDATE orders SET amount_paid_paise = amount_paid_paise + 7 WHERE id = ?").bind(id).run();
        return ctx.db.batch(stmts);
      };
      await expect(recordCodCollection({ ...ctx, db: racing }, { order_id: id, amount_paise: 100, method: "cash" })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await count()).toEqual(before);
      expect((await q("SELECT amount_paid_paise FROM orders WHERE id = ?", id))[0].amount_paid_paise).toBe(7);
      await recordCodCollection(ctx, { order_id: id, amount_paise: 100, method: "cash" });
      expect(await count()).toEqual({ pay: before.pay + 1, notes: before.notes + 1, audits: before.audits + 1 });
      expect((await q("SELECT amount_paid_paise FROM orders WHERE id = ?", id))[0].amount_paid_paise).toBe(107);
    });

    it("manages tags, groups, pets and addresses in the customer row", async () => {
      await op("manage_tags", { customer_ids: [customerId], add: ["VIP", "dog owner", "vip"] });
      expect((await getCustomer(ctx, { id: customerId })).tags).toEqual(["dog owner", "VIP"]);
      expect((await op("list_customers", { tag: "vip" })).items.map((x: any) => x.id)).toEqual([customerId]);
      await op("manage_tags", { customer_ids: [customerId], remove: ["DOG OWNER"] });
      expect((await getCustomer(ctx, { id: customerId })).tags).toEqual(["VIP"]);
      const g = await op("manage_groups", { action: "create", name: "Dog parents" });
      await op("manage_groups", { action: "add_members", group_id: g.id, customer_ids: [customerId] });
      await op("manage_groups", { action: "add_members", group_id: g.id, customer_ids: [customerId] });
      expect((await op("manage_groups", { action: "list" }))[0]).toMatchObject({ name: "Dog parents", member_count: 1 });
      expect((await op("list_customers", { group_id: g.id })).items).toHaveLength(1);
      expect((await getCustomer(ctx, { id: customerId })).groups).toEqual([{ id: g.id, name: "Dog parents" }]);
      await op("manage_pet", { customer_id: customerId, action: "add", name: "Bruno", species: "dog", weight_kg: 12.5 });
      await op("manage_pet", { customer_id: customerId, action: "add", name: "Kitty", species: "cat" });
      await op("manage_pet", { customer_id: customerId, action: "update", pet_id: 1, breed: "Indie" });
      await op("manage_pet", { customer_id: customerId, action: "remove", pet_id: 2 });
      const pets = (await getCustomer(ctx, { id: customerId })).pets;
      expect(pets).toHaveLength(1);
      expect(pets[0]).toMatchObject({ id: 1, name: "Bruno", species: "dog", breed: "Indie", weight_grams: null });
      await op("add_customer_address", { customer_id: customerId, address: { name: "Asha", line1: "5 Park Street", city: "Kolkata", state: "West Bengal", pincode: "700016" }, make_default: true });
      const addrs = (await getCustomer(ctx, { id: customerId })).addresses;
      expect(addrs.map((a: any) => [a.id, a.is_default])).toEqual([[2, 1], [1, 0]]);
      const seg = await op("preview_segment", { tags_any: ["vip"], group_ids: [g.id], pet_species: ["dog"], consent: "reminders" });
      expect(seg).toEqual({ matching: 1, marketing_opted_in: 0, suppressed: 1 });
      expect((await op("preview_segment", { tags_any: ["nobody"] })).matching).toBe(0);
      await op("update_notification_preferences", { customer_id: customerId, marketing: false, reminders: false, evidence: "Customer asked on a phone call to stop reminders" });
      expect((await q(`SELECT ${jpath(ctx.db, "consents", "reminders.granted", "int")} AS g FROM customers WHERE id = ?`, customerId))[0].g).toBe(0);
      await op("manage_groups", { action: "delete", group_id: g.id });
      expect((await q("SELECT group_ids FROM customers WHERE id = ?", customerId))[0].group_ids).toBe("[]");
    });

    it("merges a duplicate customer and erases one", async () => {
      const other = await op("create_customer", { name: "Asha T", phone: "9876500000", tags: ["vip", "New"] });
      const otherId = other.id ?? other.customer?.id;
      await op("add_customer_address", { customer_id: otherId, address: { name: "Asha", line1: "9 Hill Road", city: "Mumbai", state: "Maharashtra", pincode: "400050" } });
      await op("manage_pet", { customer_id: otherId, action: "add", name: "Coco", species: "cat" });
      expect((await getCustomer(ctx, { id: otherId })).addresses).toHaveLength(1);
      await executeMerge(ctx, customerId, otherId);
      const kept = await getCustomer(ctx, { id: customerId });
      expect(kept.tags).toEqual(["New", "VIP"]);
      expect(kept.addresses.map((a: any) => a.id).sort()).toEqual([1, 2, 3]);
      expect(kept.pets.map((p: any) => [p.id, p.name])).toEqual([[1, "Bruno"], [2, "Coco"]]);
      expect((await q("SELECT status, tags, addresses FROM customers WHERE id = ?", otherId))[0]).toEqual({ status: "merged", tags: "[]", addresses: "[]" });
      await eraseCustomer(ctx, customerId, "Customer asked for deletion");
      expect((await q("SELECT name, status, pets FROM customers WHERE id = ?", customerId))[0]).toEqual({ name: "Deleted customer", status: "deleted", pets: "[]" });
    });

    it("runs reports, exports, the audit log search, storage and housekeeping", async () => {
      expect((await op("get_dashboard", {}))).toBeTruthy();
      const sales = await op("get_sales_summary", {});
      expect(Array.isArray(sales.by_day)).toBe(true);
      expect((await op("get_customer_metrics", {}))).toBeTruthy();
      expect((await op("get_audit_log", { actor: "test_owner%" })).items).toHaveLength(0);
      expect((await op("get_audit_log", { actor: "test owner" })).items.length).toBeGreaterThan(0);
      expect((await op("get_admin_badges", {}))).toBeTruthy();
      for (const kind of ["products", "stock", "customers", "orders"]) expect(await exportCsv(ctx, kind, {})).toMatch(/\n/);
      const usage = await op("get_storage_usage", {});
      expect(usage.db_bytes).toBeGreaterThan(100_000);
      // Daily counters add up over several writes, on both databases.
      const day = new Date().toISOString().slice(0, 10);
      await saveUsage(ctx.db, { day, counts: { requests: 40, rows_read: 0, rows_written: 7 } });
      await saveUsage(ctx.db, { day, counts: { requests: 70_000, rows_read: 9, rows_written: 1 } });
      const { daily } = await op("get_storage_usage", {});
      expect(daily.metrics.map((m: any) => m.used)).toEqual([70_040, 9, 8]);
      expect([daily.level, daily.metrics[0].level, daily.metrics[0].pct]).toEqual(["warning", "warning", 70]);
      expect((await dailyUsage(ctx.db, "off")).level).toBe("ok");
      expect(await housekeeping(ctx.env)).toBeTruthy();
      expect(await queueDueReminders(ctx.env)).toBeTruthy();
    });

    it("adds a free gift above the minimum, keeps its stock right, and skips it when it cannot be given", async () => {
      const gp = await op("create_product", { name: "Gift Toy", variants: [{ sku: "GIFT-TOY", title: "One", mrp_paise: 9900, price_paise: 9900, stock_on_hand: 2 }] });
      const pp = await op("create_product", { name: "Gift Test Food", publish: true, variants: [{ sku: "GIFT-FOOD", title: "1 kg", mrp_paise: 50000, price_paise: 50000, stock_on_hand: 50 }] });
      const med = await op("create_product", { name: "Gift Med", medicine_class: "otc", variants: [{ sku: "GIFT-MED", title: "One", mrp_paise: 9900, price_paise: 9900, stock_on_hand: 2 }] });
      const vid = async (sku: string) => (await q("SELECT id FROM product_variants WHERE sku = ?", sku))[0].id as number;
      const [toy, food, pill] = [await vid("GIFT-TOY"), await vid("GIFT-FOOD"), await vid("GIFT-MED")];
      expect(gp && pp && med).toBeTruthy();
      const rule = { name: "Toy over 900", type: "fixed", value: 1, is_automatic: true, min_order_paise: 90000 };
      await expect(op("create_discount", { ...rule, gift_variant_id: pill })).rejects.toThrow(/Medicine/);
      await expect(op("create_discount", { ...rule, is_automatic: false, code: "GIFTX", gift_variant_id: toy })).rejects.toThrow(/automatic/);
      const d = await op("create_discount", { ...rule, gift_variant_id: toy });
      expect((await op("list_discounts", {})).find((x: any) => x.id === d.id).gift).toMatchObject({ product_name: "Gift Toy", available: 2, allowed: true });

      const { buildQuote } = await import("../../src/worker/services/pricing");
      const quote = (items: any[]) => buildQuote(ctx.db, { items, fulfillment: "pickup" } as any, { channel: "web", razorpayConfigured: false });
      const low = await quote([{ variant_id: food, quantity: 1 }]);
      expect([low.gift, low.gift_next?.remaining_paise]).toEqual([null, 90000 - (low.subtotal_paise - low.discount_paise)]);
      const high = await quote([{ variant_id: food, quantity: 4 }]);
      expect(high.gift).toMatchObject({ variant_id: toy, product_name: "Gift Toy" });
      expect(high.total_paise).toBe(high.subtotal_paise - high.discount_paise);

      let n = 0;
      const buy = async () => (await checkout({ ...ctx, actor: { type: "customer", id: null, label: "storefront" } as any, source: "storefront" as any, perms: new Set() }, {
        items: [{ variant_id: food, quantity: 4 }], customer: { name: "Gift Buyer", phone: "9876500077" }, fulfillment: "pickup", payment_method: "cod",
        consents: { order_updates: false, reminders: false, marketing: false }, idempotency_key: `gift-order-${++n}`,
      } as any) as any).order;
      const reserved = async () => (await q("SELECT stock_reserved FROM product_variants WHERE id = ?", toy))[0].stock_reserved;
      const gifts = (id: number) => q("SELECT variant_id, quantity, line_total_paise FROM order_items WHERE order_id = ? AND is_gift = 1", id);
      const uses = async () => (await q("SELECT used_count FROM discount_codes WHERE id = ?", d.id))[0].used_count;
      const [a, b] = [await buy(), await buy()];
      expect(a.total_paise).toBe(high.total_paise);
      expect(await gifts(a.id)).toEqual([{ variant_id: toy, quantity: 1, line_total_paise: 0 }]);
      const { publicOrderView } = await import("../../src/worker/services/orders");
      const [aNumber] = await q("SELECT order_number FROM orders WHERE id = ?", a.id);
      expect((await publicOrderView(ctx.env, aNumber.order_number))!.items.map((i: any) => [i.is_gift, i.image_url])).toEqual([[0, null], [1, null]]);
      expect([await reserved(), await uses()]).toEqual([2, 2]);
      const c = await buy(); // the gift has run out: the order still goes through
      expect([c.status, await gifts(c.id)]).toEqual(["placed", []]);
      await op("update_order_status", { order_id: b.id, to_status: "cancelled" });
      expect([await reserved(), await uses()]).toEqual([1, 1]);

      // The gift goes to someone else between the quote and the order: ordered again without it.
      const { createStaffOrder } = await import("../../src/worker/services/orders");
      const staff = (key: string) => createStaffOrder(ctx, { items: [{ variant_id: food, quantity: 4 }], customer: { name: "Gift Buyer", phone: "9876500077" }, fulfillment: "pickup", payment_method: "cash", source: "walkin", idempotency_key: key } as any) as any;
      const realBatch = ctx.db.batch.bind(ctx.db);
      let raced = false;
      ctx.db.batch = (async (stmts: any) => {
        if (!raced && stmts.length > 8) { raced = true; throw new Error("CHECK constraint failed: variants_reserved_le_on_hand"); }
        return realBatch(stmts);
      }) as any;
      try {
        const r = await staff("gift-race-1");
        expect(raced).toBe(true);
        expect(r.order.items.map((i: any) => i.is_gift)).toEqual([0]);
      } finally {
        delete (ctx.db as any).batch;
      }
      await op("disable_discount", { discount_id: d.id });
      expect((await quote([{ variant_id: food, quantity: 4 }])).gift).toBeNull();
    });

    it("refunds through Razorpay with a receipt of its own, and closes a request that failed", async () => {
      const made = await op("create_product", { name: "Refund Toy", category_id: null, pet_type: "dog", medicine_class: "ordinary", publish: true, variants: [{ title: "One", sku: "RFND-1", price_paise: 20000, mrp_paise: 20000, stock_on_hand: 5 }] });
      const variant = Number((await q("SELECT id FROM product_variants WHERE product_id = ?", made.id))[0].id);
      const r = await op("create_order", { customer: { name: "Refund Buyer", phone: "9876500555" }, items: [{ variant_id: variant, quantity: 1 }], fulfillment: "pickup", payment_method: "cash", mark_paid: true, source: "walkin", idempotency_key: "refund-rzp-1" });
      const o = (await q("SELECT id, order_number, total_paise FROM orders WHERE order_number = ?", r.order?.order_number ?? r.order_number))[0];
      const now = new Date().toISOString();
      await q("UPDATE orders SET payment_method = 'razorpay' WHERE id = ?", o.id);
      await q("INSERT INTO payments (order_id, provider, provider_order_id, provider_payment_id, amount_paise, currency, status, method, created_at, updated_at) VALUES (?, 'razorpay', 'order_t', 'pay_t', ?, 'INR', 'captured', 'card', ?, ?)", o.id, o.total_paise, now, now);
      const receipts: string[] = [];
      Object.assign(ctx.env, { RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: "x" });
      vi.stubGlobal("fetch", async (_url: any, init: any) => {
        receipts.push(JSON.parse(init.body).receipt);
        return receipts.length === 1
          ? Response.json({ error: { description: "Duplicate receipt found for this refund request." } }, { status: 400 })
          : Response.json({ id: "rfnd_t", payment_id: "pay_t", amount: 5000, status: "processed" });
      });
      try {
        const ask = () => op("preview_refund", { order_id: Number(o.id), amount_paise: 5000, reason: "Damaged pack" });
        const first = await ask();
        await expect(op("decide_approval", { approval_id: Number(first.approval_id), decision: "approve" })).rejects.toThrow(/Duplicate receipt/);
        await expect(op("decide_approval", { approval_id: Number(first.approval_id), decision: "reject", reason: "no" })).rejects.toThrow(/Create a new request/);
        const row = (await op("list_approvals", {})).items.find((x: any) => Number(x.id) === Number(first.approval_id));
        expect(row).toMatchObject({ status: "failed", error: "Duplicate receipt found for this refund request." });
        const second = await ask();
        expect((await op("decide_approval", { approval_id: Number(second.approval_id), decision: "approve" })).result).toMatchObject({ amount_paise: 5000, status: "processed" });
        expect(receipts).toEqual([first, second].map((x) => `rf_${o.order_number}_${x.approval_id}`));
      } finally {
        vi.unstubAllGlobals();
        delete ctx.env.RAZORPAY_KEY_ID;
        delete ctx.env.RAZORPAY_KEY_SECRET;
      }
    });

    it("counts visits from outside the active delivery zones, one row per PIN code", async () => {
      const { recordVisit } = await import("../../src/worker/services/visitors");
      const ua = "Mozilla/5.0 (Windows NT 10.0)";
      const jaipur = { country: "IN", city: "Jaipur", region: "Rajasthan", postalCode: "302001" };
      const visit = (input: object, cf: object, agent = ua) => recordVisit(ctx.db, input, cf, agent);
      expect(await visit({}, { country: "IN", city: "New Delhi", postalCode: "110001" })).toBe(false); // inside a zone
      expect(await visit({ pincode: "110001" }, jaipur)).toBe(false);
      expect(await visit({}, jaipur)).toBe(true);
      expect(await visit({}, jaipur)).toBe(true);
      expect(await visit({ pincode: "302001" }, {})).toBe(true); // typed: same row, and the city stays
      expect(await visit({ pincode: "560001" }, jaipur)).toBe(true);
      expect(await visit({ pincode: "abc" }, jaipur)).toBe(false);
      expect(await visit({}, jaipur, "Googlebot/2.1")).toBe(false);
      expect(await visit({}, { country: "US", city: "Boston", postalCode: "021010" })).toBe(false);
      expect(await visit({}, { country: "IN", city: "Pune" })).toBe(false); // no PIN code
      expect((await q("SELECT COUNT(*) AS n FROM area_visits"))[0].n).toBe(2);
      const r = await op("get_visitor_areas", {});
      expect([r.total_visits, r.total_pin_checks, r.covers_all_india]).toEqual([2, 2, false]);
      expect(r.areas[0]).toMatchObject({ pincode: "302001", city: "Jaipur", state: "Rajasthan", visits: 2, pin_checks: 1 });
      // A zone that starts to cover the PIN code takes it off the list; switched off, it is listed again.
      await q("INSERT INTO delivery_zone_pincodes (pincode, zone_id) VALUES ('302', 1)");
      expect((await op("get_visitor_areas", {})).areas.map((a: any) => a.pincode)).toEqual(["560001"]);
      await q("UPDATE delivery_zones SET is_active = 0 WHERE id = 1");
      expect(await visit({}, { country: "IN", postalCode: "110001" })).toBe(true);
      expect((await op("get_visitor_areas", {})).areas).toHaveLength(3);
      await q("UPDATE delivery_zones SET is_active = 1 WHERE id = 1");
      await q("DELETE FROM delivery_zone_pincodes WHERE pincode = '302'");
    });

    it("answers every read-only operation without an SQL error", async () => {
      const { OPS } = await import("../../src/worker/ops/index");
      const failures: string[] = [];
      for (const [name, def] of Object.entries(OPS as Record<string, any>)) {
        if (def.write) continue;
        try {
          await op(name, {});
        } catch (e: any) {
          // A database error (D1/SQLite text, or a PostgreSQL SQLSTATE), not a validation or permission answer.
          if (/D1_|SQLITE|no such|syntax error|misuse|Wrong number/i.test(String(e?.message)) || (!(e instanceof AppError) && /^[0-9A-Z]{5}$/.test(String(e?.code)))) failures.push(`${name}: ${e.message}`);
        }
      }
      expect(failures).toEqual([]);
    });
  });
}
