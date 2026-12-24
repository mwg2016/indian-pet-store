/**
 * Staff passwords: PBKDF2-SHA256 through WebCrypto, so the same file runs in the Worker and in Node
 * (scripts/staff-password.mjs imports it). It imports nothing for that reason.
 *
 * Workers allow at most 100,000 PBKDF2 iterations, which costs about 20 ms of CPU: more than the free
 * plan's 10 ms per request. 25,000 costs about 4 ms. Each hash records its own count, so the count can be
 * raised later (for example on a paid plan); an older hash is upgraded when that person next signs in.
 * Long passwords and the sign-in lockout do most of the work against guessing.
 */
export const PASSWORD_ITERATIONS = 25_000;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

const SCHEME = "pbkdf2-sha256";
const enc = new TextEncoder();

function toB64url(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFC")), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

export async function hashPassword(password: string, iterations = PASSWORD_ITERATIONS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${SCHEME}$${iterations}$${toB64url(salt)}$${toB64url(await derive(password, salt, iterations))}`;
}

let dummy: Promise<string> | null = null;

/**
 * Checks a password against a stored hash. With no hash (unknown email, or no password set) it still
 * spends the same time on a throwaway hash, so response times don't reveal which emails exist.
 * `rehash` is true when the hash uses fewer iterations than PASSWORD_ITERATIONS.
 */
export async function verifyPassword(password: string, stored: string | null | undefined): Promise<{ ok: boolean; rehash: boolean }> {
  const parts = (stored ?? "").split("$");
  const iterations = Number(parts[1]);
  if (parts.length !== 4 || parts[0] !== SCHEME || !Number.isInteger(iterations) || iterations < 1000 || iterations > 100_000) {
    dummy ??= hashPassword("not a real password");
    const d = (await dummy).split("$");
    await derive(password, fromB64url(d[2]), PASSWORD_ITERATIONS);
    return { ok: false, rehash: false };
  }
  let expected: Uint8Array;
  try {
    expected = fromB64url(parts[3]);
    const got = await derive(password, fromB64url(parts[2]), iterations);
    if (got.length !== expected.length) return { ok: false, rehash: false };
    let diff = 0;
    for (let i = 0; i < got.length; i++) diff |= got[i] ^ expected[i];
    return { ok: diff === 0, rehash: diff === 0 && iterations < PASSWORD_ITERATIONS };
  } catch {
    return { ok: false, rehash: false };
  }
}

/** Why a new password is not acceptable, or null when it is. */
export function passwordProblem(password: string, email?: string): string | null {
  if (typeof password !== "string" || password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters`;
  if (!password.trim()) return "The password can't be only spaces";
  if (/^(.)\1+$/.test(password)) return "Don't repeat one character";
  const lower = password.toLowerCase();
  if (email && (lower === email.toLowerCase() || lower === email.toLowerCase().split("@")[0])) return "Don't use your email as the password";
  if (/^(0123456789|1234567890|password\d*|qwertyuiop|petstore\d*)$/.test(lower)) return "This password is too easy to guess";
  return null;
}
