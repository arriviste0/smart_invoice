-- The database only stores anonymous device IDs and access state.
CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('pending', 'active', 'revoked')),
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'developer')),
  platform TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  approved_at TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_devices_status_last_seen ON devices(status, last_seen DESC);
