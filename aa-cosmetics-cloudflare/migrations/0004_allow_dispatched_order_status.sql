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