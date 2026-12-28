CREATE TABLE key_usage (
  key_id TEXT NOT NULL REFERENCES api_keys(id),
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, day)
);
