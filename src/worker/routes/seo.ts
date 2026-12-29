import { Hono } from "hono";
import { all, first } from "../lib/context";
import { getFile } from "../lib/files";
import { PublicListInput, publicGetProduct, publicListProducts } from "../services/catalog";
import { getSettings } from "../services/settings";
import { richTextToPlain } from "../../shared/richText";
import type { HonoEnv } from "./util";

/**
 * Low-CPU SEO: product and category pages get server-injected <title>, meta description, canonical, Open Graph
 * and JSON-LD via HTMLRewriter on the static SPA shell (no SSR). Plus sitemap.xml/robots.txt.
 */
export const seo = new Hono<HonoEnv>();

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

interface PageHead {
  type: "product" | "website";
  title: string;
  desc: string;
  url: string;
  image?: string;
  jsonLd: unknown;
}

export function headHtml({ type, title, desc, url, image, jsonLd }: PageHead) {
  return `<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="${type}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(url)}">${image ? `<meta property="og:image" content="${esc(image)}">` : ""}
<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>`;
}

/** The SPA shell with this page's head in place of its general title and description. */
function withHead(shell: Response, head: string) {
  const res = new HTMLRewriter()
    .on("title", { element: (el) => { el.remove(); } })
    .on('meta[name="description"]', { element: (el) => { el.remove(); } })
    .on("head", { element: (el) => { el.append(head, { html: true }); } })
    .transform(shell);
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "public, max-age=300");
  return new Response(res.body, { status: 200, headers });
}

/** A category page: breadcrumbs and its first products as structured data. */
export function categoryHead(
  base: string,
  storeName: string,
  category: { name: string; slug: string; description: string | null; parent_name: string | null; parent_slug: string | null },
  products: { slug: string; name: string }[],
): PageHead {
  const url = `${base}/c/${category.slug}`;
  const desc = (richTextToPlain(category.description) || `Buy ${category.name} online at ${storeName}. See prices and stock, and order for home delivery.`).replace(/\s+/g, " ").slice(0, 160);
  const trail = [
    { name: "Home", item: `${base}/` },
    ...(category.parent_slug ? [{ name: category.parent_name, item: `${base}/c/${category.parent_slug}` }] : []),
    { name: category.name, item: url },
  ];
  return {
    type: "website",
    title: `${category.name} | ${storeName}`,
    desc,
    url,
    jsonLd: {
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "BreadcrumbList", itemListElement: trail.map((t, i) => ({ "@type": "ListItem", position: i + 1, ...t })) },
        {
          "@type": "CollectionPage", name: category.name, description: desc, url,
          mainEntity: { "@type": "ItemList", itemListElement: products.map((p, i) => ({ "@type": "ListItem", position: i + 1, name: p.name, url: `${base}/product/${p.slug}` })) },
        },
      ],
    },
  };
}

seo.get("/robots.txt", (c) => {
  const base = c.env.PUBLIC_BASE_URL;
  const body = c.env.ENVIRONMENT === "production"
    ? `User-agent: *\nDisallow: /admin\nDisallow: /api/\nDisallow: /order/\nDisallow: /preferences\nDisallow: /account\nSitemap: ${base}/sitemap.xml\n`
    : "User-agent: *\nDisallow: /\n";
  return c.text(body, 200, { "Cache-Control": "public, max-age=3600" });
});

