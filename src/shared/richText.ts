/**
 * Product descriptions: rich text (HTML from the admin editor or a Shopify import) or older plain text.
 *
 * Every description is cleaned by `cleanDescription` before it is stored, and again by the storefront
 * before it is shown: only the tags below survive, styles are limited to colour, alignment and table
 * widths, links and images must be http(s) or this site's /media/ files, and the only frames allowed
 * are YouTube embeds. Used by the Worker, the admin, the storefront and scripts/import-shopify-products.mjs.
 */
import * as xssModule from "xss";

// xss is CommonJS. Its full exports object is the default import (Node's ESM loader finds only some of
// them as named exports); bundlers give the same object, so use it whenever it is there.
type XssModule = typeof xssModule;
const ns = xssModule as XssModule & { default?: XssModule };
const xssLib: XssModule = typeof ns.default?.FilterXSS === "function" ? ns.default : ns;
const { FilterXSS, safeAttrValue: defaultSafeAttrValue } = xssLib;

export const DESCRIPTION_MAX = 100_000;

const YOUTUBE = /^https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\/[\w-]{6,20}(?:\?[\w=&;.%-]*)?$/;
const IMAGE_SRC = /^(?:https:\/\/|\/media\/)/i;
const LINK_HREF = /^(?:https?:\/\/|mailto:|tel:|\/(?!\/)|#)/i;

const TAGS: Record<string, string[]> = {
  p: ["style"], br: [], hr: [], div: ["style", "data-youtube-video"], span: ["style"],
  h2: ["style"], h3: ["style"], h4: ["style"],
  strong: [], b: [], em: [], i: [], u: [], s: [], sub: [], sup: [], code: [], pre: [], blockquote: ["style"],
  ul: [], ol: ["start"], li: ["style"],
  a: ["href", "title", "target"],
  img: ["src", "alt", "title", "width", "height"],
  iframe: ["src", "width", "height", "title", "allow", "allowfullscreen", "frameborder"],
  table: ["style"], caption: [], colgroup: [], col: ["style", "span"], thead: [], tbody: [], tfoot: [], tr: [],
  th: ["colspan", "rowspan", "style"], td: ["colspan", "rowspan", "style"],
};
const SIZE = /^\d{1,4}(?:\.\d+)?(?:px|%|em|rem)$/;
const CSS = {
  color: /^(?:#[0-9a-f]{3,8}|rgba?\(\s*[\d.%\s,]+\)|[a-z]{3,20})$/i,
  "text-align": /^(?:left|right|center|justify)$/,
  width: SIZE,
  "min-width": SIZE,
};
const RENAME: Record<string, string> = { h1: "h2", h5: "h4", h6: "h4" };

function srcOf(html: string): string {
  const m = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(html);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").replace(/&amp;/g, "&").trim();
}

const filter = new FilterXSS({
  whiteList: TAGS,
  stripIgnoreTag: true,
  stripIgnoreTagBody: ["script", "style", "noscript", "template", "object", "embed", "svg", "math"],
  allowCommentTag: false,
  css: { whiteList: CSS },
  onTag(tag, html, options) {
    const t = tag.toLowerCase();
    if (RENAME[t]) return options.isClosing ? `</${RENAME[t]}>` : `<${RENAME[t]}>`;
    // A frame or image whose address is not allowed is dropped whole, not left behind empty.
    if (!options.isClosing && t === "iframe" && !YOUTUBE.test(srcOf(html))) return "";
    if (!options.isClosing && t === "img" && !IMAGE_SRC.test(srcOf(html))) return "";
    return undefined;
  },
  safeAttrValue(tag, name, value, cssFilter) {
    const v = defaultSafeAttrValue(tag, name, value, cssFilter);
    if (name === "href") return LINK_HREF.test(v) ? v : "";
    if (name === "target") return v === "_blank" ? v : "";
    if (name === "src") return tag === "iframe" ? (YOUTUBE.test(v.replace(/&amp;/g, "&")) ? v : "") : IMAGE_SRC.test(v) ? v : "";
    if ((name === "width" || name === "height") && !/^\d{1,4}$/.test(v)) return "";
    return v;
  },
});

/** True when the text is HTML (has real tags), false for older plain-text descriptions. */
export function isRichText(s: string | null | undefined): boolean {
  return !!s && /<\/?(?:p|h[1-6]|ul|ol|li|table|tr|td|th|div|br|strong|em|b|i|u|span|a|img|blockquote|iframe)\b[^>]*>/i.test(s);
}

/** Keeps only the allowed tags, attributes and styles. Links get rel="noopener noreferrer nofollow". */
export function sanitizeRichText(html: string): string {
  return filter
    .process(html)
    .replace(/<a\s/gi, '<a rel="noopener noreferrer nofollow" ')
    .replace(/(?:<p>\s*(?:<br\s*\/?>)?\s*<\/p>\s*)+$/i, "")
    .trim();
}

/** What gets stored: cleaned HTML, or plain text as it was; null when there is nothing. */
export function cleanDescription(s: string | null | undefined): string | null {
  if (s == null) return null;
  const out = isRichText(s) ? sanitizeRichText(s) : s.trim();
  if (!out) return null;
  // Only empty paragraphs left (no text, picture or video): nothing to store.
  if (isRichText(out) && !richTextToPlain(out) && !/<(?:img|iframe)\b/i.test(out)) return null;
  return out;
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
    }
    return ENTITY[e.toLowerCase()] ?? all;
  });
}

