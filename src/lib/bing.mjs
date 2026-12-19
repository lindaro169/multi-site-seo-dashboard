// Bing Webmaster API 收录与流量监控（免费 API Key）。
// 拉取 GetCrawlStats（收录页数与抓取错误，检测 14 天掉收录 >=20%）与 GetRankAndTrafficStats（7d/30d 点击曝光）。

const BING_API_BASE = 'https://ssl.bing.com/webmaster/api.svc/json';

/** 解析 Bing 返回的 Microsoft JSON 日期字符串，例如 "/Date(1734566400000-0800)/" */
export function parseBingDate(raw) {
  if (!raw) return '';
  const m = String(raw).match(/\/Date\((-?\d+)/);
  if (m) return new Date(Number(m[1])).toISOString().slice(0, 10);
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

async function bingGet(endpoint, { siteUrl, apiKey, fetchImpl = fetch }) {
  const qs = new URLSearchParams({ siteUrl, apikey: apiKey }).toString();
  const res = await fetchImpl(`${BING_API_BASE}/${endpoint}?${qs}`, {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    signal: AbortSignal.timeout(15_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Bing HTTP ${res.status}: ${json?.Message || json?.ErrorCode || 'request failed'}`);
  }
  return Array.isArray(json?.d) ? json.d : [];
}

/** 汇总 Bing 抓取/收录趋势与 7d/30d 搜索流量 */
export function summarizeBingStats({ crawlRows = [], trafficRows = [] } = {}) {
  const crawl = crawlRows
    .map((r) => ({
      date: parseBingDate(r.Date),
      inIndex: Number(r.InIndex || 0),
      inLinks: Number(r.InLinks || 0),
      crawledPages: Number(r.CrawledPages || 0),
      code2xx: Number(r.Code2xx || 0),
      code4xx: Number(r.Code4xx || 0),
      code5xx: Number(r.Code5xx || 0),
      crawlErrors: Number(r.CrawlErrors || 0),
    }))
    .filter((r) => r.date)
    .sort((a, b) => a.date.localeCompare(b.date));

  const latest = crawl.length ? crawl[crawl.length - 1] : null;
  const prev14 = crawl.length > 14 ? crawl[crawl.length - 15] : (crawl.length > 1 ? crawl[0] : null);
  const inIndex = latest ? latest.inIndex : null;
  const inIndexDelta14d = latest && prev14 ? latest.inIndex - prev14.inIndex : null;
  const inIndexDropPct14d =
    latest && prev14 && prev14.inIndex >= 10 && latest.inIndex < prev14.inIndex
      ? Number(((prev14.inIndex - latest.inIndex) / prev14.inIndex).toFixed(3))
      : 0;
  const indexDropAlert = inIndexDropPct14d >= 0.2;

  const traffic = trafficRows
    .map((r) => ({
      date: parseBingDate(r.Date),
      clicks: Number(r.Clicks || 0),
      impressions: Number(r.Impressions || 0),
    }))
    .filter((r) => r.date)
    .sort((a, b) => a.date.localeCompare(b.date));

  const sumLast = (arr, n) => arr.slice(-n).reduce(
    (acc, r) => ({ clicks: acc.clicks + r.clicks, impressions: acc.impressions + r.impressions }),
    { clicks: 0, impressions: 0 }
  );

  const last7d = sumLast(traffic, 7);
  const last30d = sumLast(traffic, 30);

  return {
    latestDate: latest?.date || null,
    inIndex,
    inIndexDelta14d,
    inIndexDropPct14d,
    indexDropAlert,
    inLinks: latest?.inLinks ?? null,
    crawledPagesLatest: latest?.crawledPages ?? null,
    crawlErrorsLatest: latest ? (latest.code4xx + latest.code5xx + latest.crawlErrors) : null,
    clicks7d: traffic.length ? last7d.clicks : null,
    impressions7d: traffic.length ? last7d.impressions : null,
    clicks30d: traffic.length ? last30d.clicks : null,
    impressions30d: traffic.length ? last30d.impressions : null,
    recentIndexTrend: crawl.slice(-14).map((r) => ({ date: r.date, inIndex: r.inIndex })),
  };
}

export async function fetchBingStats({ siteUrl, apiKey, fetchImpl = fetch } = {}) {
  if (!apiKey || !siteUrl) return null;
  const [crawlRows, trafficRows] = await Promise.all([
    bingGet('GetCrawlStats', { siteUrl, apiKey, fetchImpl }),
    bingGet('GetRankAndTrafficStats', { siteUrl, apiKey, fetchImpl }).catch(() => []),
  ]);
  return summarizeBingStats({ crawlRows, trafficRows });
}
