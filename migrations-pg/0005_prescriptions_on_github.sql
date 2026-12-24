-- Prescription files can be kept encrypted in the GitHub repository (src/worker/services/prescriptions.ts):
-- file_key then names the file in the repository's prescriptions/ folder instead of a stored_files row, and
-- file_secret holds that file's own random secret (NULL for files kept in stored_files).
-- Twin of migrations/0005.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
           WHERE conrelid = 'prescriptions'::regclass AND contype = 'f' AND confrelid = 'stored_files'::regclass LOOP
    EXECUTE format('ALTER TABLE prescriptions DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE prescriptions ADD COLUMN file_secret TEXT;
