-- 免 Cookie 访客统计：一行一次页面访问。不存 IP、不存完整 UA、不存查询参数。
CREATE TABLE IF NOT EXISTS page_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id TEXT NOT NULL,
  day TEXT NOT NULL,              -- UTC 日期 YYYY-MM-DD
  visitor_hash TEXT NOT NULL,     -- 每日加盐哈希，次日即变
  path TEXT NOT NULL,
  source TEXT NOT NULL,           -- direct / search / social / referral / ai:chatgpt ...
  referrer_host TEXT NOT NULL DEFAULT '',
  is_ai_source INTEGER NOT NULL DEFAULT 0,
  country TEXT NOT NULL DEFAULT '',
  os_browser TEXT NOT NULL DEFAULT '',
  screen TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_page_events_day_site ON page_events (day, site_id);
CREATE INDEX IF NOT EXISTS idx_page_events_site_visitor ON page_events (site_id, day, visitor_hash);
