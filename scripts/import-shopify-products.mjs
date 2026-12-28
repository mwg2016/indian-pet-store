// Imports a Shopify product export (products_export_1.csv) into the catalogue.
//
//   node scripts/import-shopify-products.mjs <export.csv>                 dry run: prints what would happen
//   node scripts/import-shopify-products.mjs <export.csv> --apply         writes it, in one transaction
//   options: --stock <n>   opening stock per new variant (default 0; the export has no stock column)
//            --report <f>  also write the per-product plan to a JSON file
//            --limit <n>   import at most n products (see "Limit" below); products already in the database stay
//            --check-images  download a 64 px thumbnail of every image (cdn.shopify.com, ~2 min) and drop placeholders:
//                          the store also uploaded an "Animeal · Product Image Not Available" picture once per product,
//                          under that product's own file name, so only its bytes give it away. A picture identical
//                          across products of 5+ different brands is a placeholder (sizes of one product share real ones).
//            --dev-medicine-classes   DEVELOPMENT ONLY: give medicines a placeholder class so they can be sold in a dev
//                          store: "Prescription: Not required" in the export's text → otc, anything else → prescription.
//                          This is not a compliance decision; never use it for a live store.
//
// What it does, per Shopify handle (one product, one variant per row with a price):
//   • Title "Name | 80 g | Adult" → product name "Name", pack "80 g". Vendor → brand. Body HTML → the description
//     as rich text, cleaned by src/shared/richText.ts (the same rules the Worker applies when staff save it).
//     Shopify links are pointed at this store: /products/<handle> → /product/<slug> when that product is imported,
//     /collections/<x>-for-dogs → /c/<category>?pet=dog; a link with nowhere to go keeps its text only.
//   • Category: the export's own "Category Head Name" › "Category Name" metafields become a two-level tree
//     (spelling variants merged). A category that already has the same slug is reused.
//   • Medicine: anything the export files under MEDICINE, or under Google's "Pet Medicine", is imported as
//     medicine_class 'unclassified' and stays a draft: a compliance professional must classify it before it
//     can be published. The script never decides a medicine class itself (except the dev-only flag above).
//   • Published only when Shopify had it published, the price is above ₹0 and it is not a medicine.
//   • GST: the export has no GST rate or HSN code, so the column default (18%) applies and HSN stays empty.
//     Review both before launch.
//   • Images stay on Shopify's CDN (url only, 800 px wide). Shopify's "Product image coming soon"
//     placeholder is skipped (and, with --check-images, the "Image Not Available" one), so those products show
//     the drawn pack instead. A product already here loses Shopify images the export no longer gives it.
//   • A handle that already exists is updated in place: its stock and its own uploaded images are kept.
//   • Limit: with --limit, sellable products with a real photo go first, then sellable ones without a photo,
//     then drafts; inside each group it takes them in turn from every sub-category, so no category is left empty
//     while a big one fills the quota.
//   • Batch expiry comes from "Erp Batch Expiry Date"; 2035 and later is the ERP's "no expiry" placeholder and is dropped.
//
// Reads DATABASE_URL from .dev.vars or the environment and never prints it.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { clientOptions, databaseUrl, describeTarget, maskSecrets } from "./lib/pg-env.mjs";
import { cleanDescription, DESCRIPTION_MAX, isRichText, plainToRichText, sanitizeRichText } from "../src/shared/richText.ts";

const require = createRequire(import.meta.url);
const pg = require("pg");

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && !/^\d+$/.test(a) && !args[args.indexOf(a) - 1]?.startsWith("--"));
const APPLY = args.includes("--apply");
const optValue = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const STOCK = Number(optValue("--stock") ?? 0);
const REPORT = optValue("--report");
const LIMIT = optValue("--limit") === undefined ? null : Number(optValue("--limit"));
const DEV_MED = args.includes("--dev-medicine-classes");
const CHECK_IMAGES = args.includes("--check-images");
if (!file || !Number.isInteger(STOCK) || STOCK < 0 || (LIMIT !== null && !(Number.isInteger(LIMIT) && LIMIT > 0))) {
  console.error("Usage: node scripts/import-shopify-products.mjs <export.csv> [--apply] [--stock N] [--limit N] [--check-images] [--dev-medicine-classes] [--report plan.json]");
  process.exit(2);
}
const ACTOR = "shopify-import";
const NOW = new Date().toISOString();
const TODAY = NOW.slice(0, 10);

