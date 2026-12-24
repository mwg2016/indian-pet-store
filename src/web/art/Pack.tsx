import { useId } from "react";

/**
 * Illustrated product packs from the storefront design: a food bag in the brand's colour with a white
 * label, a wet-food pouch, a bottle, a carton and a steel bowl. Used wherever a product has no photo:
 * storefront cards, the product page, cart, order tracking and the admin product list.
 * viewBox 200 × 260, drawn exactly as the design's pack render.
 */
export type PackKind = "bag" | "pouch" | "bottle" | "box" | "bowl" | "rope";
export type PackPet = "dog" | "cat" | null;
export interface PackLook {
  kind: PackKind;
  tone: string;
  band: string;
  pet: PackPet;
  /** Small grey line at the top of the label, e.g. "Dog food". */
  line?: string;
}

/** The design's five pack colours (rust, forest, aubergine, sage grey, teal) with a darker partner. */
const LOOKS: Array<[string, string]> = [
  ["#8C3F2E", "#6F2D20"],
  ["#2F5D4A", "#234537"],
  ["#4B4453", "#36313D"],
  ["#6F7D78", "#56635C"],
  ["#2C6562", "#1F4846"],
];

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The colour pair a brand always gets (the same brand looks the same everywhere). */
export function brandTone(key: string): [string, string] {
  return LOOKS[hash(key.trim().toLowerCase()) % LOOKS.length]!;
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/** Picks a stable pack shape and colours from what we know about a product. */
export function packLook(p: { id?: number | string; name?: string | null; category?: string | null; pet?: string | null; text?: string | null }): PackLook {
  const t = `${p.name ?? ""} ${p.category ?? ""} ${p.text ?? ""}`.toLowerCase();
  const kind: PackKind = /\b(bowl|bowls|feeder|feeders)\b/.test(t)
    ? "bowl"
    : /\b(shampoo|spray|drops|syrup|tonic|oil|conditioner|lotion|bottle|wash|serum|cleaner|liquid)\b/.test(t)
      ? "bottle"
      : /\b(tablet|tablets|capsule|capsules|supplement|supplements|collar|collars|toy|toys|rope|tug|ball|leash|leashes|harness|strip|chew|chews|sticks|deworm\w*|medicine|spot-on|spot on|pipette|pipettes)\b/.test(t)
        ? "box"
        : /\b(pouch|pouches|gravy|jelly|wet|can|cans|tin|mousse)\b/.test(t)
          ? "pouch"
          : /\b(health|vet|veterinary|medicines?|pharmacy)\b/.test(`${p.category ?? ""}`.toLowerCase())
            ? "box"
            : "bag";
  const petText = `${p.pet ?? ""} ${t}`;
  const pet: PackPet = /\b(cat|cats|kitten|kittens|feline)\b/.test(petText) ? "cat" : /\b(dog|dogs|puppy|puppies|canine)\b/.test(petText) ? "dog" : null;
  const [tone, band] = brandTone(String(p.text || p.id || p.name || ""));
  const line = p.category ? sentence(p.category.replace(/&/g, "and")) : pet ? `For ${pet}s` : undefined;
  return { kind, tone, band, pet, line };
}

/** The first words of `text` that fit in `max` characters (never cuts a word in half). */
function wordsUpTo(text: string, max: number): string {
  if (text.length <= max) return text;
  const words = text.split(/\s+/);
  let out = "";
  for (const w of words) {
    if ((out ? out.length + 1 : 0) + w.length > max) break;
    out = out ? `${out} ${w}` : w;
  }
  return (out || text.slice(0, max)).replace(/[\s&,—–-]+$/, "");
}

/** Splits a short title over at most two lines, roughly balanced ("Chicken" / "& rice"). */
function twoLines(text: string, max: number): [string, string] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return ["", ""];
  if (text.length <= max || words.length === 1) return [text.trim(), ""];
  let best: [string, string] = [text.trim(), ""];
  let bestW = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" ");
    const b = words.slice(i).join(" ");
    const w = Math.max(a.length, b.length);
    if (w < bestW) [best, bestW] = [[a, b], w];
  }
  return best;
}

