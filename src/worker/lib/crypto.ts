const enc = new TextEncoder();

export function bytesToHex(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return b64url(b);
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function randomCode(len: number): string {
  const b = new Uint8Array(len);
  crypto.getRandomValues(b);
  let s = "";
  for (let i = 0; i < len; i++) s += CROCKFORD[b[i] % 32];
  return s;
}

export function randomDigits(len: number): string {
  const b = new Uint32Array(len);
  crypto.getRandomValues(b);
  let s = "";
  for (let i = 0; i < len; i++) s += String(b[i] % 10);
  return s;
}

export async function sha256Hex(data: string): Promise<string> {
  return bytesToHex(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

const keyCache = new Map<string, Promise<CryptoKey>>();
function hmacKey(secret: string): Promise<CryptoKey> {
  let k = keyCache.get(secret);
  if (!k) {
    k = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keyCache.set(secret, k);
  }
  return k;
}

export async function hmacSha256(secret: string, data: string | Uint8Array): Promise<Uint8Array> {
  const key = await hmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, typeof data === "string" ? enc.encode(data) : data);
  return new Uint8Array(sig);
}

export async function hmacHex(secret: string, data: string | Uint8Array): Promise<string> {
  return bytesToHex(await hmacSha256(secret, data));
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ── Signed, expiring tokens for customer links (order tracking, preferences) ──
// Format: base64url(JSON payload) + "." + base64url(HMAC). Payload carries purpose + exp (unix seconds).

export async function signToken(secret: string, payload: Record<string, unknown>, ttlSeconds: number): Promise<string> {
  requireSecret(secret);
  const body = b64url(enc.encode(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds })));
  const sig = b64url(await hmacSha256(secret, body));
  return `${body}.${sig}`;
}

export async function verifyToken<T extends Record<string, unknown>>(secret: string, token: string, purpose: string): Promise<T | null> {
  requireSecret(secret);
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = b64url(await hmacSha256(secret, body));
  if (!safeEqual(expected, sig)) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body))) as T & { exp: number; p: string };
    if (payload.p !== purpose) return null;
    if (typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function requireSecret(secret: string) {
  if (!secret || secret.length < 32) throw new Error("APP_SECRET must be set (32+ characters)");
}

// ── Private files kept in a public place (prescriptions in the GitHub repository) ──
// Each file gets its own random secret (kept in the database) and its own key: HKDF(APP_SECRET, secret). The
// repository holds only iv ‖ AES-256-GCM ciphertext, bound to the file's name. Reading a file needs the
// repository, the database row and APP_SECRET together; deleting the row's secret makes the file unreadable for
// good, even though git keeps its history.
const SEALED_INFO = enc.encode("petstore sealed file v1");

async function sealedFileKey(appSecret: string, salt: Uint8Array): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey("raw", enc.encode(appSecret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: SEALED_INFO }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** Encrypts a file for storing where others can see it. Returns the bytes to store and the secret for the database. */
export async function sealFile(appSecret: string, data: Uint8Array, name: string): Promise<{ sealed: Uint8Array; secret: string }> {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await sealedFileKey(appSecret, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(name) }, key, data));
  const sealed = new Uint8Array(iv.length + ct.length);
  sealed.set(iv);
  sealed.set(ct, iv.length);
  return { sealed, secret: b64url(salt) };
}

/** The original bytes of a sealed file; throws if the secret, APP_SECRET or name do not match or the bytes changed. */
export async function openSealedFile(appSecret: string, secret: string, sealed: Uint8Array, name: string): Promise<Uint8Array> {
  if (sealed.length < 12 + 16) throw new Error("Sealed file is too short");
  const key = await sealedFileKey(appSecret, b64urlDecode(secret));
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(0, 12), additionalData: enc.encode(name) }, key, sealed.subarray(12)));
}