// ───────────────────────────── CSV ─────────────────────────────
function parseCsv(text) {
  const rows = [];
  let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  return rows;
}
let text = readFileSync(file, "utf8");
if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
const [header, ...body] = parseCsv(text);
const rows = body.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
const col = (r, name) => {
  const key = header.find((h) => h === name || h.startsWith(`${name} (`));
  return key ? (r[key] ?? "").trim() : "";
};
for (const need of ["Handle", "Title", "Body (HTML)", "Vendor", "Variant SKU", "Variant Price", "Image Src"]) {
  if (!header.includes(need)) { console.error(`Not a Shopify product export: column "${need}" is missing.`); process.exit(2); }
}
const unquote = (s) => s.replace(/^'/, "").trim(); // Shopify prefixes numbers with ' to stop spreadsheets reformatting them

// ───────────────────────────── text helpers ─────────────────────────────
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…", deg: "°", times: "×", reg: "®", trade: "™", copy: "©", bull: "•", middot: "·", frac12: "½", frac14: "¼", micro: "µ", plusmn: "±" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
const inline = (html) => decode(html.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
const sentence = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s);

/** Shopify HTML → the plain text the product page reads (paragraphs, "• " bullets, "Label:" sections). */
function htmlToText(html) {
  if (!html) return "";
  let s = html.replace(/\r\n?/g, "\n");
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<table[\s\S]*?<\/table>/gi, (t) => {
    const lines = [...t.matchAll(/<tr[\s\S]*?<\/tr>/gi)]
      .map((m) => [...m[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => inline(c[1])).filter(Boolean))
      .filter((cells) => cells.length && !(cells.length === 2 && /^detail$/i.test(cells[0]) && /^information$/i.test(cells[1])))
      .map((cells) => (cells.length === 2 ? `${cells[0]}: ${cells[1]}` : cells.join(" | ")));
    return `\n${lines.join("\n")}\n\n`;
  });
  s = s.replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, (_, t) => `\n\n\u0001${inline(t)}\n`);
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, t) => `\n• ${inline(t)}`);
  s = s.replace(/<\/?(ul|ol)[^>]*>/gi, "\n");
  s = s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n\n").replace(/<\/div>/gi, "\n");
  s = decode(s.replace(/<[^>]+>/g, ""));
  // A blank line ends a section on the product page, so none is kept right after a heading or between bullets.
  const out = [];
  let afterHeading = false, pendingBlank = false;
  for (let line of s.split("\n").map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim())) {
    if (line.startsWith("\u0001")) {
      const h = line.slice(1).trim();
      afterHeading = false;
      pendingBlank = false;
      if (!h || /^about\b/i.test(h)) continue; // "About <product>" just repeats the name
      if (out.length) out.push("");
      if (/^(how to use|directions|dosage|usage)\b/i.test(h)) out.push("How to use:");
      else if (/^(feeding|how to feed)\b/i.test(h)) out.push("Feeding guide:");
      else if (/^(ingredients|composition)\b/i.test(h)) out.push("Ingredients:");
      else if (/^(storage|how to store)\b/i.test(h)) out.push("Storage:");
      else out.push(h);
      afterHeading = true;
      continue;
    }
    if (line === "") { if (!afterHeading) pendingBlank = true; continue; }
    const bulletAfterBullet = line.startsWith("• ") && out[out.length - 1]?.startsWith("• ");
    if (pendingBlank && out.length && !bulletAfterBullet) out.push("");
    pendingBlank = false;
    afterHeading = false;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
const clip = (s, max) => {
  if (s.length <= max) return s;
  const cut = s.lastIndexOf("\n\n", max);
  return (cut > max * 0.6 ? s.slice(0, cut) : s.slice(0, max)).trim();
};

const SLUG_MAX = 160;
function slugify(s) {
  const base = s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (base.length <= SLUG_MAX) return base;
  return base.slice(0, SLUG_MAX).replace(/-[^-]*$/, "");
}

/** "ROYAL CANIN" → "Royal Canin", "ABK" stays "ABK", "M-PETS" → "M-Pets". */
function smartCase(s) {
  return s
    .toLowerCase()
    .split(/(\s+|-)/)
    .map((w) => (/^[a-z]{1,3}$/.test(w) && !/[aeiou]/.test(w) && !["ltd", "pvt"].includes(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join("");
}
function brandName(vendor, title) {
  const v = vendor.trim();
  if (!v || /^(unknown|-+|na|n\/a|none)$/i.test(v)) return null;
  const at = title.toLowerCase().indexOf(v.toLowerCase());
  if (at >= 0) {
    const seen = title.slice(at, at + v.length);
    if (seen !== seen.toUpperCase() || v.length <= 4) return seen.slice(0, 80);
  }
  return smartCase(v).slice(0, 80);
}

// ── packs ──
const UNITS = [
  [/^(g|gm|gms|gram|grams|grm)$/i, (n) => `${n} g`],
  [/^(kg|kgs|kilo|kilogram)$/i, (n) => `${n} kg`],
  [/^(ml|mls)$/i, (n) => `${n} ml`],
  [/^(l|ltr|ltrs|litre|liter|litres)$/i, (n) => `${n} litre${n === "1" ? "" : "s"}`],
  [/^(tab|tabs|tablet|tablets)$/i, (n) => `${n} tablet${n === "1" ? "" : "s"}`],
  [/^(cap|caps|capsule|capsules)$/i, (n) => `${n} capsule${n === "1" ? "" : "s"}`],
  [/^(pc|pcs|piece|pieces|nos|no)$/i, (n) => `${n} piece${n === "1" ? "" : "s"}`],
  [/^(vial|vials)$/i, (n) => `${n} vial${n === "1" ? "" : "s"}`],
  [/^(bolus|boluses)$/i, (n) => `${n} bolus${n === "1" ? "" : "es"}`],
  [/^(strip|strips)$/i, (n) => `${n} strip${n === "1" ? "" : "s"}`],
  [/^(sachet|sachets)$/i, (n) => `${n} sachet${n === "1" ? "" : "s"}`],
  [/^(mg)$/i, (n) => `${n} mg`],
];
function prettyPack(raw) {
  const s = unquote(raw ?? "");
  if (!s || /^(-|na|none|title|default title|0+)$/i.test(s)) return null; // "'0" is Shopify's quoted empty number
  const m = /^(\d+(?:\.\d+)?)\s*([a-z]+)$/i.exec(s);
  if (m) for (const [re, fmt] of UNITS) if (re.test(m[2])) return fmt(m[1]);
  return s === s.toUpperCase() ? sentence(s) : s;
}
const looksLikeSize = (p) => /\d/.test(p) || /^(xxs|xs|s|m|l|xl|xxl|xxxl|small|medium|large|extra large|mini|maxi|free size|one size)\b/i.test(p);

// ── categories ──
const HEADS = { FOOD: "Food", TREATS: "Treats", SUPPLIES: "Supplies", SUPPLEMENTS: "Supplements", MEDICINE: "Medicine" };
const SUB_ALIASES = {
  "LEASH COLLARS AND HARNESSES": "Leashes, collars and harnesses",
  "COLLARS AND LEASHES": "Leashes, collars and harnesses",
  "BOWLS AND FEEDERS": "Bowls and feeders",
  "FEEDERS AND BOWLS": "Bowls and feeders",
  "CRATES CARRIERS PENNS": "Crates, carriers and pens",
  "DENTAL CARE MOUTH HYGINE": "Dental care",
  "DENTAL CARE": "Dental care",
  "SOFT TREAT": "Soft treats",
  "SOFT TREATS": "Soft treats",
  "MULTI VITAMIN": "Multivitamins",
  MULTIVITAMIN: "Multivitamins",
  "DEOS FRAGRANCE": "Deodorants and fragrances",
  "POTTY ARTICALS": "Potty and toilet supplies",
  "ANTI BIOTIC": "Antibiotics",
  BEDS: "Beds and bedding",
  BEDDING: "Beds and bedding",
  "BONES AND NATURAL CHEW": "Bones and natural chews",
  "GASTRO INTESTINAL AND DIGESTIVE CARE": "Gastrointestinal and digestive care",
  "JOINT SUPPLEMENT": "Hip and joint supplements",
  "HIP AND JOINT SUPPLEMENTS": "Hip and joint supplements",
  "FEVER AND PAIN": "Fever and pain",
};
const normKey = (s) => s.toUpperCase().replace(/&/g, " AND ").replace(/[/\-]/g, " ").replace(/\s+/g, " ").trim();
function subName(raw, head) {
  const k = normKey(raw);
  if (!k || k === "-" || k === "NA" || k === "NONE") return null;
  if (HEADS[k] === head || k === normKey(head)) return null; // "SUPPLEMENTS" under Supplements: the head itself
  return SUB_ALIASES[k] ?? sentence(k.replace(/\bHYGINE\b/, "HYGIENE")).replace(/\band\b/g, "and");
}
/** A missing head is read from Google's product category, cautiously (anything medicine-like counts as medicine). */
function headFor(r) {
  const h = normKey(col(r, "Category Head Name"));
  if (HEADS[h]) return HEADS[h];
  if (h === "GROOMING AND HYGIENE") return "Supplies";
  const g = col(r, "Product Category");
  if (/Pet Medicine|Flea & Tick|Health & Veterinary|Medical/i.test(g)) return "Medicine";
  if (/Treats/i.test(g)) return "Treats";
  if (/Food/i.test(g)) return "Food";
  if (/Vitamins|Supplements/i.test(g)) return "Supplements";
  return "Supplies";
}
const GOOGLE_SUB = [
  [/Toys/i, "Toys"], [/Collars|Harnesses|Leashes/i, "Leashes, collars and harnesses"], [/Cat Litter/i, "Cat litter"],
  [/Shampoo|Grooming|Combs|Brushes/i, "Grooming"], [/Apparel/i, "Clothing"], [/Bowls|Feeders/i, "Bowls and feeders"],
  [/Oral Care/i, "Dental care"], [/Beds/i, "Beds and bedding"], [/Carriers|Crates/i, "Crates, carriers and pens"],
];

// ── pets ──
function petType(r, title) {
  const g = col(r, "Item Group Name").toUpperCase();
  if (g === "DOG") return "dog";
  if (g === "CAT") return "cat";
  if (/BIRD|BEAK/.test(g)) return "bird";
  if (/FISH|REPTILE/.test(g)) return "fish";
  if (/RABBIT|GUINEA|HAMSTER/.test(g)) return "small_animal";
  const t = title.toLowerCase();
  const dog = /\b(dogs?|pupp(y|ies))\b/.test(t), cat = /\b(cats?|kittens?)\b/.test(t);
  if (dog && !cat) return "dog";
  if (cat && !dog) return "cat";
  const gc = col(r, "Product Category");
  if (/Dog Supplies/.test(gc)) return "dog";
  if (/Cat Supplies/.test(gc)) return "cat";
  return "all";
}

const LIFE_STAGE = { PUPPY: "Puppy / kitten", KITTEN: "Puppy / kitten", JUNIOR: "Puppy / kitten", ADULT: "Adult", SENIOR: "Senior" };
const DROP_TAG = (t) => /^\d+$/.test(t) || t === "enquiry_now" || /^gf-/.test(t) || /gofrugal/.test(t) || t === "new-arrival" || t.length > 40;

// ───────────────────────────── build the plan ─────────────────────────────
const byHandle = new Map();
for (const r of rows) {
  if (!byHandle.has(r.Handle)) byHandle.set(r.Handle, []);
  byHandle.get(r.Handle).push(r);
}
// Shopify's "image coming soon" placeholder: the URL used with that alt text.
const placeholderUrls = new Set(rows.filter((r) => /coming soon/i.test(r["Image Alt Text"])).map((r) => r["Image Src"]));

const warnings = [];
const products = [];
const usedSlugs = new Set();
const usedSkus = new Map(); // sku (lowercase) → handle
for (const [handle, list] of byHandle) {
  const r = list.find((x) => x.Title) ?? list[0];
  const title = r.Title.trim();
  if (!title) { warnings.push(`${handle}: no title, skipped`); continue; }
  const priced = list.filter((x) => x["Variant Price"] !== "");
  if (priced.length !== 1) warnings.push(`${handle}: ${priced.length} priced rows (only the first is used)`);
  const v = priced[0] ?? r;

  const parts = title.split(" | ").map((p) => p.trim()).filter(Boolean);
  const name = (parts[0] ?? title).slice(0, 160);
  const head = headFor(r);
  const regulated = head === "Medicine" || /Pet Medicine/i.test(col(r, "Product Category"));
  let sub = subName(col(r, "Category Name"), head);
  if (!sub && !HEADS[normKey(col(r, "Category Head Name"))]) sub = GOOGLE_SUB.find(([re]) => re.test(col(r, "Product Category")))?.[1] ?? null;

  const price = Math.round(Number(v["Variant Price"] || 0) * 100);
  const compare = Math.round(Number(v["Variant Compare At Price"] || 0) * 100);
  const mrp = Math.max(price, compare);
  const published = col(r, "Published").toLowerCase() === "true" && col(r, "Status").toLowerCase() !== "draft" && col(r, "Status").toLowerCase() !== "archived";

  let slug = slugify(handle) || slugify(name);
  for (let n = 2; usedSlugs.has(slug); n++) slug = `${slugify(handle).slice(0, SLUG_MAX - 4)}-${n}`;
  usedSlugs.add(slug);

  let sku = unquote(v["Variant SKU"]);
  if (!sku || !/^[A-Za-z0-9._-]{1,64}$/.test(sku) || usedSkus.has(sku.toLowerCase())) {
    const code = unquote(col(r, "Item Code"));
    const alt = code && /^[A-Za-z0-9._-]{1,64}$/.test(code) && !usedSkus.has(code.toLowerCase()) ? code : `NOSKU-${createHash("sha1").update(handle).digest("hex").slice(0, 8).toUpperCase()}`;
    if (sku) warnings.push(`${handle}: SKU "${sku}" unusable or repeated, using ${alt}`);
    sku = alt;
  }
  usedSkus.set(sku.toLowerCase(), handle);

  const sizePart = parts.slice(1).find(looksLikeSize);
  const pack = (sizePart ?? prettyPack(col(r, "Pack Name")) ?? prettyPack(v["Option1 Value"]) ?? "Standard").slice(0, 80);
  const expiry = unquote(col(r, "Erp Batch Expiry Date"));

  const body = r["Body (HTML)"] ?? "";
  const text = htmlToText(body); // plain text, for checks such as "Prescription: Not required"
  // The opening "About <product>" heading only repeats the title the page already shows.
  let description = (isRichText(body) ? sanitizeRichText(body) : plainToRichText(body)).replace(/^\s*<h2>\s*About\b[^<]*<\/h2>\s*/i, "");
  const usage = col(r, "Usage"); // the export keeps the maker/marketer address table here
  const makers = htmlToText(usage);
  if (makers && !text.includes(makers.split("\n")[0])) description += `<h3>Maker and seller details</h3>${isRichText(usage) ? sanitizeRichText(usage) : plainToRichText(usage)}`;
  description = cleanDescription(description);
  if (description && description.length > DESCRIPTION_MAX) { warnings.push(`${handle}: description too long, kept as plain text`); description = clip(text, 20000) || null; }

  const content = col(r, "Content Name");
  const ingredients = regulated && content && !/^(-|na|none)$/i.test(content) ? smartCase(content).slice(0, 500) : null;
  const tags = [...new Set(r.Tags.split(",").map((t) => t.trim().toLowerCase()).filter((t) => t && !DROP_TAG(t)))].slice(0, 30);

  const attrs = {};
  const life = LIFE_STAGE[col(r, "Life stage").toUpperCase()];
  if (life) attrs["life-stage"] = life;
  const maker = col(r, "Manufacturer Name");
  if (maker && !/^(unknown( mfr)?|-+|na|none)$/i.test(maker)) attrs["made-by"] = smartCase(maker).slice(0, 200);
  if (sub === "Dry food") attrs["food-type"] = "Dry food";
  else if (sub === "Wet food") attrs["food-type"] = "Wet food";
  else if (head === "Treats") attrs["food-type"] = "Treats";

  const images = [];
  for (const x of [...list].sort((a, b) => Number(a["Image Position"] || 0) - Number(b["Image Position"] || 0))) {
    const src = x["Image Src"];
    if (!src || placeholderUrls.has(src) || /coming soon/i.test(x["Image Alt Text"]) || images.some((i) => i.src === src)) continue;
    let url;
    try { const u = new URL(src); if (u.protocol !== "https:") continue; if (!/\.svg$/i.test(u.pathname)) u.searchParams.set("width", "800"); url = u.toString(); } catch { continue; }
    images.push({ src, url, alt: (x["Image Alt Text"] || name).slice(0, 300) });
  }

  products.push({
    handle, slug, name, brand: brandName(r.Vendor, title), head, sub, pet_type: petType(r, title),
    medicine_class: regulated ? "unclassified" : "ordinary",
    status: published && price > 0 && !regulated ? "published" : "draft",
    why_draft: !published ? "unpublished on Shopify" : price <= 0 ? "price ₹0" : regulated ? "medicine: needs classification" : null,
    description, text, ingredients, tags,
    variant: { sku, title: pack, mrp_paise: mrp, price_paise: price, expiry_date: /^\d{4}-\d{2}-\d{2}$/.test(expiry) && expiry < "2035" ? expiry : null }, // 2039-xx and later: the ERP's "no expiry" placeholder
    images, attrs,
  });
}

// Category tree: each sub goes under the head where most of its products are.
const subVotes = new Map();
for (const p of products) if (p.sub) {
  const m = subVotes.get(p.sub) ?? new Map();
  m.set(p.head, (m.get(p.head) ?? 0) + 1);
  subVotes.set(p.sub, m);
}
const subParent = new Map([...subVotes].map(([s, m]) => [s, [...m].sort((a, b) => b[1] - a[1])[0][0]]));
// A product the export files as a supplement or supply but in a sub-category that is mostly medicine
// (antibiotics, homoeopathic, wound care…) is not called ordinary here: it waits for a compliance decision.
// A treat or food in such a sub-category stays ordinary and sits under its own head instead.
for (const p of products) {
  if (!p.sub || p.medicine_class !== "ordinary" || subParent.get(p.sub) !== "Medicine") continue;
  if (p.head === "Supplements" || p.head === "Supplies") {
    p.medicine_class = "unclassified";
    if (p.status === "published") { p.status = "draft"; p.why_draft = "medicine-like category: needs classification"; }
  } else p.sub = null;
}
// --check-images: find placeholder pictures by their bytes (see the header).
if (CHECK_IMAGES) {
  const jobs = products.flatMap((p) => p.images.map((im) => ({ p, im })));
  const hashOf = new Map(); let next = 0, failed = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const { im } = jobs[next++];
      const u = new URL(im.src); u.searchParams.set("width", "64");
      try {
        const r = await fetch(u, { signal: AbortSignal.timeout(20000) });
        if (r.ok) hashOf.set(im.src, createHash("sha1").update(Buffer.from(await r.arrayBuffer())).digest("hex")); else failed++;
      } catch { failed++; }
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  const brandsOf = new Map();
  for (const { p, im } of jobs) {
    const h = hashOf.get(im.src); if (!h) continue;
    if (!brandsOf.has(h)) brandsOf.set(h, new Set());
    brandsOf.get(h).add((p.brand ?? p.name.split(" ").slice(0, 2).join(" ")).toLowerCase());
  }
  const placeholder = new Set([...brandsOf].filter(([, b]) => b.size >= 5).map(([h]) => h));
  let dropped = 0;
  for (const p of products) { const n = p.images.length; p.images = p.images.filter((im) => !placeholder.has(hashOf.get(im.src))); dropped += n - p.images.length; }
  console.log(`Image check: ${hashOf.size} pictures read, ${failed} could not be fetched (kept), ${placeholder.size} placeholder pictures, ${dropped} images dropped`);
}

// Dev only: placeholder classes, so medicines can be published in a development store.
const MED_DRAFT = new Set(["medicine: needs classification", "medicine-like category: needs classification"]);
if (DEV_MED) {
  console.log("WARNING --dev-medicine-classes: medicines get PLACEHOLDER classes (otc/prescription) for development. Not for a live store.");
  for (const p of products) if (p.medicine_class === "unclassified") {
    p.medicine_class = /Prescription:\s*Not required/i.test(p.text ?? "") ? "otc" : "prescription";
    if (MED_DRAFT.has(p.why_draft)) { p.status = "published"; p.why_draft = null; }
  }
}

// --limit: keep the most useful products (see the header), taking them in turn from every sub-category.
const inFile = products.length;
if (LIMIT !== null && products.length > LIMIT) {
  const tier = (p) => (p.status === "published" ? 0 : 2) + (p.images.length ? 0 : 1);
  const picked = [];
  for (let t = 0; t <= 3 && picked.length < LIMIT; t++) {
    const groups = new Map();
    for (const p of products) if (tier(p) === t) { const k = p.sub ?? p.head; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
    const queues = [...groups.values()];
    for (let i = 0; picked.length < LIMIT && queues.some((q) => i < q.length); i++)
      for (const q of queues) if (i < q.length && picked.length < LIMIT) picked.push(q[i]);
  }
  products.splice(0, products.length, ...picked);
  const used = new Set(products.map((p) => p.sub).filter(Boolean));
  for (const sub of [...subParent.keys()]) if (!used.has(sub)) subParent.delete(sub);
}
// Shopify links inside descriptions → this store (see the header). Runs on the products being imported.
{
  const slugOf = new Map(products.map((p) => [p.handle, p.slug]));
  const word = (w) => w.replace(/e?s$/, "");
  const norm = (s) => s.toLowerCase().split("-").filter((w) => w && w !== "and" && w !== "for").map(word).join("-");
  const catByNorm = new Map();
  for (const head of new Set(products.map((p) => p.head))) catByNorm.set(norm(slugify(head)), slugify(head));
  for (const sub of subParent.keys()) catByNorm.set(norm(slugify(sub)), slugify(sub));
  const PET = { dog: "dog", dogs: "dog", cat: "cat", cats: "cat", bird: "bird", birds: "bird", fish: "fish" };
  const local = (href) => {
    const path = href.replace(/^https?:\/\/(?:www\.)?animeal\.in/i, "").split(/[?#]/)[0].replace(/\/+$/, "");
    let m = /^\/products\/([\w-]+)$/.exec(path);
    if (m) return slugOf.has(m[1]) ? `/product/${slugOf.get(m[1])}` : null;
    m = /^\/collections\/([\w-]+)$/.exec(path);
    if (!m) return null;
    if (PET[m[1]]) return `/shop?pet=${PET[m[1]]}`;
    const forPet = /^(.+)-for-(dogs?|cats?|birds?|fish)$/.exec(m[1]);
    const cat = catByNorm.get(norm(forPet ? forPet[1] : m[1]));
    if (forPet) return cat ? `/c/${cat}?pet=${PET[forPet[2]]}` : `/shop?pet=${PET[forPet[2]]}`;
    return cat ? `/c/${cat}` : null;
  };
  let moved = 0, dropped = 0;
  for (const p of products) {
    if (!p.description || !isRichText(p.description)) continue;
    p.description = p.description.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (all, attrs, inner) => {
      const href = (/\bhref="([^"]*)"/i.exec(attrs)?.[1] ?? "").replace(/&amp;/g, "&");
      const external = /^(?:https?:|mailto:|tel:)/i.test(href) && !/^https?:\/\/(?:www\.)?animeal\.in\b/i.test(href);
      if (external) return all;
      const to = href ? local(href) : null;
      if (!to) { dropped++; return inner; }
      moved++;
      return all.replace(/\bhref="[^"]*"/i, `href="${to.replace(/&/g, "&amp;")}"`);
    });
  }
  console.log(`Description links: ${moved} pointed at this store, ${dropped} removed (no matching page; their text stays)`);
}
const subCount = new Map(); for (const p of products) if (p.sub) subCount.set(p.sub, (subCount.get(p.sub) ?? 0) + 1);

// ───────────────────────────── report ─────────────────────────────
const count = (f) => { const m = new Map(); for (const p of products) { const k = f(p); m.set(k, (m.get(k) ?? 0) + 1); } return [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}=${n}`).join(", "); };
console.log(`File: ${inFile} products from ${rows.length} rows${products.length < inFile ? `; --limit keeps ${products.length}` : ""}`);
console.log(`Status: ${count((p) => p.status)}  |  drafts because: ${count((p) => p.why_draft ?? "-")}`);
console.log(`Medicine class: ${count((p) => p.medicine_class)}`);
console.log(`Pets: ${count((p) => p.pet_type)}`);
console.log(`Heads: ${count((p) => p.head)}`);
console.log(`Sub-categories: ${subParent.size}`);
console.log(`Images: ${products.reduce((n, p) => n + p.images.length, 0)} on ${products.filter((p) => p.images.length).length} products; ${products.filter((p) => !p.images.length).length} without (placeholder skipped)`);
console.log(`Expired batch dates (< ${TODAY}): ${products.filter((p) => p.variant.expiry_date && p.variant.expiry_date < TODAY).length}`);
console.log(`Generated SKUs: ${products.filter((p) => p.variant.sku.startsWith("NOSKU-")).length}`);
if (warnings.length) console.log(`Warnings (${warnings.length}):\n  ${warnings.slice(0, 15).join("\n  ")}${warnings.length > 15 ? "\n  …" : ""}`);
if (REPORT) writeFileSync(REPORT, JSON.stringify({ subParent: Object.fromEntries(subParent), products }, null, 1));

// ───────────────────────────── database ─────────────────────────────
const url = databaseUrl();
const db = new pg.Client({ ...clientOptions(url), query_timeout: 180000 });
await db.connect();
console.log(`\nTarget: ${describeTarget(url)}${APPLY ? "" : "  (dry run: nothing is written)"}`);

async function insertMany(table, cols, list, returning) {
  const out = [];
  const size = Math.max(1, Math.floor(30000 / cols.length));
  for (let i = 0; i < list.length; i += size) {
    const params = [];
    const values = list.slice(i, i + size).map((row) => `(${cols.map((c) => { params.push(row[c] ?? null); return `$${params.length}`; }).join(",")})`);
    const res = await db.query(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${values.join(",")}${returning ? ` RETURNING ${returning}` : ""}`, params);
    out.push(...res.rows);
  }
  return out;
}

try {
  const existingProducts = new Map((await db.query("SELECT id, slug FROM products")).rows.map((x) => [x.slug, Number(x.id)]));
  // Every size already in the catalogue (products.variants): lower-case SKU → its product and id.
  const existingSkus = new Map((await db.query("SELECT p.id AS product_id, (e->>'id')::bigint AS id, e->>'sku' AS sku FROM products p, jsonb_array_elements(p.variants) AS e")).rows
    .map((x) => [x.sku.toLowerCase(), { product_id: Number(x.product_id), id: Number(x.id) }]));
  const cats = new Map((await db.query("SELECT id, slug FROM categories")).rows.map((x) => [x.slug, Number(x.id)]));
  const attrIds = new Map((await db.query("SELECT id, slug FROM attributes")).rows.map((x) => [x.slug, Number(x.id)]));
  const updates = products.filter((p) => existingProducts.has(p.slug));
  const creates = products.filter((p) => !existingProducts.has(p.slug));
  const clash = creates.filter((p) => existingSkus.has(p.variant.sku.toLowerCase()));
  for (const p of clash) p.variant.sku = `${p.variant.sku}-S`.slice(0, 64);
  const headSlugs = Object.values(HEADS).map(slugify), subSlugs = [...subParent.keys()].map(slugify);
  console.log(`Products: ${creates.length} new, ${updates.length} already here (updated in place: ${updates.map((p) => p.slug).slice(0, 5).join(", ")}${updates.length > 5 ? "…" : ""})`);
  if (clash.length) console.log(`SKUs already used by another product, suffixed -S: ${clash.length}`);
  console.log(`Categories: ${headSlugs.length} heads + ${subSlugs.length} subs; reusing existing slugs: ${[...headSlugs, ...subSlugs].filter((s) => cats.has(s)).join(", ") || "none"}`);
  if (!APPLY) { console.log("\nDry run only. Re-run with --apply to write."); process.exit(0); }

  await db.query("BEGIN");
  // Categories: heads, then subs (upsert by slug, so a re-run or an old category with the same slug is reused).
  const catId = new Map();
  const upsertCat = async (name, slug, parentId, sort) => {
    const r = await db.query(
      `INSERT INTO categories (name, slug, parent_id, sort_order, is_active, created_at, updated_at) VALUES ($1,$2,$3,$4,1,$5,$5)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, parent_id = EXCLUDED.parent_id, sort_order = EXCLUDED.sort_order, is_active = 1, updated_at = EXCLUDED.updated_at
       RETURNING id`, [name, slug, parentId, sort, NOW]);
    return Number(r.rows[0].id);
  };
  let sort = 10;
  for (const head of Object.values(HEADS)) { catId.set(head, await upsertCat(head, slugify(head), null, sort)); sort += 10; }
  const subsByCount = [...subParent].sort((a, b) => (subCount.get(b[0]) ?? 0) - (subCount.get(a[0]) ?? 0));
  for (const [i, [sub, head]] of subsByCount.entries()) catId.set(`${head}›${sub}`, await upsertCat(sub, slugify(sub), catId.get(head), i + 1));
  const categoryOf = (p) => (p.sub ? catId.get(`${subParent.get(p.sub)}›${p.sub}`) : catId.get(p.head));

  // Sizes and photos live inside the product row (products.variants / products.images, JSON arrays). Their ids
  // are taken from the sequences up front so the rows can carry them. The products trigger checks the SKUs and
  // fills min_price_paise / in_stock / primary_image_url / search_text.
  const takeIds = async (seq, n) =>
    n ? (await db.query(`SELECT nextval('${seq}') AS id FROM generate_series(1, $1::int)`, [n])).rows.map((x) => Number(x.id)) : [];
  const shopifyImage = (im, id, sort) => ({ id, url: im.url, alt: im.alt ?? null, label: null, file_key: null, sort_order: sort, created_at: NOW });

  // New products, each with its one size and its photos.
  const vids = await takeIds("variant_id_seq", creates.length);
  const imageIds = await takeIds("product_image_id_seq", creates.reduce((n, p) => n + p.images.length, 0));
  const vid = new Map(creates.map((p, i) => [p.slug, vids[i]]));
  let imageCount = imageIds.length;
  const productRows = creates.map((p) => ({
    slug: p.slug, name: p.name, brand: p.brand, category_id: categoryOf(p), pet_type: p.pet_type, description: p.description,
    tags: JSON.stringify(p.tags), status: p.status, medicine_class: p.medicine_class, ingredients: p.ingredients,
    created_at: NOW, updated_at: NOW, published_at: p.status === "published" ? NOW : null,
    variants: JSON.stringify([{
      id: vid.get(p.slug), sku: p.variant.sku, barcode: null, title: p.variant.title, weight_grams: null, pack_size: null,
      mrp_paise: p.variant.mrp_paise, price_paise: p.variant.price_paise, stock_on_hand: STOCK, stock_reserved: 0, low_stock_threshold: 5,
      is_active: 1, sort_order: 0, expiry_date: p.variant.expiry_date ?? null, created_at: NOW, updated_at: NOW,
    }]),
    images: JSON.stringify(p.images.map((im, s) => shopifyImage(im, imageIds.shift(), s))),
  }));
  const made = await insertMany("products", Object.keys(productRows[0] ?? { slug: 0 }), productRows, "id, slug");
  const pid = new Map(made.map((x) => [x.slug, Number(x.id)]));
  if (STOCK > 0) {
    const note = "Opening stock (placeholder: the Shopify export has no stock column)";
    await insertMany("inventory_movements", ["variant_id", "delta_on_hand", "reason", "note", "actor", "created_at"],
      creates.map((p) => ({ variant_id: vid.get(p.slug), delta_on_hand: STOCK, reason: "receive", note, actor: ACTOR, created_at: NOW })));
    await insertMany("inventory_batches", ["variant_id", "batch_no", "expiry_date", "quantity", "received_at", "notes"],
      creates.filter((p) => p.variant.expiry_date).map((p) => ({ variant_id: vid.get(p.slug), batch_no: "SHOPIFY-ERP", expiry_date: p.variant.expiry_date, quantity: STOCK, received_at: NOW, notes: "Expiry from the Shopify export (Erp Batch Expiry Date)" })));
  }

  // Products that were already here: refresh what the export describes; keep stock and their own photos.
  for (const p of updates) {
    const id = existingProducts.get(p.slug);
    await db.query(
      `UPDATE products SET name=$1, brand=$2, category_id=$3, pet_type=$4, description=$5, tags=$6, medicine_class=$7, ingredients=$8,
              status = CASE WHEN $9 = 'draft' THEN 'draft' ELSE status END, updated_at=$10 WHERE id=$11`,
      [p.name, p.brand, categoryOf(p), p.pet_type, p.description, JSON.stringify(p.tags), p.medicine_class, p.ingredients, p.status, NOW, id]);
    const same = existingSkus.get(p.variant.sku.toLowerCase());
    if (same?.product_id === id) {
      await db.query(
        `UPDATE products SET variants = variant_patch(variants, $1::bigint,
           jsonb_build_object('title', $2::text, 'mrp_paise', $3::bigint, 'price_paise', $4::bigint, 'updated_at', $5::text)) WHERE id = $6`,
        [same.id, p.variant.title, p.variant.mrp_paise, p.variant.price_paise, NOW, id]);
    }
    pid.set(p.slug, id);
  }

  // Their photos: drop Shopify CDN links the export no longer gives them (their own uploads stay), then add
  // the links they do not have yet, after their own.
  const current = new Map((await db.query("SELECT id, images FROM products WHERE id = ANY($1::bigint[])", [updates.map((p) => pid.get(p.slug))])).rows
    .map((x) => [Number(x.id), x.images]));
  let removed = 0;
  const plans = updates.map((p) => {
    const id = pid.get(p.slug), cur = current.get(id) ?? [], wanted = new Set(p.images.map((im) => im.url));
    const keep = cur.filter((im) => im.file_key || !String(im.url).startsWith("https://cdn.shopify.com/") || wanted.has(im.url));
    removed += cur.length - keep.length;
    const have = new Set(keep.map((im) => im.url));
    return { id, keep, add: p.images.filter((im) => !have.has(im.url)), changed: keep.length !== cur.length };
  });
  const moreIds = await takeIds("product_image_id_seq", plans.reduce((n, x) => n + x.add.length, 0));
  imageCount += moreIds.length;
  const newImages = plans.filter((x) => x.changed || x.add.length).map(({ id, keep, add }) => {
    let s = keep.reduce((m, im) => Math.max(m, Number(im.sort_order) + 1), 0);
    return { id, images: [...keep, ...add.map((im) => shopifyImage(im, moreIds.shift(), s++))] };
  });
  if (newImages.length) {
    await db.query("UPDATE products p SET images = k.images FROM jsonb_to_recordset($1::jsonb) AS k(id bigint, images jsonb) WHERE p.id = k.id", [JSON.stringify(newImages)]);
  }
  if (removed) console.log(`Removed ${removed} Shopify images that the export no longer has`);

  // Specs (only values the attribute allows).
  const allowed = new Map();
  for (const x of (await db.query("SELECT a.slug, o.value FROM attributes a JOIN attribute_options o ON o.attribute_id = a.id")).rows) {
    if (!allowed.has(x.slug)) allowed.set(x.slug, new Set());
    allowed.get(x.slug).add(x.value);
  }
  const attrRows = [];
  for (const p of products) for (const [slug, value] of Object.entries(p.attrs)) {
    const aid = attrIds.get(slug);
    if (!aid || (allowed.has(slug) && !allowed.get(slug).has(value))) continue;
    attrRows.push({ product_id: pid.get(p.slug), attribute_id: aid, value });
  }
  if (attrRows.length) {
    const params = [];
    for (let i = 0; i < attrRows.length; i += 5000) {
      const chunk = attrRows.slice(i, i + 5000); params.length = 0;
      const values = chunk.map((x) => { params.push(x.product_id, x.attribute_id, x.value); return `($${params.length - 2},$${params.length - 1},$${params.length})`; });
      await db.query(`INSERT INTO product_attribute_values (product_id, attribute_id, value) VALUES ${values.join(",")} ON CONFLICT (product_id, attribute_id) DO UPDATE SET value = EXCLUDED.value`, params);
    }
  }

  await db.query(
    `INSERT INTO audit_logs (actor_type, actor_label, source, action, resource_type, resource_id, after_json, outcome, detail, created_at)
     VALUES ('system', $1, 'script', 'product.import', 'product', NULL, $2, 'success', $3, $4)`,
    [ACTOR, JSON.stringify({ file: file.split(/[\\/]/).pop(), created: creates.length, updated: updates.length, images: imageCount, opening_stock: STOCK, dev_medicine_classes: DEV_MED }),
      `Shopify CSV import. GST left at the 18% default and HSN empty (not in the export); ${DEV_MED ? "DEV ONLY: medicines given placeholder classes (otc/prescription), not a compliance decision." : "medicines imported unclassified as drafts."}`, NOW]);
  await db.query("COMMIT");
  console.log(`\nDone: ${creates.length} created, ${updates.length} updated, ${imageCount} images, ${attrRows.length} spec values.`);
} catch (e) {
  await db.query("ROLLBACK").catch(() => {});
  console.error("Import failed, nothing was written:", maskSecrets(e.message, url));
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
