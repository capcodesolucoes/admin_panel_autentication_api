CREATE TABLE IF NOT EXISTS admin_sessions (
  id_hash text PRIMARY KEY,
  user_id text NOT NULL,
  email text NOT NULL,
  state text NOT NULL,
  access_sealed text NOT NULL,
  refresh_sealed text NOT NULL,
  csrf_token text NOT NULL,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL
);
