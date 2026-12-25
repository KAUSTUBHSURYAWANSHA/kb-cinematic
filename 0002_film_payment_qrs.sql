CREATE TABLE IF NOT EXISTS film_payment_qrs (
  film_id TEXT PRIMARY KEY REFERENCES films(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
