/**
 * The "House, street and area" line at checkout, checked against the rest of the address. A browser's autofill
 * can paste a whole saved address into it (seen: "20 Cooper Square, New York, NY 10003, USA" next to an Indian
 * PIN code), and the parcel would then go nowhere. Used by the checkout form and again by the server.
 */
const PIN_IN_TEXT = /(?<![\d-])[1-9]\d{5}(?![\d-])/g;
const FOREIGN = /\b(?:USA|U\.S\.A\b\.?|United States|United Kingdom|Canada|Australia|Country\/region)\b|\b[A-Z]{2} \d{5}(?:-\d{4})?\b/;

export function addressLineProblem(line: string, pincode: string): string | null {
  const text = line.trim();
  if (!text) return null;
  if (FOREIGN.test(text)) return "This looks like an address outside India. We deliver only within India: enter your Indian address.";
  const other = (text.match(PIN_IN_TEXT) ?? []).find((pin) => pin !== pincode);
  if (other && /^[1-9]\d{5}$/.test(pincode)) return `The address has PIN code ${other}, but the PIN code field says ${pincode}. Make them match.`;
  return null;
}
