-- Add the archive flag required by the catalogue API.
-- Existing products remain visible and active after this migration.
ALTER TABLE catalog_products
  ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0
  CHECK (is_archived IN (0, 1));

CREATE INDEX IF NOT EXISTS idx_catalog_products_archived_sort
  ON catalog_products(is_archived, sort_order);
