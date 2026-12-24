/**
 * Product photos live in one public GitHub repository. The fixed part of their links is kept here, in code:
 *
 *   https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/  6345/my1mb7ts-ega3gt.webp
 *   └──────────────────────── PHOTO_BASE_URL (code) ──────────────────────┘  └─── stored in the database ──┘
 *
 * The database stores only the part after PHOTO_BASE_URL: products.images[].url, products.primary_image_url and
 * the <img src> of pictures in product descriptions. The Worker adds the base whenever it sends a link out, so
 * the storefront, admin and MCP clients always get full links. Links from elsewhere (https://cdn.shopify.com/…,
 * /media/…) are stored whole and pass through unchanged.
 *
 * Changing the repository or branch here moves every stored photo with it: copy the repository's files to the
 * new place first.
 */
export const PHOTO_REPO = { owner: "mwg2016", repo: "pet-store-images", branch: "main", folder: "products" } as const;

export const PHOTO_BASE_URL = `https://raw.githubusercontent.com/${PHOTO_REPO.owner}/${PHOTO_REPO.repo}/${PHOTO_REPO.branch}/${PHOTO_REPO.folder}/`;

/** A full link or a site path (https:, data:, /media/…), as opposed to a stored photo name like "6345/x.webp". */
const WHOLE = /^(?:[a-z][a-z0-9+.-]*:|\/)/i;

/** True for a stored GitHub photo name ("6345/x.webp"). */
export const isPhotoKey = (v: string | null | undefined): v is string => !!v && !WHOLE.test(v);

/** Stored value → the link to show. */
export function photoUrl<T extends string | null | undefined>(stored: T): T | string {
  return isPhotoKey(stored) ? PHOTO_BASE_URL + stored : stored;
}

/** Link → the value to store: a GitHub photo link loses its fixed part, any other link stays whole. */
export function photoKey(url: string): string {
  return url.startsWith(PHOTO_BASE_URL) ? url.slice(PHOTO_BASE_URL.length) : url;
}

/** Path inside the repository of a stored photo name: "products/6345/x.webp". */
export const photoRepoPath = (key: string) => `${PHOTO_REPO.folder}/${key}`;

const IMG_SRC = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']*)\2/gi;

/** Description HTML as stored → as sent out: each stored <img src> gets the fixed part back. */
export function expandPhotoLinks<T extends string | null | undefined>(html: T): T {
  if (!html || !/<img\b/i.test(html)) return html;
  return html.replace(IMG_SRC, (all, head: string, q: string, src: string) => (isPhotoKey(src) ? `${head}${q}${PHOTO_BASE_URL}${src}${q}` : all)) as T;
}

/** Description HTML as received → as stored: GitHub photo links in <img src> lose their fixed part. */
export function shortenPhotoLinks<T extends string | null | undefined>(html: T): T {
  if (!html || !html.includes(PHOTO_BASE_URL)) return html;
  return html.replace(IMG_SRC, (all, head: string, q: string, src: string) => (src.startsWith(PHOTO_BASE_URL) ? `${head}${q}${src.slice(PHOTO_BASE_URL.length)}${q}` : all)) as T;
}
