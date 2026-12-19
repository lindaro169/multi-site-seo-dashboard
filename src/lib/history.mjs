// 轻量零数据库历史快照（JSONL）：每次 fetch 按日写入/覆盖当天一行，看板据此展示复利爬坡趋势。
import fs from 'node:fs';
import path from 'node:path';

export function readSiteHistory(historyDir, siteId, { limit = 26 } = {}) {
  const file = path.join(historyDir, `${siteId}.jsonl`);
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  const byDate = new Map();
  for (const line of lines) {
    try {
      const row = JSON.parse(line);
      if (row?.date) byDate.set(row.date, row);
    } catch { /* ignore malformed line */ }
  }
  return [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-limit);
}

/** 写入或更新当天的快照行（同一天重复 fetch 不会产生重复行） */
export function recordSiteSnapshot(historyDir, siteId, snapshot) {
  fs.mkdirSync(historyDir, { recursive: true });
  const date = snapshot.date || new Date().toISOString().slice(0, 10);
  const existing = readSiteHistory(historyDir, siteId, { limit: 365 });
  const byDate = new Map(existing.map((r) => [r.date, r]));
  byDate.set(date, { ...snapshot, date });
  const ordered = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const file = path.join(historyDir, `${siteId}.jsonl`);
  fs.writeFileSync(file, ordered.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return ordered;
}

const delta = (curr, prev) =>
  typeof curr === 'number' && typeof prev === 'number' ? Number((curr - prev).toFixed(3)) : null;

/** 生成看板展示用的站点趋势摘要（最新值 + 与上一快照/最早快照的差值 + 近 14 点序列） */
export function summarizeHistoryTrend(siteId, domain, rows = []) {
  const latest = rows.length ? rows[rows.length - 1] : null;
  const prev = rows.length >= 2 ? rows[rows.length - 2] : null;
  const first = rows.length >= 2 ? rows[0] : null;
  return {
    siteId,
    domain,
    pointsCount: rows.length,
    latestDate: latest?.date || null,
    firstDate: first?.date || latest?.date || null,
    latest,
    deltaVsPrev: latest && prev ? {
      avgPosition: delta(latest.avgPosition, prev.avgPosition),
      gscPagesWithImpressions: delta(latest.gscPagesWithImpressions, prev.gscPagesWithImpressions),
      genAiImpressions90d: delta(latest.genAiImpressions90d, prev.genAiImpressions90d),
      bingInIndex: delta(latest.bingInIndex, prev.bingInIndex),
      aiReferralVisitors7d: delta(latest.aiReferralVisitors7d, prev.aiReferralVisitors7d),
    } : null,
    deltaVsFirst: latest && first ? {
      avgPosition: delta(latest.avgPosition, first.avgPosition),
      gscPagesWithImpressions: delta(latest.gscPagesWithImpressions, first.gscPagesWithImpressions),
      genAiImpressions90d: delta(latest.genAiImpressions90d, first.genAiImpressions90d),
      bingInIndex: delta(latest.bingInIndex, first.bingInIndex),
      aiReferralVisitors7d: delta(latest.aiReferralVisitors7d, first.aiReferralVisitors7d),
    } : null,
    recentPoints: rows.slice(-14),
  };
}
