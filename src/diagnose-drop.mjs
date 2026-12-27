// 自动流量暴跌诊断：
// 1. 拉取近 90 天每日 GSC 数据，自动定位点击断崖下跌的拐点日；
// 2. 对比拐点前后周期，揪出跌幅最大的 Top 10 页面与 Top 15 搜索词；
// 3. 对跌幅最严重的 Top N 页面自动调用 Google URL Inspection API 核实索引/robots/canonical 状态；
// 4. 自动交叉对照 context/changelog.md（近期改版）与 data/latest/gsc-genai.json（AI 截流信号）。
// 用法：npm run diagnose-drop -- <siteId> [--days 90] [--inspect-limit 5]
import fs from 'node:fs';
import path from 'node:path';
import { isMainModule } from './lib/cli.mjs';
import { entryMatchesSite, parseChangelogEntries } from './lib/changelog.mjs';
import { fetchGscDaily, fetchGscRows, inspectGscUrl } from './lib/google.mjs';
import { resolveGoogleToken } from './lib/google-oauth.mjs';

const readJsonSafe = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const dayStr = (d) => d.toISOString().slice(0, 10);
const addDays = (isoDate, delta) => {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return dayStr(d);
};
const round2 = (n) => Number(Number(n || 0).toFixed(2));
const round3 = (n) => Number(Number(n || 0).toFixed(3));

/**
 * 在按日期排序的 GSC 每日序列中，扫描寻找持续下跌最显著的拐点日。
 * 用滑动窗口（默认前 14 天 vs 后 14 天，样本不足时自动缩到 7 天）寻找最大点击降幅。
 */
export function detectDropPoint(dailyRows = [], { minWindow = 7, maxWindow = 14 } = {}) {
  const rows = [...dailyRows].filter((r) => r?.date).sort((a, b) => a.date.localeCompare(b.date));
  if (rows.length < minWindow * 2) {
    return {
      detected: false,
      reason: 'insufficient_daily_data',
      daysAvailable: rows.length,
      dropDate: null,
      preWindow: null,
      postWindow: null,
    };
  }

  const win = Math.min(maxWindow, Math.floor(rows.length / 2));
  const avg = (slice, key) => slice.reduce((s, r) => s + (r[key] || 0), 0) / slice.length;

  let best = null;
  for (let i = win; i <= rows.length - win; i++) {
    const pre = rows.slice(i - win, i);
    const post = rows.slice(i, i + win);
    const preAvgClicks = avg(pre, 'clicks');
    const postAvgClicks = avg(post, 'clicks');
    const preAvgImp = avg(pre, 'impressions');
    const postAvgImp = avg(post, 'impressions');
    const clickDelta = postAvgClicks - preAvgClicks;
    if (clickDelta >= 0 || preAvgClicks < 1) continue;
    const dropPct = (preAvgClicks - postAvgClicks) / preAvgClicks;
    // 综合绝对跌幅和相对跌幅，避免 1->0 的噪声盖过真正的暴跌
    const score = (preAvgClicks - postAvgClicks) * dropPct;
    if (!best || score > best.score) {
      best = {
        score,
        dropDate: rows[i].date,
        windowDays: win,
        preWindow: [pre[0].date, pre[pre.length - 1].date],
        postWindow: [post[0].date, post[post.length - 1].date],
        preAvgClicks: round2(preAvgClicks),
        postAvgClicks: round2(postAvgClicks),
        clickDropPct: round3(dropPct),
        preAvgImpressions: round2(preAvgImp),
        postAvgImpressions: round2(postAvgImp),
        impDropPct: preAvgImp > 0 ? round3((preAvgImp - postAvgImp) / preAvgImp) : 0,
      };
    }
  }

  if (!best || best.clickDropPct < 0.15) {
    const half = Math.min(28, Math.floor(rows.length / 2));
    const pre = rows.slice(rows.length - half * 2, rows.length - half);
    const post = rows.slice(rows.length - half);
    const preAvgClicks = avg(pre, 'clicks');
    const postAvgClicks = avg(post, 'clicks');
    return {
      detected: false,
      reason: 'no_sharp_drop',
      daysAvailable: rows.length,
      dropDate: post[0].date,
      windowDays: half,
      preWindow: [pre[0].date, pre[pre.length - 1].date],
      postWindow: [post[0].date, post[post.length - 1].date],
      preAvgClicks: round2(preAvgClicks),
      postAvgClicks: round2(postAvgClicks),
      clickDropPct: preAvgClicks > 0 ? round3((preAvgClicks - postAvgClicks) / preAvgClicks) : 0,
    };
  }

  const { score: _score, ...result } = best;
  return { detected: true, daysAvailable: rows.length, ...result };
}

