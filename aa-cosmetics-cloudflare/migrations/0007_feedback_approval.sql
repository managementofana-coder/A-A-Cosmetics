-- Keep customer feedback private until an administrator approves it.
ALTER TABLE customer_feedback
  ADD COLUMN approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1));