seo.get("/sitemap.xml", async (c) => {
  const base = c.env.PUBLIC_BASE_URL;
  const s = await getSettings(c.env.DB);
  const medFilter = s.compliance.regulated_sales_approved ? "medicine_class IN ('ordinary','otc','prescription')" : "medicine_class = 'ordinary'";
  const [products, categories] = await Promise.all([
    all<{ slug: string; updated_at: string }>(c.env.DB, `SELECT slug, updated_at FROM products WHERE status = 'published' AND ${medFilter} ORDER BY id LIMIT 45000`),
    all<{ slug: string; updated_at: string }>(c.env.DB, "SELECT slug, updated_at FROM categories WHERE is_active = 1"),
  ]);
  const urls = [
    `<url><loc>${base}/</loc></url>`,
    ...["shipping", "returns", "privacy", "terms", "contact"].map((p) => `<url><loc>${base}/policies/${p}</loc></url>`),
    ...categories.map((x) => `<url><loc>${base}/c/${esc(x.slug)}</loc><lastmod>${x.updated_at.slice(0, 10)}</lastmod></url>`),
    ...products.map((x) => `<url><loc>${base}/product/${esc(x.slug)}</loc><lastmod>${x.updated_at.slice(0, 10)}</lastmod></url>`),
  ];
  return c.body(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("")}</urlset>`, 200, {
    "Content-Type": "application/xml; charset=utf-8",
    "Cache-Control": "public, max-age=3600",
  });
});

// Older product links (/p/<slug>) move to /product/<slug> for good, query string kept.
seo.get("/p/:slug", (c) => {
  const u = new URL(c.req.url);
  return c.redirect(`/product/${encodeURIComponent(c.req.param("slug"))}${u.search}`, 301);
});

seo.get("/product/:slug", async (c) => {
  const shell = await c.env.ASSETS.fetch(new URL("/index.html", c.req.url));
  const product = await publicGetProduct(c.env.DB, c.req.param("slug"));
  if (!product) return new Response(shell.body, { status: 404, headers: shell.headers });
  const s = await getSettings(c.env.DB);
  const base = c.env.PUBLIC_BASE_URL;
  const url = `${base}/product/${product.slug}`;
  const title = `${product.name}${product.brand ? ` by ${product.brand}` : ""} | ${s.store.name}`;
  const desc = (richTextToPlain(product.description) || `${product.name} — buy online with local delivery.`).replace(/\s+/g, " ").slice(0, 160);
  const image = product.images[0]?.url ? new URL(product.images[0].url as string, base).toString() : undefined;
  const offers = product.variants.map((v: any) => ({
    "@type": "Offer",
    sku: v.sku,
    name: v.title,
    price: (v.price_paise / 100).toFixed(2),
    priceCurrency: "INR",
    availability: v.in_stock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
    url,
  }));
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: desc,
    ...(product.brand ? { brand: { "@type": "Brand", name: product.brand } } : {}),
    ...(image ? { image } : {}),
    sku: product.variants[0]?.sku,
    offers,
  };
  return withHead(shell, headHtml({ type: "product", title, desc, url, image, jsonLd }));
});

// Filters and sorting only add a query string, so every variation names the plain category address as canonical.
seo.get("/c/:slug", async (c) => {
  const slug = c.req.param("slug");
  const [shell, category] = await Promise.all([
    c.env.ASSETS.fetch(new URL("/index.html", c.req.url)),
    first<{ name: string; slug: string; description: string | null; parent_name: string | null; parent_slug: string | null }>(
      c.env.DB,
      `SELECT c.name, c.slug, c.description, p.name AS parent_name, p.slug AS parent_slug
       FROM categories c LEFT JOIN categories p ON p.id = c.parent_id AND p.is_active = 1 WHERE c.slug = ? AND c.is_active = 1`,
      slug,
    ),
  ]);
  if (!category) return new Response(shell.body, { status: 404, headers: shell.headers });
  const [s, list] = await Promise.all([getSettings(c.env.DB), publicListProducts(c.env.DB, PublicListInput.parse({ category: slug, limit: 12 }))]);
  return withHead(shell, headHtml(categoryHead(c.env.PUBLIC_BASE_URL, s.store.name, category, list.items as any[])));
});

/** Older product images kept in D1 (stored_files, public area), long-cached at the edge so the database is rarely asked. */
seo.get("/media/*", async (c) => {
  const key = c.req.path.replace(/^\/media\//, "");
  if (!/^products\/\d+\/[\w.-]+$/.test(key)) return c.text("not found", 404);
  const cache = (caches as any).default as Cache;
  const hit = await cache.match(c.req.raw);
  if (hit) return hit;
  const file = await getFile(c.env.DB, "public", key);
  if (!file) return c.text("not found", 404);
  const res = new Response(file.data, { headers: { "Content-Type": file.contentType, "Content-Length": String(file.size), "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
  c.executionCtx.waitUntil(cache.put(c.req.raw, res.clone()));
  return res;
});
