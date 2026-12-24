/**
 * Private uploads (prescriptions) stored in D1, table `stored_files` (one row per file, at most 1.9 MB:
 * D1 rows hold up to 2 MB). Product photos now go to GitHub (lib/github.ts); public rows here are older
 * photos, served at /media/<key>. Cloudflare R2 is not used.
 *
 * Write a file with `putFileStmt` in the same batch() as the row that points at it, and remove it with
 * `deleteFileStmt` in the same batch() as that row's DELETE, so a file and its row never get out of step.
 */
import type { Db, DbStatement } from "./db";
import { first, stmt } from "./context";
import { nowIso } from "./time";

/** public: served at /media/<key>. private: staff only (prescriptions). */
export type FileArea = "public" | "private";

export interface StoredFile {
  data: Uint8Array;
  contentType: string;
  size: number;
}

export function putFileStmt(db: Db, area: FileArea, key: string, data: Uint8Array, contentType: string): DbStatement {
  return stmt(db, "INSERT INTO stored_files (key, area, content_type, size_bytes, data, created_at) VALUES (?,?,?,?,?,?)", key, area, contentType, data.byteLength, data, nowIso());
}

export function deleteFileStmt(db: Db, key: string): DbStatement {
  return stmt(db, "DELETE FROM stored_files WHERE key = ?", key);
}

/** The file, if it exists in this area (a private file is never returned for a public request). */
export async function getFile(db: Db, area: FileArea, key: string): Promise<StoredFile | null> {
  const row = await first<{ content_type: string; size_bytes: number; data: Uint8Array }>(db, "SELECT content_type, size_bytes, data FROM stored_files WHERE key = ? AND area = ?", key, area);
  if (!row) return null;
  return { data: row.data, contentType: row.content_type, size: Number(row.size_bytes) };
}
