-- Add the complete order fulfilment workflow while preserving existing order and item records.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE orders_new (
  id TEXT PRIMARY KEY, created_at TEXT NOT NULL, customer_name TEXT NOT NULL, phone TEXT NOT NULL,
  address TEXT NOT NULL, payment_method TEXT NOT NULL, delivery_method TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '', subtotal INTEGER NOT NULL CHECK (subtotal >= 0),
  discount INTEGER NOT NULL CHECK (discount >= 0), delivery_fee INTEGER NOT NULL CHECK (delivery_fee >= 0),
  total INTEGER NOT NULL CHECK (total >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatched', 'processing', 'delivered', 'cancelled')),
  items_json TEXT NOT NULL
);
INSERT INTO orders_new (id, created_at, customer_name, phone, address, payment_method, delivery_method, notes, subtotal, discount, delivery_fee, total, status, items_json)
SELECT id, created_at, customer_name, phone, address, payment_method, delivery_method, notes, subtotal, discount, delivery_fee, total, status, items_json FROM orders;
DROP TABLE orders;
ALTER TABLE orders_new RENAME TO orders;
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE TRIGGER IF NOT EXISTS cancelled_order_restore_stock AFTER UPDATE OF status ON orders
WHEN OLD.status <> 'cancelled' AND NEW.status = 'cancelled'
BEGIN
  UPDATE catalog_products SET stock_qty = stock_qty + COALESCE((SELECT SUM(qty) FROM order_items WHERE order_id = NEW.id AND product_id = catalog_products.id), 0)
  WHERE id IN (SELECT product_id FROM order_items WHERE order_id = NEW.id);
END;

-- Recreate the stock safeguards that were attached to the previous orders table.
-- Dropping and rebuilding orders removes its existing triggers.
CREATE TRIGGER IF NOT EXISTS reopened_order_stock_guard
BEFORE UPDATE OF status ON orders
WHEN OLD.status = 'cancelled' AND NEW.status <> 'cancelled'
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM order_items oi
    LEFT JOIN catalog_products cp ON cp.id = oi.product_id AND cp.is_active = 1
    WHERE oi.order_id = NEW.id AND (cp.id IS NULL OR cp.stock_qty < oi.qty)
  ) THEN RAISE(ABORT, 'INSUFFICIENT_STOCK') END;
END;

CREATE TRIGGER IF NOT EXISTS reopened_order_reserve_stock
AFTER UPDATE OF status ON orders
WHEN OLD.status = 'cancelled' AND NEW.status <> 'cancelled'
BEGIN
  UPDATE catalog_products
  SET stock_qty = stock_qty - COALESCE((SELECT SUM(qty) FROM order_items WHERE order_id = NEW.id AND product_id = catalog_products.id), 0)
  WHERE id IN (SELECT product_id FROM order_items WHERE order_id = NEW.id);
END;