/** 对比前后两段 query×page 数据，按 page 或 query 聚合找出点击跌幅最大的条目 */
export function rankLosers(preRows = [], postRows = [], { keyField = 'page', limit = 10 } = {}) {
  const aggregate = (rows) => {
    const map = new Map();
    for (const r of rows) {
      const key = String(r?.[keyField] || '').trim();
      if (!key) continue;
      const acc = map.get(key) || { key, clicks: 0, impressions: 0, posWeighted: 0, posImp: 0 };
      acc.clicks += r.clicks || 0;
      acc.impressions += r.impressions || 0;
      if (typeof r.position === 'number' && (r.impressions || 0) > 0) {
        acc.posWeighted += r.position * r.impressions;
        acc.posImp += r.impressions;
      }
      map.set(key, acc);
    }
    return map;
  };

  const preMap = aggregate(preRows);
  const postMap = aggregate(postRows);
  const losers = [];

  for (const [key, pre] of preMap.entries()) {
    const post = postMap.get(key) || { clicks: 0, impressions: 0, posWeighted: 0, posImp: 0 };
    const clickDelta = post.clicks - pre.clicks;
    if (clickDelta >= 0) continue;
    const prePos = pre.posImp > 0 ? round2(pre.posWeighted / pre.posImp) : null;
    const postPos = post.posImp > 0 ? round2(post.posWeighted / post.posImp) : null;
    losers.push({
      [keyField]: key,
      preClicks: pre.clicks,
      postClicks: post.clicks,
      clickDelta,
      clickDropPct: pre.clicks > 0 ? round3((pre.clicks - post.clicks) / pre.clicks) : 0,
      preImpressions: pre.impressions,
      postImpressions: post.impressions,
      impDelta: post.impressions - pre.impressions,
      prePosition: prePos,
      postPosition: postPos,
      posDelta: prePos !== null && postPos !== null ? round2(postPos - prePos) : null,
    });
  }

  return losers
    .sort((a, b) => a.clickDelta - b.clickDelta || b.preClicks - a.preClicks)
    .slice(0, limit);
}

/** 从 context/changelog.md 提取拐点前 lookbackDays 天内的改动记录（支持按站点隔离） */
export function findRecentChangelogEntries(
  changelogText = '',
  dropDate,
  { lookbackDays = 14, domain = '', siteId = '', knownSites = [], allowUnscoped = undefined } = {},
) {
  if (!dropDate || !changelogText) return [];
  const start = addDays(dropDate, -lookbackDays);
  const parsed = parseChangelogEntries(changelogText, { knownSites });
  const hasSiteFilter = Boolean(domain || siteId);
  const fallbackUnscoped = allowUnscoped !== undefined
    ? Boolean(allowUnscoped)
    : (!Array.isArray(knownSites) || knownSites.length <= 1);
  const entries = [];
  for (const item of parsed) {
    if (item.date < start || item.date > dropDate) continue;
    if (hasSiteFilter && !entryMatchesSite(item, { domain, siteId, allowUnscoped: fallbackUnscoped })) {
      continue;
    }
    entries.push({ date: item.date, summary: item.summary });
  }
  return entries;
}

