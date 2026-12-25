PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS films (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  client_name TEXT NOT NULL DEFAULT '',
  object_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  price_paise INTEGER NOT NULL CHECK (price_paise > 0),
  share_token TEXT NOT NULL UNIQUE,
  free_view_used INTEGER NOT NULL DEFAULT 0 CHECK (free_view_used IN (0, 1)),
  replay_credits INTEGER NOT NULL DEFAULT 0 CHECK (replay_credits >= 0),
  view_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  film_id TEXT NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  amount_paise INTEGER NOT NULL,
  utr_reference TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at TEXT
);

CREATE TABLE IF NOT EXISTS play_sessions (
  id TEXT PRIMARY KEY,
  film_id TEXT NOT NULL REFERENCES films(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS film_payment_qrs (
  film_id TEXT PRIMARY KEY REFERENCES films(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS payments_film_status ON payments(film_id, status);
CREATE INDEX IF NOT EXISTS play_sessions_expiry ON play_sessions(expires_at);