/** Font size that keeps `text` inside `width` (Figtree bold is about 0.56em per character). */
function fit(text: string, max: number, width: number, per = 0.56) {
  return Math.min(max, width / Math.max(1, text.length * per));
}

const BAG = "M30 10 H170 C174 62 177 150 173 236 C150 243 50 243 27 236 C23 150 26 62 30 10Z";
const POUCH = "M44 58 H156 L163 234 C134 243 66 243 37 234Z";
const BOTTLE = "M58 88 C58 72 68 62 84 62 H116 C132 62 142 72 142 88 V228 C142 236 136 240 128 240 H72 C64 240 58 236 58 228Z";

export function Pack({
  kind = "bag",
  tone = "#8C3F2E",
  pet = "dog",
  brand = "",
  size = "",
  title = "",
  line,
  rx = false,
  className,
  style,
}: Partial<PackLook> & { brand?: string | null; size?: string | null; title?: string | null; rx?: boolean; className?: string; style?: React.CSSProperties }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const u = (n: string) => `url(#${uid}${n})`;
  const b = (brand ?? "").trim().slice(0, 16);
  const s = (size ?? "").trim().slice(0, 18);
  // "Adult Dry Dog Food — Chicken & Vegetables": the part before the dash becomes the small line
  // over the title (as on the design's packs: "Adult dog, dry food" / "Chicken & rice"), the part
  // after it the two title lines.
  const named = (title ?? "").replace(new RegExp(`^${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+`, "i"), "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  const [head, tail] = named.split(/\s+[—–-]\s+/, 2);
  // "Joint supplement for dogs": "for dogs" moves to the small line, as on the design's carton.
  const forPet = (tail ?? named).match(/\s+for\s+((?:dogs?|cats?|puppies|kittens|pets)(?:\s+and\s+(?:dogs?|cats?))?)$/i);
  const body = forPet ? (tail ?? named).slice(0, forPet.index) : (tail ?? named);
  const [l1, l2] = twoLines(wordsUpTo(body, 26), 10);
  const petLine = forPet ? `For ${forPet[1]!.toLowerCase()}` : pet ? `For ${pet}s` : "";
  const kindLine = (tail && head && head.length <= 26 ? sentence(head) : forPet ? petLine : (line ?? petLine)).slice(0, 26);
  // The carton's coloured band says who it is for ("For dogs"), as in the design.
  const boxLine = (tail && head && head.length <= 26 ? kindLine : petLine || kindLine).slice(0, 26);
  const font = { fontFamily: "var(--font-sans)" };

  return (
    <svg viewBox="0 0 200 260" aria-hidden="true" className={className} style={{ display: "block", width: "100%", ...font, ...style }}>
      <defs>
        <linearGradient id={`${uid}H`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#000" stopOpacity="0.38" />
          <stop offset="0.07" stopColor="#000" stopOpacity="0.1" />
          <stop offset="0.2" stopColor="#fff" stopOpacity="0.2" />
          <stop offset="0.36" stopColor="#fff" stopOpacity="0.03" />
          <stop offset="0.72" stopColor="#000" stopOpacity="0.03" />
          <stop offset="0.92" stopColor="#000" stopOpacity="0.2" />
          <stop offset="1" stopColor="#000" stopOpacity="0.42" />
        </linearGradient>
        <linearGradient id={`${uid}V`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.12" />
          <stop offset="0.16" stopColor="#000" stopOpacity="0.08" />
          <stop offset="0.3" stopColor="#fff" stopOpacity="0.05" />
          <stop offset="0.82" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.3" />
        </linearGradient>
        <radialGradient id={`${uid}S`}>
          <stop offset="0" stopColor="#000" stopOpacity="0.34" />
          <stop offset="0.6" stopColor="#000" stopOpacity="0.12" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
        {kind === "bowl" && (
          <>
            <linearGradient id={`${uid}M`} x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="#777D7B" />
              <stop offset="0.14" stopColor="#D9DDDB" />
              <stop offset="0.26" stopColor="#F7F8F7" />
              <stop offset="0.42" stopColor="#A9AFAC" />
              <stop offset="0.62" stopColor="#CED3D0" />
              <stop offset="0.8" stopColor="#8C9390" />
              <stop offset="0.92" stopColor="#C9CECB" />
              <stop offset="1" stopColor="#666C6A" />
            </linearGradient>
            <linearGradient id={`${uid}I`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#6F7673" />
              <stop offset="1" stopColor="#C5CAC7" />
            </linearGradient>
          </>
        )}
      </defs>
      <ellipse cx="100" cy="241" rx="96" ry="12" fill={u("S")} />

      {kind === "bag" && (
        <g>
          <path d={BAG} fill={tone} />
          <path d="M42 76 H158 V204 H42Z" fill="#FBFBF9" />
          {b && (
            <text x="100" y="58" textAnchor="middle" fontSize={fit(b, 21, 124)} fontWeight="700" fill="#FFFFFF">
              {b}
            </text>
          )}
          {kindLine && (
            <text x="54" y="100" fontSize={fit(kindLine, 9.5, 94, 0.52)} fontWeight="500" fill="#5C645F">
              {kindLine}
            </text>
          )}
          {l1 && (
            <text x="54" y="126" fontSize={fit(l1, 17, 94)} fontWeight="700" fill="#1B1F1D">
              {l1}
            </text>
          )}
          {l2 && (
            <text x="54" y="146" fontSize={fit(l2, 17, 94)} fontWeight="700" fill="#1B1F1D">
              {l2}
            </text>
          )}
          <path d="M54 172 H146" stroke="#C9CEC9" strokeWidth="1" />
          {s && (
            <text x="54" y="191" fontSize={fit(s, 12, 92, 0.55)} fontWeight="600" fill="#1B1F1D">
              {s}
            </text>
          )}
          <path d={BAG} fill={u("H")} />
          <path d={BAG} fill={u("V")} />
          <path d="M29.5 26 H170.5" stroke="#000" strokeOpacity="0.28" strokeWidth="1" />
          <path d="M29.5 27.2 H170.5" stroke="#fff" strokeOpacity="0.22" strokeWidth="1" />
          <path d="M30 14 H170 M30 18 H170 M30 22 H170" stroke="#000" strokeOpacity="0.1" strokeWidth="1" />
          <path d="M36 30 C44 44 40 62 34 76 M163 32 C156 46 160 58 166 70 M32 214 C46 208 60 212 74 226" fill="none" stroke="#000" strokeOpacity="0.12" strokeWidth="3" strokeLinecap="round" />
        </g>
      )}

      {kind === "pouch" && (
        <g>
          <path d={POUCH} fill={tone} />
          <path d="M50 114 H150 V206 H50Z" fill="#FBFBF9" />
          {b && (
            <text x="100" y="100" textAnchor="middle" fontSize={fit(b, 18, 104)} fontWeight="700" fill="#FFFFFF">
              {b}
            </text>
          )}
          {kindLine && (
            <text x="59" y="133" fontSize={fit(kindLine, 8.5, 84, 0.52)} fontWeight="500" fill="#5C645F">
              {kindLine}
            </text>
          )}
          {l1 && (
            <text x="59" y="153" fontSize={fit(l1, 14, 84)} fontWeight="700" fill="#1B1F1D">
              {l1}
            </text>
          )}
          {l2 && (
            <text x="59" y="170" fontSize={fit(l2, 14, 84)} fontWeight="700" fill="#1B1F1D">
              {l2}
            </text>
          )}
          {s && (
            <text x="59" y="195" fontSize={fit(s, 10.5, 84, 0.55)} fontWeight="600" fill="#1B1F1D">
              {s}
            </text>
          )}
          <path d={POUCH} fill={u("H")} />
          <path d={POUCH} fill={u("V")} />
          <path d="M43 74 H157" stroke="#000" strokeOpacity="0.25" />
          <path d="M43 75.2 H157" stroke="#fff" strokeOpacity="0.25" />
        </g>
      )}

      {kind === "bottle" && (
        <g>
          <path d="M78 24 H122 V62 H78Z" fill="#2A2E2C" />
          <path d="M78 24 H122 V62 H78Z" fill={u("H")} />
          <path d={BOTTLE} fill={tone} />
          <path d="M58 108 H142 V212 H58Z" fill="#FBFBF9" />
          {b && (
            <text x="67" y="132" fontSize={fit(b, 16, 68)} fontWeight="700" fill="#1B1F1D">
              {b}
            </text>
          )}
          {l1 && (
            <text x="67" y="154" fontSize={fit(l1, 10.5, 68, 0.54)} fontWeight="600" fill="#1B1F1D">
              {l1}
            </text>
          )}
          {l2 && (
            <text x="67" y="168" fontSize={fit(l2, 10.5, 68, 0.54)} fontWeight="600" fill="#1B1F1D">
              {l2}
            </text>
          )}
          {s && (
            <text x="67" y="200" fontSize={fit(s, 10, 68, 0.52)} fontWeight="500" fill="#5C645F">
              {s}
            </text>
          )}
          <path d={BOTTLE} fill={u("H")} />
        </g>
      )}

      {(kind === "box" || kind === "rope") && (
        <g>
          <path d="M22 92 L150 92 L176 78 L50 78Z" fill="#FFFFFF" />
          <path d="M150 92 L176 78 V222 L150 238Z" fill="#CDD2CE" />
          <path d="M150 176 L176 163 V222 L150 238Z" fill={tone} />
          <path d="M150 176 L176 163 V222 L150 238Z" fill="#000" opacity="0.28" />
          <path d="M22 92 H150 V238 H22Z" fill="#FBFBF9" />
          <path d="M22 176 H150 V238 H22Z" fill={tone} />
          {b && (
            <text x="34" y="116" fontSize={fit(b, 13, rx ? 84 : 104)} fontWeight="700" fill={tone}>
              {b}
            </text>
          )}
          {rx && (
            <text x="138" y="116" textAnchor="end" fontSize="13" fontWeight="700" fill="#A33A25">
              Rx
            </text>
          )}
          {l1 && (
            <text x="34" y="142" fontSize={fit(l1, 15, 104)} fontWeight="700" fill="#1B1F1D">
              {l1}
            </text>
          )}
          {l2 && (
            <text x="34" y="160" fontSize={fit(l2, 15, 104)} fontWeight="700" fill="#1B1F1D">
              {l2}
            </text>
          )}
          {boxLine && (
            <text x="34" y="200" fontSize={fit(boxLine, 10.5, 104, 0.54)} fontWeight="600" fill="#FFFFFF">
              {boxLine}
            </text>
          )}
          {s && (
            <text x="34" y="221" fontSize={fit(s, 10.5, 104, 0.54)} fontWeight="500" fill="#FFFFFF">
              {s}
            </text>
          )}
          <path d="M22 92 H150 V238 H22Z" fill={u("V")} />
          <path d="M150 92 V238 M22 92 H150" stroke="#000" strokeOpacity="0.12" />
        </g>
      )}

      {kind === "bowl" && (
        <g>
          <path d="M16 164 C22 204 36 232 46 238 H154 C164 232 178 204 184 164Z" fill={u("M")} />
          <path d="M46 238 H154 C158 235 162 230 166 223 H34 C38 230 42 235 46 238Z" fill="#2A2E2C" />
          <ellipse cx="100" cy="164" rx="88" ry="21" fill={u("M")} />
          <ellipse cx="100" cy="164" rx="80" ry="16.5" fill={u("I")} />
          <path d="M24 168 C40 184 160 184 176 168 C160 178 40 178 24 168Z" fill="#FFFFFF" opacity="0.5" />
        </g>
      )}
    </svg>
  );
}
