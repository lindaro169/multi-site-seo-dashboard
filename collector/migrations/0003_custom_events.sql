-- 转化事件：一行一次打点（表单提交、点击询盘等）。和页面访问分开存，不影响 PV/UV。
-- visitor_hash 与 page_events 同一算法，所以同一天同一访客的事件和访问路径可以对上；哈希次日即变，不能跨天追踪。
CREATE TABLE IF NOT EXISTS custom_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id TEXT NOT NULL,
  day TEXT NOT NULL,              -- UTC 日期 YYYY-MM-DD
  visitor_hash TEXT NOT NULL,
  event_name TEXT NOT NULL,
  path TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_custom_events_day_site ON custom_events (day, site_id);
