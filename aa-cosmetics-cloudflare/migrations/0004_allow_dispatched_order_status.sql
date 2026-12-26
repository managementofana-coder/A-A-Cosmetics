-- Rebuild both parent and child tables so the existing order_items foreign key
-- remains valid throughout the order-status CHECK-constraint change.
CREATE TABLE orders_new (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  payment_method TEXT NOT NULL,
  delivery_method TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  subtotal INTEGER NOT NULL CHECK (subtotal >= 0),
  discount INTEGER NOT NULL CHECK (discount >= 0),
  delivery_fee INTEGER NOT NULL CHECK (delivery_fee >= 0),
  total INTEGER NOT NULL CHECK (total >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dispatched', 'processing', 'delivered', 'cancelled')),
  items_json TEXT NOT NULL
);

INSERT INTO orders_new (
  id, created_at, customer_name, phone, address, payment_method, delivery_method,
  notes, subtotal, discount, delivery_fee, total, status, items_json
)
SELECT
  id, created_at, customer_name, phone, address, payment_method, delivery_method,
  notes, subtotal, discount, delivery_fee, total, status, items_json
FROM orders;

CREATE TABLE order_items_new (
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  name TEXT NOT NULL,
  brand TEXT NOT NULL DEFAULT '',
  variant TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  image TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (order_id, product_id, variant),
  FOREIGN KEY (order_id) REFERENCES orders_new(id)
);

INSERT INTO order_items_new (order_id, product_id, name, brand, variant, qty, unit_price, image)
SELECT order_id, product_id, name, brand, variant, qty, unit_price, image
FROM order_items;

-- Drop the child first; this removes its two stock triggers and its index.
DROP TABLE order_items;
DROP TABLE orders;

ALTER TABLE orders_new RENAME TO orders;
ALTER TABLE order_items_new RENAME TO order_items;

CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

-- Restore order item stock protection and decrement behavior.
CREATE TRIGGER IF NOT EXISTS order_item_stock_guard
BEFORE INSERT ON order_items
BEGIN
  SELECT CASE
    WHEN (SELECT stock_qty FROM catalog_products WHERE id = NEW.product_id AND is_active = 1) IS NULL
      THEN RAISE(ABORT, 'PRODUCT_UNAVAILABLE')
    WHEN (SELECT stock_qty FROM catalog_products WHERE id = NEW.product_id AND is_active = 1) < NEW.qty
      THEN RAISE(ABORT, 'INSUFFICIENT_STOCK')
  END;
END;

CREATE TRIGGER IF NOT EXISTS order_item_decrement_stock
AFTER INSERT ON order_items
BEGIN
  UPDATE catalog_products
  SET stock_qty = stock_qty - NEW.qty
  WHERE id = NEW.product_id;
END;

-- Restore cancellation and reopening stock safeguards on the rebuilt orders table.
CREATE TRIGGER IF NOT EXISTS cancelled_order_restore_stock
AFTER UPDATE OF status ON orders
WHEN OLD.status <> 'cancelled' AND NEW.status = 'cancelled'
BEGIN
  UPDATE catalog_products
  SET stock_qty = stock_qty + COALESCE(
    (SELECT SUM(qty) FROM order_items WHERE order_id = NEW.id AND product_id = catalog_products.id), 0
  )
  WHERE id IN (SELECT product_id FROM order_items WHERE order_id = NEW.id);
END;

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
  SET stock_qty = stock_qty - COALESCE(
    (SELECT SUM(qty) FROM order_items WHERE order_id = NEW.id AND product_id = catalog_products.id), 0
  )
  WHERE id IN (SELECT product_id FROM order_items WHERE order_id = NEW.id);
END;
