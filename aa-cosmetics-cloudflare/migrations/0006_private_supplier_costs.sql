-- Keep supplier costs private, track whether an order cost is known, and record delivery time for the 24-hour returns policy.
ALTER TABLE orders ADD COLUMN delivered_at TEXT;
ALTER TABLE catalog_products
  ADD COLUMN cost_price INTEGER CHECK (cost_price IS NULL OR cost_price >= 0);

-- Migrate any legacy admin-entered cost out of the public JSON payload.
UPDATE catalog_products
SET cost_price = CAST(json_extract(data_json, '$.cost') AS INTEGER)
WHERE json_type(data_json, '$.cost') IN ('integer', 'real')
  AND cost_price IS NULL;

UPDATE catalog_products
SET data_json = json_remove(data_json, '$.cost')
WHERE json_type(data_json, '$.cost') IS NOT NULL;

ALTER TABLE order_items
  ADD COLUMN unit_cost_known INTEGER NOT NULL DEFAULT 0
  CHECK (unit_cost_known IN (0, 1));

-- Existing zero-cost order snapshots are treated as unknown, not as free stock.
UPDATE order_items
SET unit_cost_known = CASE WHEN unit_cost > 0 THEN 1 ELSE 0 END;
