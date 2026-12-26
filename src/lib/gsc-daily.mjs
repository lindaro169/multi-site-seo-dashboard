// 汇总各站 GSC 近 90 天每日趋势（Clicks / Impressions / CTR / Avg Position），
// 生成给本地看板原生 SVG 趋势图使用的 data/latest/gsc-daily.json，并提取同期 changelog 改版标记。

const round2 = (n) => Number(Number(n || 0).toFixed(2));
const round4 = (n) => Number(Number(n || 0).toFixed(4));

/** 清洗并按日期升序去重单站每日序列 */
export function normalizeDailyRows(rows = []) {
  const byDate = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const date = String(r?.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const clicks = Math.max(0, Number(r.clicks || 0) || 0);
    const impressions = Math.max(0, Number(r.impressions || 0) || 0);
    const ctr = typeof r.ctr === 'number' && Number.isFinite(r.ctr)
      ? round4(r.ctr)
      : (impressions > 0 ? round4(clicks / impressions) : 0);
    const position = typeof r.position === 'number' && Number.isFinite(r.position)
      ? round2(r.position)
      : null;
    byDate.set(date, { date, clicks, impressions, ctr, position });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** 计算一段每日序列的汇总指标（点击、曝光、CTR、按曝光加权平均排名） */
export function summarizeDailySeries(days = []) {
  const list = Array.isArray(days) ? days : [];
  let clicks = 0;
  let impressions = 0;
  let posWeighted = 0;
  let posImp = 0;
  for (const d of list) {
    const c = Number(d?.clicks || 0) || 0;
    const imp = Number(d?.impressions || 0) || 0;
    clicks += c;
    impressions += imp;
    if (typeof d?.position === 'number' && imp > 0) {
      posWeighted += d.position * imp;
      posImp += imp;
    }
  }
  return {
    daysCount: list.length,
    clicks,
    impressions,
    ctr: impressions > 0 ? round4(clicks / impressions) : 0,
    avgPosition: posImp > 0 ? round2(posWeighted / posImp) : null,
  };
}

/** 从 context/changelog.md 提取落在 [startDate, endDate] 区间内的改版标记 */
export function extractChangelogMarkers(changelogText = '', startDate = '', endDate = '') {
  if (!changelogText) return [];
  const markers = [];
  for (const rawLine of String(changelogText).split(/\r?\n/)) {
    const m = rawLine.match(/\[(\d{4}-\d{2}-\d{2})\]\s*(.*)/);
    if (!m) continue;
    const [, date, summary] = m;
    if (startDate && date < startDate) continue;
    if (endDate && date > endDate) continue;
    const text = summary.trim();
    if (text) markers.push({ date, summary: text.slice(0, 140) });
  }
  return markers.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 构建 data/latest/gsc-daily.json：
 * - sites: 每站的每日序列及 90d 汇总
 * - aggregateDays: 全站按日合并后的总 clicks / impressions / ctr / 加权均排名
 * - changelog: 落在时间范围内的改版记录，用于在趋势图上画竖线标注
 */
export function buildGscDailyReport({ sitesData = [], changelogText = '', generatedAt = new Date().toISOString() } = {}) {
  const sites = [];
  const aggMap = new Map();

  for (const entry of Array.isArray(sitesData) ? sitesData : []) {
    const days = normalizeDailyRows(entry?.days);
    sites.push({
      siteId: entry?.siteId || '',
      domain: entry?.domain || '',
      days,
      totals: summarizeDailySeries(days),
    });

    for (const d of days) {
      const acc = aggMap.get(d.date) || { date: d.date, clicks: 0, impressions: 0, posWeighted: 0, posImp: 0 };
      acc.clicks += d.clicks;
      acc.impressions += d.impressions;
      if (typeof d.position === 'number' && d.impressions > 0) {
        acc.posWeighted += d.position * d.impressions;
        acc.posImp += d.impressions;
      }
      aggMap.set(d.date, acc);
    }
  }

  const aggregateDays = [...aggMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((a) => ({
      date: a.date,
      clicks: a.clicks,
      impressions: a.impressions,
      ctr: a.impressions > 0 ? round4(a.clicks / a.impressions) : 0,
      position: a.posImp > 0 ? round2(a.posWeighted / a.posImp) : null,
    }));

  const startDate = aggregateDays[0]?.date || '';
  const endDate = aggregateDays[aggregateDays.length - 1]?.date || '';
  const changelog = startDate && endDate ? extractChangelogMarkers(changelogText, startDate, endDate) : [];

  return {
    generatedAt,
    startDate: startDate || null,
    endDate: endDate || null,
    totals: summarizeDailySeries(aggregateDays),
    aggregateDays,
    sites,
    changelog,
  };
}