/** 综合 URL Inspection 索引状态、近期改版日志、AI 展示截流信号，输出最可能的暴跌归因 */
export function correlateDropCauses({ dropInfo = {}, topLosingPages = [], inspections = [], changelogEntries = [], genAiSite = null } = {}) {
  const causes = [];
  const nextSteps = [];

  const inspectionErrors = inspections.filter((i) => Boolean(i?.error));
  const validInspections = inspections.filter((i) => i && !i.error);
  const indexingIssues = validInspections.filter((i) =>
    i.verdict !== 'PASS' || i.robotsTxtState === 'DISALLOWED' || (i.pageFetchState && i.pageFetchState !== 'SUCCESSFUL') || i.canonicalMismatch
  );
  const indexFullyVerified = validInspections.length > 0 && inspectionErrors.length === 0;
  const inspectionSummary = {
    total: inspections.length,
    checked: validInspections.length,
    passed: validInspections.length - indexingIssues.length,
    issues: indexingIssues.length,
    failed: inspectionErrors.length,
  };

  if (indexingIssues.length > 0) {
    causes.push({
      type: 'indexing_or_technical',
      severity: 'high',
      summary: `${indexingIssues.length}/${validInspections.length} inspected top losing page(s) have indexing, fetch, robots, or canonical issues.`,
      affectedUrls: indexingIssues.map((i) => ({
        url: i.url,
        verdict: i.verdict,
        coverageState: i.coverageState,
        robotsTxtState: i.robotsTxtState,
        pageFetchState: i.pageFetchState,
        canonicalMismatch: i.canonicalMismatch,
        googleCanonical: i.googleCanonical,
      })),
    });
    nextSteps.push('Fix robots.txt / noindex / HTTP status / canonical mismatch on affected losing pages, then re-request indexing via `npm run indexnow`.');
  }

  if (inspectionErrors.length > 0) {
    const sampleErr = String(inspectionErrors[0].error || 'unknown error').slice(0, 120);
    causes.push({
      type: 'index_inspection_failed',
      severity: validInspections.length === 0 ? 'high' : 'medium',
      summary: `${inspectionErrors.length}/${inspections.length} URL Inspection check(s) failed (${sampleErr}); indexing status is unverified and cannot be ruled out.`,
      failedUrls: inspectionErrors.map((i) => ({ url: i.url, error: i.error })),
    });
    nextSteps.push('Verify Search Console property permissions for URL Inspection (check HTTP 403 / siteUrl match) or inspect top losing URLs manually in Search Console before ruling out indexing failures.');
  }

  if (changelogEntries.length > 0) {
    causes.push({
      type: 'recent_site_change',
      severity: 'medium',
      summary: `${changelogEntries.length} changelog edit(s) occurred within 14 days before drop date ${dropInfo.dropDate}.`,
      entries: changelogEntries,
    });
    nextSteps.push('Diff the recently edited page(s) against previous revisions to check for accidental word-count drops, Title/H1 changes, or removed JSON-LD.');
  }

  const losingPageSet = new Set(topLosingPages.map((p) => p.page));
  const aiImpactedPages = (genAiSite?.highImpLowCtrPages || []).filter((p) => losingPageSet.has(p.page));
  const flatImpButClickDrop =
    typeof dropInfo.clickDropPct === 'number' && dropInfo.clickDropPct >= 0.2 &&
    typeof dropInfo.impDropPct === 'number' && dropInfo.impDropPct < 0.1;

  if (aiImpactedPages.length > 0 || flatImpButClickDrop) {
    causes.push({
      type: 'ctr_or_ai_cannibalization',
      severity: 'medium',
      summary: aiImpactedPages.length > 0
        ? `${aiImpactedPages.length} top losing page(s) show high Google Generative AI impressions with low AI CTR.`
        : 'Clicks dropped sharply while impressions stayed relatively flat — likely SERP layout / AI Overviews CTR compression or weaker snippets.',
      affectedPages: aiImpactedPages.map((p) => ({ page: p.page, aiImpressions: p.aiImpressions, aiClicks: p.aiClicks, aiCtr: p.aiCtr })),
    });
    nextSteps.push('Review live SERP for top losing queries; sharpen Titles/Meta and add interactive value (calculators, comparisons, downloadable specs) that AI summaries cannot replace.');
  }

  const positionDrops = topLosingPages.filter((p) => typeof p.posDelta === 'number' && p.posDelta >= 3);
  if (positionDrops.length > 0 && indexingIssues.length === 0) {
    const indexNote = indexFullyVerified
      ? 'despite passing index inspection (likely algorithm update or stronger competitors)'
      : 'with index status unverified (verify indexing first, then check algorithm updates or stronger competitors)';
    causes.push({
      type: 'ranking_loss',
      severity: 'high',
      summary: `${positionDrops.length} top losing page(s) lost ≥3 average positions ${indexNote}.`,
      pages: positionDrops.slice(0, 5).map((p) => ({ page: p.page, prePosition: p.prePosition, postPosition: p.postPosition, posDelta: p.posDelta })),
    });
    nextSteps.push('Compare top losing pages against current top-3 SERP competitors (or run `npm run competitor-gap`) and refresh outdated sections/dates.');
  }

  if (causes.length === 0) {
    causes.push({
      type: 'seasonal_or_demand_shift',
      severity: 'low',
      summary: indexFullyVerified
        ? 'No indexing failures, recent changelog edits, or sharp ranking collapse detected; check seasonality or broader search demand changes.'
        : 'Index inspection was not run; no recent changelog edits or sharp ranking collapse detected. Verify indexing status and check seasonality or broader search demand changes.',
    });
  }

  return { inspectionSummary, likelyCauses: causes, nextSteps };
}

function parseCli(argv) {
  const opts = { siteId: '', days: 90, inspectLimit: 5, searchType: 'web' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--days') opts.days = Math.min(Math.max(28, parseInt(argv[++i] || '90', 10) || 90), 180);
    else if (a === '--inspect-limit') opts.inspectLimit = Math.min(Math.max(0, parseInt(argv[++i] || '5', 10) || 5), 20);
    else if (a === '--type') opts.searchType = argv[++i] || 'web';
    else if (!a.startsWith('--') && !opts.siteId) opts.siteId = a;
  }
  return opts;
}

