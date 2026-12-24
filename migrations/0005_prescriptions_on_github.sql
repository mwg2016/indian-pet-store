-- Prescription files can be kept encrypted in the GitHub repository (src/worker/services/prescriptions.ts):
-- file_key then names the file in the repository's prescriptions/ folder instead of a stored_files row, and
-- file_secret holds that file's own random secret (NULL for files kept in stored_files). SQLite cannot drop
-- file_key's reference to stored_files in place, so the table is rebuilt with the same rows and ids.
-- Twin: migrations-pg/0005.
PRAGMA defer_foreign_keys = true;

CREATE TABLE prescriptions_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  file_key TEXT NOT NULL,
  file_secret TEXT,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_at TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT
);
INSERT INTO prescriptions_new (id, order_id, file_key, content_type, size_bytes, uploaded_at, reviewed_by, reviewed_at, review_note)
  SELECT id, order_id, file_key, content_type, size_bytes, uploaded_at, reviewed_by, reviewed_at, review_note FROM prescriptions;
DROP TABLE prescriptions;
ALTER TABLE prescriptions_new RENAME TO prescriptions;
CREATE INDEX idx_prescriptions_order ON prescriptions(order_id);
