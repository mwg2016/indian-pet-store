import { audit, auditStmt, batch, type Ctx, first, requirePerm } from "../lib/context";
import { orderNoteStmt } from "./orders";
import { openSealedFile, randomToken, sealFile } from "../lib/crypto";
import { getFile, putFileStmt } from "../lib/files";
import { deleteGithubFile, getGithubFile, githubConfig, putGithubFile } from "../lib/github";
import { AppError, invalid } from "../lib/errors";

/**
 * Where prescription files are kept:
 *  - GitHub (when GITHUB_TOKEN is set): the folder below in the photos repository (PHOTO_REPO, src/shared/photos.ts).
 *    That repository is PUBLIC, so each file is encrypted first (sealFile in lib/crypto.ts): the repository holds
 *    only unreadable bytes under a random name (no order number, no customer, no file type, and a commit message
 *    that names nothing). The row keeps the name (file_key) and the file's own secret (file_secret); opening it
 *    also needs APP_SECRET, so never change APP_SECRET once prescriptions are stored this way.
 *  - The database (stored_files, private area): when GitHub is not set up or the upload fails, so a customer's
 *    upload never fails because of GitHub. file_secret is NULL for these.
 */
export const RX_FOLDER = "prescriptions";

/** D1 keeps a file in one row and a row can hold at most 2 MB, so prescriptions stay under 1.8 MB (stored_files allows 1.9 MB). */
export const RX_MAX_BYTES = 1_800_000;
const RX_TYPES: Record<string, { ext: string; magic: (b: Uint8Array) => boolean }> = {
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/png": { ext: "png", magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  "image/webp": { ext: "webp", magic: (b) => String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP" },
  "application/pdf": { ext: "pdf", magic: (b) => String.fromCharCode(...b.slice(0, 4)) === "%PDF" },
};

/**
 * Store a prescription file privately (encrypted on GitHub, or in stored_files) against an order awaiting review.
 * Used by the customer order page (signed link) and by staff who received it in store / on WhatsApp.
 */
export async function storePrescription(ctx: Ctx, orderId: number, file: unknown, uploadedBy: string) {
  const o = await first<{ id: number; order_number: string; status: string; rx_review_status: string | null }>(ctx.db, "SELECT id, order_number, status, rx_review_status FROM orders WHERE id = ?", orderId);
  if (!o) throw new AppError("NOT_FOUND", "Order not found");
  if (!o.rx_review_status || o.rx_review_status === "not_required") throw invalid("This order doesn't need a prescription.");
  if (o.rx_review_status !== "pending") throw invalid(`The prescription for this order has already been ${o.rx_review_status}.`);
  if (["cancelled", "returned", "delivered", "completed"].includes(o.status)) throw invalid("This order can no longer be updated.");
  const count = await first<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM prescriptions WHERE order_id = ?", o.id);
  if ((count?.n ?? 0) >= 5) throw new AppError("RATE_LIMITED", "Too many uploads for this order. Please contact the store on WhatsApp.");
  if (!(file instanceof File)) throw invalid("Attach a photo or PDF of the prescription");
  const kind = RX_TYPES[file.type];
  if (!kind) throw invalid("Upload a JPEG, PNG, WebP image or a PDF");
  if (file.size > RX_MAX_BYTES) throw invalid("File is too large. The limit is 1.8 MB; a phone photo at normal quality or a PDF scan fits.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!kind.magic(bytes)) throw invalid("The file does not look like a valid image or PDF");
  const now = new Date().toISOString();
  const gh = await sealOnGithub(ctx, bytes);
  const key = gh?.key ?? `prescriptions/${o.id}/${Date.now()}-${randomToken(8)}.${kind.ext}`;
  const stmts = [
    ...(gh ? [] : [putFileStmt(ctx.db, "private", key, bytes, file.type)]),
    ctx.db.prepare("INSERT INTO prescriptions (order_id, file_key, file_secret, content_type, size_bytes, uploaded_at) VALUES (?,?,?,?,?,?)").bind(o.id, key, gh?.secret ?? null, file.type, file.size, now),
    orderNoteStmt(ctx.db, o.id, ctx.actor.type, uploadedBy, "Prescription uploaded — awaiting review", now),
    auditStmt(ctx, { action: "order.rx_uploaded", resourceType: "order", resourceId: o.order_number, detail: `${file.type} ${file.size} bytes, ${gh ? "GitHub (encrypted)" : "database"}` }),
  ];
  let res;
  try {
    res = await batch(ctx.db, stmts);
  } catch (e) {
    if (gh) await deleteGithubFile(ctx.env, `${RX_FOLDER}/${gh.key}`, gh.sha, "Remove file").catch(() => undefined);
    throw e;
  }
  return { ok: true as const, prescription_id: Number(res[gh ? 0 : 1].meta.last_row_id) };
}

/** Encrypts the file and puts it in the GitHub folder; null when GitHub is not set up or the upload fails. */
async function sealOnGithub(ctx: Ctx, bytes: Uint8Array): Promise<{ key: string; secret: string; sha: string } | null> {
  if (!githubConfig(ctx.env) || !ctx.env.APP_SECRET) return null;
  const key = `${randomToken(18)}.bin`;
  try {
    const { sealed, secret } = await sealFile(ctx.env.APP_SECRET, bytes, key);
    const put = await putGithubFile(ctx.env, `${RX_FOLDER}/${key}`, sealed, "Add file");
    return { key, secret, sha: put.sha };
  } catch (e) {
    console.warn("prescription: GitHub upload failed, keeping the file in the database:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** A prescription file for staff (rx:review), wherever it is kept. Every view is audit-logged. */
export async function readPrescription(ctx: Ctx, id: number): Promise<{ data: Uint8Array; content_type: string }> {
  requirePerm(ctx, "rx:review");
  const rx = await first<{ id: number; order_id: number; file_key: string; file_secret: string | null; content_type: string }>(
    ctx.db, "SELECT id, order_id, file_key, file_secret, content_type FROM prescriptions WHERE id = ?", id);
  if (!rx) throw new AppError("NOT_FOUND", "Not found");
  let data: Uint8Array;
  if (rx.file_secret) {
    if (!ctx.env.APP_SECRET) throw new AppError("NOT_CONFIGURED", "APP_SECRET is needed to open prescriptions stored on GitHub");
    const sealed = await getGithubFile(ctx.env, `${RX_FOLDER}/${rx.file_key}`);
    try {
      data = await openSealedFile(ctx.env.APP_SECRET, rx.file_secret, sealed, rx.file_key);
    } catch {
      throw new AppError("PROVIDER_ERROR", "The prescription file could not be decrypted (was APP_SECRET changed?)");
    }
  } else {
    const file = await getFile(ctx.db, "private", rx.file_key);
    if (!file) throw new AppError("NOT_FOUND", "File missing");
    data = file.data;
  }
  await audit(ctx, { action: "prescription.view", resourceType: "order", resourceId: rx.order_id, detail: `prescription ${rx.id}` });
  return { data, content_type: rx.content_type };
}
