-- Ensure the feedback table exists before adding moderation status.
-- The API also creates this table lazily, so this supports fresh databases too.
CREATE TABLE IF NOT EXISTS customer_feedback (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  feedback TEXT NOT NULL,
  created_at TEXT NOT NULL
);

ALTER TABLE customer_feedback
  ADD COLUMN approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1));
