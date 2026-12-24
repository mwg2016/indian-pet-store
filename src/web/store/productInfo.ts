import { rupees } from "../lib/format";
import type { Variant } from "./types";

/* Helpers for the product page: unit prices, description sections and example dates. */

/** "1200" → "1.2 kg", "480" → "480 g". */
export function formatGrams(g: number): string {
  return g >= 1000 ? `${+(g / 1000).toFixed(2)} kg` : `${g} g`;
}

/** Grams stated in a size label such as "1.2 kg", "500 g" or "12 × 80 g"; null when it isn't a plain weight. */
function gramsInTitle(title: string): number | null {
  const t = title.trim().toLowerCase().replace(/,/g, ".");
  const unit = (n: number, u: string) => (u === "kg" ? n * 1000 : n);
  const multi = /^(\d+)\s*[x×]\s*(\d+(?:\.\d+)?)\s*(kg|g|gm|gms)$/.exec(t);
  if (multi) return Math.round(Number(multi[1]) * unit(Number(multi[2]), multi[3]!));
  const single = /^(\d+(?:\.\d+)?)\s*(kg|g|gm|gms)$/.exec(t);
  if (single) return Math.round(unit(Number(single[1]), single[2]!));
  return null;
}

/**
 * Price per kg (or per 100 g for small packs) from the variant's net weight, or per piece from its
 * pack size. Returns null when the size isn't known reliably (no weight, or a size label that
 * disagrees with the stored weight), so we never show a made-up unit price.
 */
export function unitPrice(v: Pick<Variant, "title" | "weight_grams" | "pack_size" | "price_paise">): string | null {
  const g = v.weight_grams ?? 0;
  if (g > 0) {
    const stated = gramsInTitle(v.title);
    if (stated !== null && Math.abs(stated - g) / g > 0.02) return null;
    if (g >= 1000) return `${rupees(Math.round(v.price_paise / (g / 1000) / 100) * 100)} per kg`;
    return `${rupees(Math.round(v.price_paise / (g / 100) / 100) * 100)} per 100 g`;
  }
  if (v.pack_size && v.pack_size > 1) return `${rupees(Math.round(v.price_paise / v.pack_size / 100) * 100)} each`;
  return null;
}

export interface DescriptionParts {
  /** First paragraph, shown under the title. */
  lead: string | null;
  /** Remaining free-text paragraphs. */
  more: string[];
  ingredients: string | null;
  /** Feeding or usage directions, if the description labels them. */
  howTo: { kind: "feed" | "use"; text: string } | null;
  storage: string | null;
}

const SECTION_LABELS: Array<[keyof Pick<DescriptionParts, "ingredients" | "storage"> | "feed" | "use", RegExp]> = [
  ["ingredients", /^(?:ingredients|composition|key ingredients|what'?s in it)\s*[:\-–—]\s*/i],
  ["feed", /^(?:feeding(?: guide| instructions| guidelines)?|how to feed)\s*[:\-–—]\s*/i],
  ["use", /^(?:directions(?: for use)?|how to use|usage|dosage)\s*[:\-–—]\s*/i],
  ["storage", /^(?:storage(?: instructions)?|how to store)\s*[:\-–—]\s*/i],
];

/**
 * Splits a product description into the parts the page shows in different places. Only text the
 * shop wrote is used: a line that starts with "Ingredients:", "Feeding guide:", "Directions:" or
 * "Storage:" starts that section; everything else is the description itself.
 */
export function splitDescription(text: string | null | undefined): DescriptionParts {
  const out: DescriptionParts = { lead: null, more: [], ingredients: null, howTo: null, storage: null };
  if (!text?.trim()) return out;
  const free: string[] = [];
  let current: { key: string; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    const body = current.lines.join("\n").trim();
    if (body) {
      if (current.key === "ingredients") out.ingredients = out.ingredients ? `${out.ingredients}\n${body}` : body;
      else if (current.key === "storage") out.storage = out.storage ? `${out.storage}\n${body}` : body;
      else if (current.key === "feed" || current.key === "use") out.howTo = { kind: out.howTo?.kind ?? current.key, text: out.howTo ? `${out.howTo.text}\n${body}` : body };
    }
    current = null;
  };
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    const hit = SECTION_LABELS.find(([, re]) => re.test(line));
    if (hit) {
      flush();
      current = { key: hit[0], lines: [line.replace(hit[1], "")] };
    } else if (current && line) {
      current.lines.push(line);
    } else {
      flush();
      free.push(raw);
    }
  }
  flush();
  const paras = free
    .join("\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  out.lead = paras[0] ?? null;
  out.more = paras.slice(1);
  return out;
}

export { type DescriptionBlock, descriptionBlocks } from "../../shared/richText";

/** "23 Dec" for today + n days, in India time. */
export function dayMonth(offsetDays: number, from = Date.now()): string {
  return new Date(from + offsetDays * 86_400_000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

/** Whole days from now until an IST calendar date ("2027-11-30"). */
export function daysUntil(date: string): number {
  const ms = new Date(`${date}T00:00:00+05:30`).getTime() - Date.now();
  return Math.ceil(ms / 86_400_000);
}
