-- Dedicated disposable simulation database only. Run once on an empty file.
CREATE TABLE simulation_jobs (
  card TEXT PRIMARY KEY NOT NULL,
  action TEXT NOT NULL,
  customer TEXT NOT NULL,
  binding TEXT NOT NULL,
  params TEXT NOT NULL,
  target TEXT NOT NULL,
  expires INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('success','lost_response','reject','unresolved')),
  result TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TEXT
);
-- Count actual simulated effects independently of the unique job key.
CREATE TABLE simulation_effects (
  card TEXT NOT NULL REFERENCES simulation_jobs(card),
  receipt TEXT NOT NULL
);
