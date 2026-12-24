import { Pack, type PackLook } from "./Pack";

/**
 * The design's "long dog": a dachshund whose body is a striped band, one stripe per day.
 * The stripe two days before the end is red ("we remind you here").
 */
export function LongDog({
  days = 10,
  height = "260px",
  unit = 34,
  fill = false,
  alert = true,
  a = "#0E5A41",
  b = "#FFFFFF",
  pack,
}: {
  days?: number;
  /** CSS height of the whole dog, e.g. "clamp(118px, 18vw, 262px)". */
  height?: string;
  /** Width of one day's stripe in px when the dog is not stretched to fill. */
  unit?: number;
  /** Stretch the body to the full width available. */
  fill?: boolean;
  alert?: boolean;
  a?: string;
  b?: string;
  /** Pack balanced on the dog's back. */
  pack?: Partial<PackLook> & { brand?: string | null; size?: string | null };
}) {
  const n = Math.max(1, Math.round(days));
  const red = alert ? n - 2 : -1;
  return (
    <div aria-hidden="true" style={{ display: "flex", alignItems: "flex-end", width: "100%", height }}>
      <svg viewBox="0 0 150 200" style={{ height: "100%", aspectRatio: "150 / 200", flex: "none", display: "block", marginRight: -1 }}>
        <path d="M84 140 C82 162 88 174 96 182 L96 192 H128 C130 184 122 180 114 178 C114 166 118 156 126 148Z" fill="#5E2413" />
        <path d="M40 108 C16 100 6 74 14 40" fill="none" stroke="#8C3B1F" strokeWidth="13" strokeLinecap="round" />
        <path d="M151 86 H74 C36 86 20 112 24 140 C27 154 44 156 62 154 H151Z" fill="#8C3B1F" />
        <path d="M36 128 C32 160 38 176 44 184 L44 194 H80 C83 184 74 180 66 178 C68 164 80 156 90 148Z" fill="#8C3B1F" />
        <path d="M44 186 H79 C81 189 81 192 80 194 H44Z" fill="#D88A54" />
      </svg>
      <div className="transition-[flex-basis] duration-500 ease-[cubic-bezier(.3,1.4,.5,1)] motion-reduce:transition-none" style={{ flex: `${fill ? 1 : 0} 1 ${fill ? "0px" : unit * n + "px"}`, minWidth: 0, height: "100%", position: "relative" }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: "43%", height: "34%", display: "flex", background: "#8C3B1F" }}>
          {Array.from({ length: n }, (_, i) => (
            <span key={i} style={{ flex: "1 1 0", minWidth: 0, background: i === red ? "#E8472F" : i % 2 ? b : a }} />
          ))}
        </div>
        {pack && (
          <div style={{ position: "absolute", left: "50%", bottom: "55%", height: "62%", aspectRatio: "200 / 240", transform: "translateX(-50%)" }}>
            <Pack {...pack} style={{ height: "100%", width: "auto" }} />
          </div>
        )}
      </div>
      <svg viewBox="0 0 250 200" style={{ height: "100%", aspectRatio: "250 / 200", flex: "none", display: "block", marginLeft: -1 }}>
        <path d="M88 136 C92 160 90 172 90 182 V192 H124 C127 184 118 180 110 178 C112 160 118 150 122 138Z" fill="#5E2413" />
        <path d="M0 86 H48 C76 86 88 68 97 50 C107 28 132 18 158 22 C178 25 190 38 206 44 C226 48 240 52 240 65 C240 80 220 85 202 85 C186 85 172 89 162 99 C156 130 134 154 92 154 H0Z" fill="#8C3B1F" />
        <path d="M240 65 C240 80 220 85 202 85 C186 85 172 89 162 99 C168 78 190 70 240 65Z" fill="#D88A54" />
        <path d="M56 134 C62 158 60 174 58 184 V194 H94 C97 185 88 181 80 179 C82 164 92 156 100 146Z" fill="#8C3B1F" />
        <path d="M58 186 H93 C95 189 95 192 94 194 H58Z" fill="#D88A54" />
        <path d="M0 86 H48 C54 86 59 85 63 83 C78 104 78 134 66 154 H0Z" fill={a} />
        <path d="M54 85.5 C58 85 61 84 63 83 C78 104 78 134 66 154 H56 C68 134 68 106 54 85.5Z" fill="#FFFFFF" opacity="0.35" />
        <ellipse cx="236" cy="56" rx="12" ry="10" fill="#24122B" />
        <ellipse cx="233" cy="53" rx="4" ry="2.5" fill="#FFFFFF" opacity="0.6" />
        <circle cx="168" cy="45" r="6.5" fill="#24122B" />
        <circle cx="170" cy="43" r="2.2" fill="#FFFFFF" />
        <path d="M156 32 q10 -7 19 0" fill="none" stroke="#D88A54" strokeWidth="5" strokeLinecap="round" />
        <path d="M226 74 C212 78 200 75 194 68" fill="none" stroke="#24122B" strokeWidth="3.5" strokeLinecap="round" />
        <path d="M128 26 C98 30 88 68 98 104 C106 124 132 118 138 92 C143 68 146 38 128 26Z" fill="#5E2413" />
      </svg>
    </div>
  );
}

/** The round logo mark (pink disc with a red tail). */
export function BrandMark({ size = 38 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 38 38" aria-hidden="true" style={{ flex: "none" }}>
      <circle cx="19" cy="19" r="19" fill="#FF9EC0" />
      <path d="M9 28 C9 18 15 17 20 18 C27 19 30 14 27 8" fill="none" stroke="#D3331C" strokeWidth="6" strokeLinecap="round" />
    </svg>
  );
}
