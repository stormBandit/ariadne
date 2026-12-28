-- C3 test log: adds two optional columns to an already-provisioned database
-- (run scripts/c1-tenancy.sql first if it predates multi-tenancy). A fresh
-- database only needs schema.sql. Existing rows keep NULL in both.
-- Re-running is harmless: it stops with "duplicate column name" and changes
-- nothing.
ALTER TABLE tests ADD COLUMN source TEXT;
ALTER TABLE tests ADD COLUMN winner_traits TEXT;
