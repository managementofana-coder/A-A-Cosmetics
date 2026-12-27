-- Safe, additive schema changes for per-product returns and damage tracking.
-- Existing orders and order_items remain intact.
ALTER TABLE order_items ADD COLUMN unit_cost INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost >= 0);
ALTER TABLE order_items ADD COLUMN unit_refund_price INTEGER NOT NULL DEFAULT 0 CHECK (unit_refund_price >= 0);

CREATE TABLE IF NOT EXISTS order_item_adjustments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  variant TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('return', 'damage')),
  qty INTEGER NOT NULL CHECK (qty > 0),
  refund_amount INTEGER NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
  cost_loss INTEGER NOT NULL DEFAULT 0 CHECK (cost_loss >= 0),
  created_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (order_id, product_id, variant)
    REFERENCES order_items(order_id, product_id, variant)
);

CREATE INDEX IF NOT EXISTS idx_order_item_adjustments_order
  ON order_item_adjustments(order_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS order_item_adjustment_guard
BEFORE INSERT ON order_item_adjustments
BEGIN
  SELECT CASE
    WHEN (SELECT status FROM orders WHERE id = NEW.order_id) <> 'delivered'
      THEN RAISE(ABORT, 'ORDER_NOT_DELIVERED')
    WHEN (SELECT qty FROM order_items
          WHERE order_id = NEW.order_id AND product_id = NEW.product_id AND variant = NEW.variant) IS NULL
      THEN RAISE(ABORT, 'ORDER_ITEM_NOT_FOUND')
    WHEN COALESCE((SELECT SUM(qty) FROM order_item_adjustments
          WHERE order_id = NEW.order_id AND product_id = NEW.product_id AND variant = NEW.variant), 0) + NEW.qty
         > (SELECT qty FROM order_items
            WHERE order_id = NEW.order_id AND product_id = NEW.product_id AND variant = NEW.variant)
      THEN RAISE(ABORT, 'ADJUSTMENT_QTY_EXCEEDED')
  END;
END;

CREATE TRIGGER IF NOT EXISTS order_item_return_restore_stock
AFTER INSERT ON order_item_adjustments
WHEN NEW.kind = 'return'
BEGIN
  UPDATE catalog_products
  SET stock_qty = stock_qty + NEW.qty
  WHERE id = NEW.product_id;
END;
