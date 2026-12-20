-- A&A Cosmetics: authoritative catalogue, settings, and stock accounting.
CREATE TABLE IF NOT EXISTS store_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_products (
  id TEXT PRIMARY KEY,
  sort_order INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  stock_qty INTEGER NOT NULL CHECK (stock_qty >= 0),
  is_active INTEGER NOT NULL CHECK (is_active IN (0,1))
);

CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  name TEXT NOT NULL,
  brand TEXT NOT NULL DEFAULT '',
  variant TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  image TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (order_id, product_id, variant),
  FOREIGN KEY (order_id) REFERENCES orders(id)
);

CREATE INDEX IF NOT EXISTS idx_catalog_products_sort ON catalog_products(sort_order);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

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
  UPDATE catalog_products SET stock_qty = stock_qty - NEW.qty WHERE id = NEW.product_id;
END;

CREATE TRIGGER IF NOT EXISTS cancelled_order_restore_stock
AFTER UPDATE OF status ON orders
WHEN OLD.status <> 'cancelled' AND NEW.status = 'cancelled'
BEGIN
  UPDATE catalog_products
  SET stock_qty = stock_qty + COALESCE((SELECT SUM(qty) FROM order_items WHERE order_id = NEW.id AND product_id = catalog_products.id), 0)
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
  SET stock_qty = stock_qty - COALESCE((SELECT SUM(qty) FROM order_items WHERE order_id = NEW.id AND product_id = catalog_products.id), 0)
  WHERE id IN (SELECT product_id FROM order_items WHERE order_id = NEW.id);
END;
