// 汇总各站 GSC 近 90 天每日趋势（Clicks / Impressions / CTR / Avg Position），
// 生成给本地看板原生 SVG 趋势图使用的 data/latest/gsc-daily.json，并提取同期 changelog 改版标记。
import { entryMatchesSite, parseChangelogEntries } from './changelog.mjs';

const round2 = (n) => Number(Number(n || 0).toFixed(2));
const round4 = (n) => Number(Number(n || 0).toFixed(4));

function addDaysIso(isoDate, delta) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function diffDaysIso(startIso, endIso) {
  const a = Date.parse(`${startIso}T00:00:00Z`);
  const b = Date.parse(`${endIso}T00:00:00Z`);
  return Math.round((b - a) / 86400_000);
}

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

/**
 * 按自然日截取最近 rangeDays 天（以最后一天为终点），补齐无流量缺口日（missing: true）。
 * 避免小站或断流期用 Array.slice(-7) 实际跨越十几个自然日。
 */
export function sliceCalendarWindow(days = [], rangeDays = 90) {
  const norm = normalizeDailyRows(days);
  if (norm.length === 0) return [];
  const win = Math.max(1, Math.round(Number(rangeDays) || 90));
  const byDate = new Map(norm.map((d) => [d.date, d]));
  const endDate = norm[norm.length - 1].date;
  const earliest = norm[0].date;
  const targetStart = addDaysIso(endDate, -(win - 1));
  const startDate = targetStart < earliest ? earliest : targetStart;
  const span = diffDaysIso(startDate, endDate);
  const out = [];
  for (let i = 0; i <= span; i++) {
    const date = addDaysIso(startDate, i);
    const hit = byDate.get(date);
    out.push(hit || { date, clicks: 0, impressions: 0, ctr: 0, position: null, missing: true });
  }
  return out;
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

/**
 * 按自然日计算近 windowDays 天 vs 前 windowDays 天环比（如 7d / 28d）。
 * 数据跨度不足 2 * windowDays 个自然日时，只返回当前期汇总，环比差值置 null 避免误导。
 */
export function summarizePeriodComparison(days = [], windowDays = 7) {
  const norm = normalizeDailyRows(days);
  const win = Math.max(1, Math.round(Number(windowDays) || 7));
  if (norm.length === 0) {
    return {
      windowDays: win,
      available: false,
      clicks: 0,
      prevClicks: null,
      clickDelta: null,
      clickDeltaPct: null,
      impressions: 0,
      prevImpressions: null,
      impDelta: null,
      impDeltaPct: null,
      ctr: 0,
      prevCtr: null,
      avgPosition: null,
      prevAvgPosition: null,
    };
  }
  const byDate = new Map(norm.map((d) => [d.date, d]));
  const endDate = norm[norm.length - 1].date;
  const earliest = norm[0].date;
  const curStart = addDaysIso(endDate, -(win - 1));
  const prevEnd = addDaysIso(curStart, -1);
  const prevStart = addDaysIso(prevEnd, -(win - 1));

  const collect = (s, e) => {
    const arr = [];
    const span = diffDaysIso(s, e);
    for (let i = 0; i <= span; i++) {
      const dt = addDaysIso(s, i);
      arr.push(byDate.get(dt) || { date: dt, clicks: 0, impressions: 0, ctr: 0, position: null, missing: true });
    }
    return summarizeDailySeries(arr);
  };

  const cur = collect(curStart < earliest ? earliest : curStart, endDate);
  const hasPrev = earliest <= prevStart;
  if (!hasPrev) {
    return {
      windowDays: win,
      available: false,
      clicks: cur.clicks,
      prevClicks: null,
      clickDelta: null,
      clickDeltaPct: null,
      impressions: cur.impressions,
      prevImpressions: null,
      impDelta: null,
      impDeltaPct: null,
      ctr: cur.ctr,
      prevCtr: null,
      avgPosition: cur.avgPosition,
      prevAvgPosition: null,
    };
  }

  const prev = collect(prevStart, prevEnd);
  const clickDelta = cur.clicks - prev.clicks;
  const impDelta = cur.impressions - prev.impressions;
  return {
    windowDays: win,
    available: true,
    clicks: cur.clicks,
    prevClicks: prev.clicks,
    clickDelta,
    clickDeltaPct: prev.clicks > 0 ? round4(clickDelta / prev.clicks) : null,
    impressions: cur.impressions,
    prevImpressions: prev.impressions,
    impDelta,
    impDeltaPct: prev.impressions > 0 ? round4(impDelta / prev.impressions) : null,
    ctr: cur.ctr,
    prevCtr: prev.ctr,
    avgPosition: cur.avgPosition,
    prevAvgPosition: prev.avgPosition,
  };
}

/** 从 context/changelog.md 提取落在 [startDate, endDate] 区间内的改版标记（支持按站点过滤） */
export function extractChangelogMarkers(
  changelogText = '',
  startDate = '',
  endDate = '',
  { domain = '', siteId = '', knownSites = [], allowUnscoped = false } = {},
) {
  if (!changelogText) return [];
  const parsed = parseChangelogEntries(changelogText, { knownSites });
  const hasSiteFilter = Boolean(domain || siteId);
  const markers = [];
  for (const item of parsed) {
    if (startDate && item.date < startDate) continue;
    if (endDate && item.date > endDate) continue;
    if (hasSiteFilter && !entryMatchesSite(item, { domain, siteId, allowUnscoped })) continue;
    markers.push({ date: item.date, summary: item.summary.slice(0, 140) });
  }
  return markers.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 构建 data/latest/gsc-daily.json：
 * - sites: 每站的每日序列、实际数据起止日、90d 汇总、7d/28d 自然日环比及本站专属 changelog 标记
 * - aggregateDays: 全站按日合并后的总 clicks / impressions / ctr / 加权均排名
 * - changelog: 落在时间范围内的改版记录，用于在全站趋势图上画竖线标注
 */
export function buildGscDailyReport({ sitesData = [], changelogText = '', generatedAt = new Date().toISOString() } = {}) {
  const sites = [];
  const aggMap = new Map();
  const knownSites = (Array.isArray(sitesData) ? sitesData : []).map((s) => ({
    siteId: s?.siteId || '',
    domain: s?.domain || '',
  }));
  const allowUnscopedPerSite = knownSites.length <= 1;

  for (const entry of Array.isArray(sitesData) ? sitesData : []) {
    const days = normalizeDailyRows(entry?.days);
    const siteStartDate = days[0]?.date || null;
    const siteEndDate = days[days.length - 1]?.date || null;
    const siteChangelog = siteStartDate && siteEndDate
      ? extractChangelogMarkers(changelogText, siteStartDate, siteEndDate, {
        domain: entry?.domain || '',
        siteId: entry?.siteId || '',
        knownSites,
        allowUnscoped: allowUnscopedPerSite,
      })
      : [];
    sites.push({
      siteId: entry?.siteId || '',
      domain: entry?.domain || '',
      ...(entry?.dataSource ? { dataSource: entry.dataSource } : {}),
      ...(entry?.error ? { error: entry.error } : {}),
      startDate: siteStartDate,
      endDate: siteEndDate,
      days,
      totals: summarizeDailySeries(days),
      compare7d: summarizePeriodComparison(days, 7),
      compare28d: summarizePeriodComparison(days, 28),
      changelog: siteChangelog,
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
  const changelog = startDate && endDate ? extractChangelogMarkers(changelogText, startDate, endDate, { knownSites }) : [];

  return {
    generatedAt,
    startDate: startDate || null,
    endDate: endDate || null,
    totals: summarizeDailySeries(aggregateDays),
    compare7d: summarizePeriodComparison(aggregateDays, 7),
    compare28d: summarizePeriodComparison(aggregateDays, 28),
    aggregateDays,
    sites,
    changelog,
  };
}