/** Plain text of a description (for meta tags, search snippets and section lookups). */
export function richTextToPlain(s: string | null | undefined): string {
  if (!s) return "";
  if (!isRichText(s)) return s.trim();
  return decodeEntities(
    s
      .replace(/<(?:script|style)\b[\s\S]*?<\/(?:script|style)>/gi, "")
      .replace(/<li\b[^>]*>/gi, "• ")
      .replace(/<\/t[hd]>\s*<t[hd]\b[^>]*>/gi, ": ")
      .replace(/<(?:br|hr)\b[^>]*>|<\/(?:p|h[1-6]|li|tr|div|blockquote|table|ul|ol|pre)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface DescriptionBlock {
  heading: boolean;
  text: string;
}

/**
 * A plain-text description as headings and paragraphs. A short line with text right under it that
 * doesn't read like a sentence or a "Key: value" pair ("Who is this for?", "How to use:",
 * "Product information") is a heading; a blank line ends a paragraph.
 */
export function descriptionBlocks(text: string | null | undefined): DescriptionBlock[] {
  const lines = (text ?? "").replace(/\r\n/g, "\n").split("\n").map((l) => l.trim());
  const out: DescriptionBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ heading: false, text: para.join("\n") });
    para = [];
  };
  lines.forEach((line, i) => {
    if (!line) return flush();
    const next = lines[i + 1] ?? "";
    const heading =
      !!next && line.length <= 60 && !/^[•\-*–]/.test(line) && !/[.,;!]$/.test(line) && (!/:\s+\S/.test(line) || /[?:]$/.test(line));
    if (heading) {
      flush();
      out.push({ heading: true, text: line.replace(/\s*:$/, "") });
    } else para.push(line);
  });
  flush();
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Older plain text as editor HTML: headings, bullet lists and paragraphs. */
export function plainToRichText(text: string | null | undefined): string {
  if (!text?.trim()) return "";
  if (isRichText(text)) return text;
  const html: string[] = [];
  for (const b of descriptionBlocks(text)) {
    if (b.heading) {
      html.push(`<h3>${esc(b.text)}</h3>`);
      continue;
    }
    let list: string[] = [];
    let para: string[] = [];
    const flushList = () => {
      if (list.length) html.push(`<ul>${list.map((l) => `<li><p>${esc(l)}</p></li>`).join("")}</ul>`);
      list = [];
    };
    const flushPara = () => {
      if (para.length) html.push(`<p>${para.map(esc).join("<br>")}</p>`);
      para = [];
    };
    for (const line of b.text.split("\n")) {
      const bullet = /^[•\-*–]\s+(.*)$/.exec(line);
      if (bullet) {
        flushPara();
        list.push(bullet[1]);
      } else {
        flushList();
        para.push(line);
      }
    }
    flushPara();
    flushList();
  }
  return html.join("");
}
