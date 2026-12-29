/**
 * Which GST applies to an order, from the seller's and the buyer's state: CGST + SGST (or UTGST in a union territory
 * without its own legislature) when both are the same, IGST when they differ. The format still needs the store's
 * accountant's approval (docs/COMPLIANCE.md).
 */
const CODES: Record<string, string> = {
  "jammu and kashmir": "01", "himachal pradesh": "02", punjab: "03", chandigarh: "04", uttarakhand: "05", haryana: "06",
  delhi: "07", rajasthan: "08", "uttar pradesh": "09", bihar: "10", sikkim: "11", "arunachal pradesh": "12", nagaland: "13",
  manipur: "14", mizoram: "15", tripura: "16", meghalaya: "17", assam: "18", "west bengal": "19", jharkhand: "20",
  odisha: "21", chhattisgarh: "22", "madhya pradesh": "23", gujarat: "24", "dadra and nagar haveli and daman and diu": "26",
  maharashtra: "27", karnataka: "29", goa: "30", lakshadweep: "31", kerala: "32", "tamil nadu": "33", puducherry: "34",
  "andaman and nicobar islands": "35", telangana: "36", "andhra pradesh": "37", ladakh: "38",
  // Other spellings customers and staff use.
  "new delhi": "07", "nct of delhi": "07", "delhi ncr": "07", orissa: "21", pondicherry: "34", uttaranchal: "05",
  "andaman and nicobar": "35", "daman and diu": "26", "dadra and nagar haveli": "26",
};
const KNOWN = new Set(Object.values(CODES));
/** Union territories without a legislature: UTGST takes the place of SGST. */
const UTGST = new Set(["04", "26", "31", "35", "38"]);

/** GST state code of a state name, or null when it isn't recognised. */
export function stateCode(name: string | null | undefined): string | null {
  const key = (name ?? "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z]+/g, " ").trim();
  return Object.hasOwn(CODES, key) ? CODES[key] : null;
}

/** The first two digits of a GSTIN are its state code. */
export function gstinStateCode(gstin: string | null | undefined): string | null {
  const g = (gstin ?? "").trim();
  return /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]{3}$/i.test(g) && KNOWN.has(g.slice(0, 2)) ? g.slice(0, 2) : null;
}

export type GstSplit = { kind: "intra"; local: "SGST" | "UTGST" } | { kind: "inter" };

/** null when either state is unknown: the invoice then shows GST as one amount instead of guessing. */
export function gstSplit(seller: { gstin?: string | null; state?: string | null }, buyerState: string | null | undefined, pickup: boolean): GstSplit | null {
  const from = gstinStateCode(seller.gstin) ?? stateCode(seller.state);
  const to = pickup ? from : stateCode(buyerState);
  if (!from || !to) return null;
  return from === to ? { kind: "intra", local: UTGST.has(to) ? "UTGST" : "SGST" } : { kind: "inter" };
}
