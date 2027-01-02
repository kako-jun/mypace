-- AI rate limit table for wordrot Workers AI cost/abuse caps (#110)
-- Fixed-window counters keyed by (scope, key); stale rows are cleaned up
-- opportunistically on each consume, like recent_posts.
CREATE TABLE IF NOT EXISTS ai_rate_limits (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (scope, key)
);