async function main() {
  try { process.loadEnvFile('.env'); } catch { /* 没有 .env */ }
  const opts = parseCli(process.argv.slice(2));
  if (!opts.siteId) {
    console.error('Usage: npm run diagnose-drop -- <siteId> [--days 90] [--inspect-limit 5] [--type web]');
    process.exit(1);
  }

  const sites = readJsonSafe(fs.existsSync('sites.json') ? 'sites.json' : 'sites.example.json', []);
  const site = sites.find((s) => s.id === opts.siteId || s.domain === opts.siteId);
  if (!site) {
    console.error(`Site "${opts.siteId}" not found in sites.json`);
    process.exit(1);
  }

  const googleToken = site.gscSiteUrl ? await resolveGoogleToken() : null;

  let mode = 'offline_raw';
  let dropInfo;
  let preRows = [];
  let postRows = [];
  const inspections = [];

  if (googleToken) {
    mode = 'live_api';
    const endDate = dayStr(new Date(Date.now() - 3 * 86400_000));
    const startDate = addDays(endDate, -(opts.days - 1));
    const daily = await fetchGscDaily({ token: googleToken, siteUrl: site.gscSiteUrl, startDate, endDate, searchType: opts.searchType });
    dropInfo = detectDropPoint(daily);

    if (dropInfo.preWindow && dropInfo.postWindow) {
      [preRows, postRows] = await Promise.all([
        fetchGscRows({ token: googleToken, siteUrl: site.gscSiteUrl, startDate: dropInfo.preWindow[0], endDate: dropInfo.preWindow[1], searchType: opts.searchType, maxPages: 2 }),
        fetchGscRows({ token: googleToken, siteUrl: site.gscSiteUrl, startDate: dropInfo.postWindow[0], endDate: dropInfo.postWindow[1], searchType: opts.searchType, maxPages: 2 }),
      ]);
    }
  } else {
    preRows = readJsonSafe(path.resolve(`data/raw/${site.id}-gsc-prev90d.json`), []);
    postRows = readJsonSafe(path.resolve(`data/raw/${site.id}-gsc-90d.json`), []);
    dropInfo = {
      detected: preRows.length > 0 && postRows.length > 0,
      reason: 'offline_90d_vs_prev90d_fallback',
      dropDate: new Date().toISOString().slice(0, 10),
      preWindow: null,
      postWindow: null,
    };
  }

  const topLosingPages = rankLosers(preRows, postRows, { keyField: 'page', limit: 10 });
  const topLosingQueries = rankLosers(preRows, postRows, { keyField: 'query', limit: 15 });

  if (googleToken && opts.inspectLimit > 0) {
    for (const p of topLosingPages.slice(0, opts.inspectLimit)) {
      try {
        inspections.push(await inspectGscUrl({ token: googleToken, siteUrl: site.gscSiteUrl, inspectionUrl: p.page }));
      } catch (err) {
        inspections.push({ url: p.page, error: String(err?.message || err).slice(0, 180) });
      }
    }
  }

  const changelogText = fs.existsSync('context/changelog.md') ? fs.readFileSync('context/changelog.md', 'utf8') : '';
  const changelogEntries = findRecentChangelogEntries(changelogText, dropInfo.dropDate, {
    domain: site.domain,
    siteId: site.id,
    knownSites: sites,
  });
  const genAiAll = readJsonSafe(path.resolve('data/latest/gsc-genai.json'), []);
  const genAiSite = Array.isArray(genAiAll) ? genAiAll.find((g) => g.siteId === site.id) : null;

  const correlation = correlateDropCauses({ dropInfo, topLosingPages, inspections, changelogEntries, genAiSite });

  const report = {
    generatedAt: new Date().toISOString(),
    siteId: site.id,
    domain: site.domain,
    searchType: opts.searchType,
    mode,
    dropInfo,
    topLosingPages,
    topLosingQueries,
    inspections,
    changelogEntries,
    ...correlation,
  };

  fs.mkdirSync('data/latest', { recursive: true });
  const out = path.resolve('data/latest', `${site.id}-drop-diagnosis.json`);
  fs.writeFileSync(out, JSON.stringify(report, null, 2));

  console.log(`Drop diagnosis for ${site.domain} (${mode}):`);
  console.log(`- Drop point: ${dropInfo.dropDate || 'N/A'} (detected=${dropInfo.detected}, click drop=${dropInfo.clickDropPct != null ? `${Math.round(dropInfo.clickDropPct * 100)}%` : 'N/A'})`);
  console.log(`- Top losing pages: ${topLosingPages.length}, inspected: ${inspections.length}`);
  for (const c of correlation.likelyCauses) {
    console.log(`- [${c.severity}] ${c.type}: ${c.summary}`);
  }
  console.log(`Saved full report -> ${out}`);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => { console.error(String(err?.message || err)); process.exit(1); });
}
