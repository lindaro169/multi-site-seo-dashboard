import fs from 'node:fs';
import path from 'node:path';
import { isMainModule } from './lib/cli.mjs';
import { analyzeGenerativeAi, classifyOpportunities, mergeSnowballKeywords, normalizeSiteType, summarizeKeywordTrends } from './lib/gsc-rules.mjs';
import { fetchCloudflareBots } from './lib/cloudflare-bots.mjs';
import {
  fetchGa4Summary, fetchGscDaily, fetchGscGenerativeAi, fetchGscRows, fetchGscSitemaps,
  fetchJson, GSC_SEARCH_TYPES, gscWindows, summarizeGscSitemaps,
} from './lib/google.mjs';
import { buildGscDailyReport, normalizeDailyRows, summarizeDailySeries, summarizePeriodComparison } from './lib/gsc-daily.mjs';
import { detectDropPoint } from './diagnose-drop.mjs';
import { resolveGoogleToken } from './lib/google-oauth.mjs';
import { fetchClarityMultiDim } from './lib/clarity.mjs';
import { fetchBingStats } from './lib/bing.mjs';
import { analyzeBingAiPerformance, loadBingAiExports } from './lib/bing-ai.mjs';
import { checkGeoHygiene } from './lib/geo-hygiene.mjs';
import { recordSiteSnapshot, summarizeHistoryTrend } from './lib/history.mjs';
import { optimizationsFilePath, syncOptimizationsSnapshot } from './lib/optimizations.mjs';

const ISSUE_BUCKET_LIMIT = 100;
const QUESTION_GAPS_LIMIT = 100;

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2));
const errMsg = (e) => String(e?.message || e).slice(0, 200);

/**
 * 利用已拉取的 dailyTotals（date 维度，含匿名长尾词）与 query×page 汇总的差值，
 * 零额外 API 调用计算匿名化查询差额（clicks / impressions 及占比）。
 */
export function computeAnonymizedQueryGap(dailyTotals, queryPageSummary) {
  if (!dailyTotals || !dailyTotals.daysCount) {
    return {
      anonymizedClicks: null,
      anonymizedImpressions: null,
      anonymizedClickShare: null,
      anonymizedImpressionShare: null,
    };
  }
  const totalClicks = Math.max(0, Number(dailyTotals.clicks || 0) || 0);
  const totalImpressions = Math.max(0, Number(dailyTotals.impressions || 0) || 0);
  const queryClicks = Math.max(0, Number(queryPageSummary?.totalClicks || 0) || 0);
  const queryImpressions = Math.max(0, Number(queryPageSummary?.totalImpressions || 0) || 0);
  const anonymizedClicks = Math.max(0, totalClicks - queryClicks);
  const anonymizedImpressions = Math.max(0, totalImpressions - queryImpressions);
  return {
    anonymizedClicks,
    anonymizedImpressions,
    anonymizedClickShare: totalClicks > 0 ? Number((anonymizedClicks / totalClicks).toFixed(4)) : 0,
    anonymizedImpressionShare: totalImpressions > 0 ? Number((anonymizedImpressions / totalImpressions).toFixed(4)) : 0,
  };
}

async function fetchInternalMetrics(url, token) {
  if (!url) return null;
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return { error: `Metrics HTTP ${res.status}` };
  return res.json();
}

/** 免 Cookie 统计：从自己部署的收数 Worker 拉 7 天汇总 */
async function fetchCookielessStats() {
  const base = process.env.ANALYTICS_STATS_URL;
  if (!base) return null;
  return fetchJson(`${base.replace(/\/$/, '')}/api/stats?days=7`, {
    headers: { Authorization: `Bearer ${process.env.ANALYTICS_STATS_TOKEN || ''}` },
  }, { timeoutMs: 15_000 });
}

/** 有服务账号就自动拉 GSC（含 scope=generativeAi 和 sitemaps）写进 data/raw；没有就沿用手动放进去的文件 */
async function syncGsc(site, token, rawDir) {
  if (!token || !site.gscSiteUrl) {
    return {
      status: 'manual_files',
      dailyStatus: 'manual_files',
      dailyError: null,
      genAiStatus: 'manual_files',
      sitemapsStatus: 'manual_files',
      sitemapsError: null,
    };
  }
  const w = gscWindows();
  let dailyError = null;
  let sitemapsError = null;
  const [current, previous, daily, sitemaps] = await Promise.all([
    fetchGscRows({ token, siteUrl: site.gscSiteUrl, startDate: w.current[0], endDate: w.current[1] }),
    fetchGscRows({ token, siteUrl: site.gscSiteUrl, startDate: w.previous[0], endDate: w.previous[1] }),
    fetchGscDaily({ token, siteUrl: site.gscSiteUrl, startDate: w.current[0], endDate: w.current[1] }).catch((err) => {
      dailyError = errMsg(err);
      return null;
    }),
    fetchGscSitemaps({ token, siteUrl: site.gscSiteUrl }).catch((err) => {
      sitemapsError = errMsg(err);
      return null;
    }),
  ]);
  writeJson(path.join(rawDir, `${site.id}-gsc-90d.json`), current);
  writeJson(path.join(rawDir, `${site.id}-gsc-prev90d.json`), previous);
  if (Array.isArray(daily)) {
    writeJson(path.join(rawDir, `${site.id}-gsc-daily-90d.json`), daily);
  }
  if (Array.isArray(sitemaps)) {
    writeJson(path.join(rawDir, `${site.id}-gsc-sitemaps.json`), sitemaps);
  }
  const dailyStatus = dailyError
    ? `error: ${dailyError}`
    : (Array.isArray(daily) ? `api:${daily.length}_days` : 'unavailable');
  const sitemapsStatus = sitemapsError
    ? `error: ${sitemapsError}`
    : (Array.isArray(sitemaps) ? `api:${sitemaps.length}_sitemaps` : 'unavailable');

  let genAiStatus = 'unavailable';
  try {
    const [genCurrent, genPrevious] = await Promise.all([
      fetchGscGenerativeAi({ token, siteUrl: site.gscSiteUrl, startDate: w.current[0], endDate: w.current[1] }),
      fetchGscGenerativeAi({ token, siteUrl: site.gscSiteUrl, startDate: w.previous[0], endDate: w.previous[1] }).catch(() => null),
    ]);
    writeJson(path.join(rawDir, `${site.id}-gsc-genai-90d.json`), genCurrent);
    if (genPrevious) writeJson(path.join(rawDir, `${site.id}-gsc-genai-prev90d.json`), genPrevious);
    genAiStatus = genCurrent.available ? `api:${genCurrent.pages.length}_pages` : genCurrent.reason;
  } catch (err) {
    genAiStatus = `error: ${errMsg(err)}`;
  }

  const extraTypes = Array.isArray(site.gscSearchTypes)
    ? [...new Set(site.gscSearchTypes.map((t) => String(t || '').trim()).filter((t) => t && t !== 'web' && GSC_SEARCH_TYPES.includes(t)))]
    : [];
  const extraSearchTypes = [];
  for (const searchType of extraTypes) {
    try {
      const extraRows = await fetchGscRows({ token, siteUrl: site.gscSiteUrl, startDate: w.current[0], endDate: w.current[1], searchType, maxPages: 1 });
      const clicks = extraRows.reduce((s, r) => s + r.clicks, 0);
      const impressions = extraRows.reduce((s, r) => s + r.impressions, 0);
      const byPage = new Map();
      for (const r of extraRows) {
        if (!r.page) continue;
        const p = byPage.get(r.page) || { page: r.page, clicks: 0, impressions: 0 };
        p.clicks += r.clicks;
        p.impressions += r.impressions;
        byPage.set(r.page, p);
      }
      const entry = {
        searchType,
        clicks,
        impressions,
        ctr: impressions > 0 ? Number((clicks / impressions).toFixed(4)) : 0,
        topPages: [...byPage.values()].sort((a, b) => b.impressions - a.impressions).slice(0, 10),
      };
      if (searchType === 'webMultimodal' || searchType === 'discover') {
        const gen = await fetchGscGenerativeAi({ token, siteUrl: site.gscSiteUrl, startDate: w.current[0], endDate: w.current[1], searchType }).catch(() => null);
        if (gen?.available) entry.generativeAi = gen.totals;
      }
      extraSearchTypes.push(entry);
    } catch (err) {
      extraSearchTypes.push({ searchType, error: errMsg(err) });
    }
  }

  return { status: `api:${current.length}_rows`, dailyStatus, dailyError, genAiStatus, sitemapsStatus, sitemapsError, extraSearchTypes };
}

export async function runFetchAll({
  cwd = process.cwd(),
  fromRaw = false,
  forceClarity = false,
  skipHygiene = false,
  today = new Date().toISOString().slice(0, 10),
  log = console.log,
} = {}) {
  const RAW_DIR = path.join(cwd, 'data/raw');
  const DATA_DIR = path.join(cwd, 'data/latest');
  const HISTORY_DIR = path.join(cwd, 'data/history');
  const CLARITY_HISTORY_DIR = path.join(HISTORY_DIR, 'clarity');
  fs.mkdirSync(RAW_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(HISTORY_DIR, { recursive: true });

  const sitesPath = path.join(cwd, 'sites.json');
  // 不回退到示例配置：example.com 的空数据看起来像拉取成功
  if (!fs.existsSync(sitesPath)) {
    throw new Error('sites.json not found. Run `npm run login` to connect Google, or copy sites.example.json to sites.json to use manual exports.');
  }
  const sites = readJsonSafe(sitesPath, []);

  const overview = [];
  const priorityIssues = [];
  const questionGaps = [];
  const businessCockpit = [];
  const ga4Report = [];
  const genAiReport = [];
  const clarityReport = [];
  const bingReport = [];
  const bingAiReport = [];
  const geoHygieneReport = [];
  const historyTrends = [];
  const gscExtraTypesReport = [];
  const gscDailySites = [];
  const gscSitemapsReport = [];
  const keywordTrends = [];

  // --from-raw 跳过全部线上 API 调用，直接用 data/raw/ 重算 data/latest/
  const googleToken = fromRaw ? null : await resolveGoogleToken();
  const existingGa4 = fromRaw ? readJsonSafe(path.join(DATA_DIR, 'ga4.json'), []) : [];
  const existingCookieless = fromRaw ? readJsonSafe(path.join(DATA_DIR, 'cookieless-stats.json'), null) : null;
  const cookieless = fromRaw
    ? existingCookieless
    : await fetchCookielessStats().catch((e) => ({ error: errMsg(e) }));
  if (!fromRaw && cookieless) writeJson(path.join(DATA_DIR, 'cookieless-stats.json'), cookieless);

  for (const site of sites) {
    const siteType = normalizeSiteType(site.type);
    const gscSync = fromRaw
      ? {
          status: 'from_raw',
          dailyStatus: 'from_raw',
          dailyError: null,
          genAiStatus: 'from_raw',
          sitemapsStatus: 'from_raw',
          sitemapsError: null,
          extraSearchTypes: [],
        }
      : await syncGsc(site, googleToken, RAW_DIR).catch((e) => {
          const msg = errMsg(e);
          return {
            status: `error: ${msg}`,
            dailyStatus: `error: ${msg}`,
            dailyError: msg,
            genAiStatus: 'error',
            sitemapsStatus: `error: ${msg}`,
            sitemapsError: msg,
            extraSearchTypes: [],
          };
        });
    if (Array.isArray(gscSync.extraSearchTypes) && gscSync.extraSearchTypes.length > 0) {
      gscExtraTypesReport.push({ siteId: site.id, domain: site.domain, types: gscSync.extraSearchTypes });
    }
    const gscRawPath = path.join(RAW_DIR, `${site.id}-gsc-90d.json`);
    const gscPrevPath = path.join(RAW_DIR, `${site.id}-gsc-prev90d.json`);
    const gscDailyPath = path.join(RAW_DIR, `${site.id}-gsc-daily-90d.json`);
    const gscSitemapsPath = path.join(RAW_DIR, `${site.id}-gsc-sitemaps.json`);
    const hasGscRaw = fs.existsSync(gscRawPath);
    const hasGscDaily = fs.existsSync(gscDailyPath);
    const hasGscSitemaps = fs.existsSync(gscSitemapsPath);
    const gscCurrent = readJsonSafe(gscRawPath, []);
    const gscPrev = readJsonSafe(gscPrevPath, []);
    const gscDaily = normalizeDailyRows(readJsonSafe(gscDailyPath, []));
    const gscSitemapsRaw = hasGscSitemaps ? readJsonSafe(gscSitemapsPath, null) : null;
    const gscSitemapsSummary = Array.isArray(gscSitemapsRaw) ? summarizeGscSitemaps(gscSitemapsRaw) : null;
    if (gscSitemapsSummary) {
      gscSitemapsReport.push({
        siteId: site.id,
        domain: site.domain,
        status: gscSync.sitemapsStatus,
        error: gscSync.sitemapsError || null,
        ...gscSitemapsSummary,
      });
    } else if (gscSync.sitemapsError) {
      gscSitemapsReport.push({
        siteId: site.id,
        domain: site.domain,
        status: gscSync.sitemapsStatus,
        error: gscSync.sitemapsError,
      });
    }

    const gscFailed = String(gscSync.status || '').startsWith('error:');
    const gscError = gscFailed ? String(gscSync.status).replace(/^error:\s*/, '') : null;
    const gscDailyFailed = gscFailed || Boolean(gscSync.dailyError) || String(gscSync.dailyStatus || '').startsWith('error:');
    const gscDailyError = gscSync.dailyError || gscError || null;
    const gscHasAnyData = gscCurrent.length > 0 || gscDaily.length > 0 || hasGscRaw || hasGscDaily;
    const gscDataSource = gscFailed
      ? (gscHasAnyData ? 'stale_cache' : 'error')
      : (fromRaw
        ? (gscHasAnyData ? 'from_raw' : 'not_configured')
        : (gscSync.status === 'manual_files' ? (gscHasAnyData ? 'manual_files' : 'not_configured') : 'api'));
    const gscDailyDataSource = gscDailyFailed
      ? (gscDaily.length > 0 ? 'stale_cache' : 'error')
      : (fromRaw
        ? (gscDaily.length > 0 ? 'from_raw' : 'not_configured')
        : (gscSync.status === 'manual_files' ? (gscDaily.length > 0 ? 'manual_files' : 'not_configured') : 'api'));
    const gscDailyEndDate = gscDaily.length > 0 ? gscDaily[gscDaily.length - 1].date : null;
    const gscDailyAgeDays = gscDailyEndDate
      ? Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${gscDailyEndDate}T00:00:00Z`)) / 86400_000))
      : null;
    // GSC 正常延迟约 2-3 天；超过 6 天或退回旧缓存即明确标为数据过期
    const gscDataStale = gscDataSource === 'stale_cache'
      || gscDailyDataSource === 'stale_cache'
      || (gscDailyAgeDays !== null && gscDailyAgeDays > 6);

    gscDailySites.push({
      siteId: site.id,
      domain: site.domain,
      days: gscDaily,
      dataSource: gscDailyDataSource,
      error: gscDailyError,
    });
    const gscAnalysis = classifyOpportunities(gscCurrent, gscPrev, site.brandTerms || [], { siteType });
    const corePageSet = new Set((gscAnalysis.summary.corePages || []).map((p) => p.page));
    const dailyTotals = gscDaily.length > 0 ? summarizeDailySeries(gscDaily) : null;
    const anonymizedGap = computeAnonymizedQueryGap(dailyTotals, gscAnalysis.summary);
    const compare7d = gscDaily.length > 0 ? summarizePeriodComparison(gscDaily, 7) : null;
    const compare28d = gscDaily.length > 0 ? summarizePeriodComparison(gscDaily, 28) : null;
    const dropCheck = gscDaily.length > 0 ? detectDropPoint(gscDaily) : null;
    const trafficDropAlert = dropCheck?.detected && dropCheck.preAvgClicks >= 2 ? dropCheck : null;

    const genAiCurrent = readJsonSafe(path.join(RAW_DIR, `${site.id}-gsc-genai-90d.json`), null);
    const genAiPrev = readJsonSafe(path.join(RAW_DIR, `${site.id}-gsc-genai-prev90d.json`), null);
    const genAiAnalysis = analyzeGenerativeAi({ current: genAiCurrent, previous: genAiPrev, overallRows: gscCurrent });
    genAiReport.push({ siteId: site.id, domain: site.domain, status: gscSync.genAiStatus, ...genAiAnalysis });

    const bots = fromRaw
      ? null
      : await fetchCloudflareBots({
          token: process.env.CLOUDFLARE_API_TOKEN,
          zoneId: site.cfZoneId,
          days: 7,
        }).catch((e) => {
          console.warn(`[${site.id}] ${errMsg(e)}`);
          return { error: errMsg(e) };
        });

    const ga4 = fromRaw
      ? (Array.isArray(existingGa4) ? existingGa4.find((g) => g.siteId === site.id || g.domain === site.domain) || null : null)
      : (googleToken && site.ga4PropertyId
        ? await fetchGa4Summary({ token: googleToken, propertyId: site.ga4PropertyId }).catch((e) => ({ error: errMsg(e) }))
        : null);
    if (!fromRaw && ga4) ga4Report.push({ siteId: site.id, domain: site.domain, ...ga4 });
    keywordTrends.push({
      siteId: site.id,
      domain: site.domain,
      ...summarizeKeywordTrends(gscCurrent, gscPrev, site.brandTerms || [], {
        pages: (ga4?.conversions28d || []).filter((c) => c.channel === 'organic_search').map((c) => c.page),
      }),
    });

    const clarityToken = process.env[site.clarityTokenEnv || ''];
    const clarity = !fromRaw && clarityToken
      ? await fetchClarityMultiDim({
          siteId: site.id,
          token: clarityToken,
          historyDir: CLARITY_HISTORY_DIR,
          force: forceClarity,
          today,
        }).catch((e) => ({ status: 'error', error: errMsg(e) }))
      : null;
    if (clarity) clarityReport.push({ siteId: site.id, domain: site.domain, ...clarity });

    const bingApiKey = process.env[site.bingApiKeyEnv || ''] || process.env.BING_WEBMASTER_API_KEY || '';
    const bingSiteUrl = site.bingSiteUrl || (site.domain ? `https://${site.domain}/` : '');
    const bing = !fromRaw && bingApiKey && bingSiteUrl
      ? await fetchBingStats({ siteUrl: bingSiteUrl, apiKey: bingApiKey }).catch((e) => ({ error: errMsg(e) }))
      : null;
    if (bing) bingReport.push({ siteId: site.id, domain: site.domain, ...bing });

    // Bing AI Performance 没有 API，读手动导出的 data/raw/<siteId>-bing-ai*.csv
    const bingAiExports = loadBingAiExports(RAW_DIR, site.id);
    const bingAi = { status: bingAiExports.status, ...analyzeBingAiPerformance({ ...bingAiExports, today }) };
    if (bingAiExports.unknownFiles?.length) bingAi.unknownFiles = bingAiExports.unknownFiles;
    if (bingAiExports.status !== 'no_export') {
      bingAiReport.push({ siteId: site.id, domain: site.domain, files: bingAiExports.files, ...bingAi });
    }

    const hygiene = !fromRaw && !skipHygiene && site.domain
      ? await checkGeoHygiene({ domain: site.domain, sitemapUrl: site.sitemapUrl }).catch((e) => ({ error: errMsg(e) }))
      : null;
    if (hygiene) geoHygieneReport.push({ siteId: site.id, domain: site.domain, ...hygiene });

    const biz = fromRaw
      ? null
      : await fetchInternalMetrics(site.internalMetricsUrl, process.env[site.internalMetricsTokenEnv || '']).catch((e) => ({ error: errMsg(e) }));
    const cl = cookieless?.sites?.find((s) => s.site_id === site.id) || null;

    const prodFile = path.join(DATA_DIR, `${site.id}-product-keywords.json`);
    const quesFile = path.join(DATA_DIR, `${site.id}-question-keywords.json`);
    const prodMerged = mergeSnowballKeywords(
      readJsonSafe(prodFile, []),
      [
        ...gscAnalysis.buckets.striking_distance_8_20,
        ...gscAnalysis.buckets.edge_7_20_zero_click,
        ...gscAnalysis.buckets.micro_volume_high_intent,
      ],
      'product'
    );
    const quesMerged = mergeSnowballKeywords(readJsonSafe(quesFile, []), gscAnalysis.questionQueries, 'question');
    writeJson(prodFile, prodMerged.items);
    writeJson(quesFile, quesMerged.items);

    const gscTotalsValid = gscDataSource === 'api' || gscDataSource === 'manual_files' || gscDataSource === 'stale_cache' || gscDataSource === 'from_raw';
    const generatedAt = new Date().toISOString();
    const overviewItem = {
      siteId: site.id,
      domain: site.domain,
      siteType,
      updatedAt: generatedAt,
      fetchedAt: generatedAt,
      gscStatus: gscSync.status,
      gscDataSource,
      gscError,
      gscDailyStatus: gscSync.dailyStatus || (gscFailed ? gscSync.status : 'manual_files'),
      gscDailyDataSource,
      gscDailyError,
      gscDailyEndDate,
      gscDailyAgeDays,
      gscDataStale,
      gscGenAiStatus: gscSync.genAiStatus,
      // 优先使用 GSC date 维度汇总（含匿名长尾词，与趋势图口径一致），无 daily 时退回 query×page 汇总
      avgPosition: gscTotalsValid ? (dailyTotals ? dailyTotals.avgPosition : gscAnalysis.summary.avgPosition) : null,
      gscClicks90d: gscTotalsValid ? (dailyTotals ? dailyTotals.clicks : gscAnalysis.summary.totalClicks) : null,
      gscImpressions90d: gscTotalsValid ? (dailyTotals ? dailyTotals.impressions : gscAnalysis.summary.totalImpressions) : null,
      anonymizedClicks: gscTotalsValid ? anonymizedGap.anonymizedClicks : null,
      anonymizedImpressions: gscTotalsValid ? anonymizedGap.anonymizedImpressions : null,
      anonymizedClickShare: gscTotalsValid ? anonymizedGap.anonymizedClickShare : null,
      anonymizedImpressionShare: gscTotalsValid ? anonymizedGap.anonymizedImpressionShare : null,
      gscClicks7d: compare7d ? compare7d.clicks : null,
      gscClicksDeltaPct7d: compare7d?.available ? compare7d.clickDeltaPct : null,
      gscImpressions7d: compare7d ? compare7d.impressions : null,
      gscImpressionsDeltaPct7d: compare7d?.available ? compare7d.impDeltaPct : null,
      gscClicks28d: compare28d ? compare28d.clicks : null,
      gscClicksDeltaPct28d: compare28d?.available ? compare28d.clickDeltaPct : null,
      gscImpressions28d: compare28d ? compare28d.impressions : null,
      gscImpressionsDeltaPct28d: compare28d?.available ? compare28d.impDeltaPct : null,
      trafficDropAlert,
      gscPagesWithImpressions: gscTotalsValid ? gscAnalysis.summary.indexedPagesWithImpressions : null,
      brandImpressionShare: gscTotalsValid ? gscAnalysis.summary.brandImpressionShare : null,
      corePagesCount: corePageSet.size,
      strikingDistanceCount: gscAnalysis.buckets.striking_distance_8_20.length,
      edge7to20ZeroClickCount: gscAnalysis.buckets.edge_7_20_zero_click.length,
      lowCtrCount: gscAnalysis.buckets.high_imp_low_ctr.length,
      decayCount: gscAnalysis.buckets.decay_90d.length,
      questionQueriesCount: gscAnalysis.questionQueries.length,
      genAiImpressions90d: genAiAnalysis.available ? genAiAnalysis.totals.impressions : null,
      genAiClicks90d: genAiAnalysis.available ? genAiAnalysis.totals.clicks : null,
      genAiImpressionShare: genAiAnalysis.available ? genAiAnalysis.aiImpressionShare : null,
      gscSitemapsStatus: gscSync.sitemapsStatus || 'manual_files',
      gscSitemapCount: gscSitemapsSummary ? gscSitemapsSummary.totalSitemaps : null,
      gscSitemapErrors: gscSitemapsSummary ? gscSitemapsSummary.totalErrors : null,
      gscSitemapWarnings: gscSitemapsSummary ? gscSitemapsSummary.totalWarnings : null,
      gscSitemapSubmitted: gscSitemapsSummary ? gscSitemapsSummary.totalSubmitted : null,
      gscSitemapIndexed: gscSitemapsSummary ? gscSitemapsSummary.totalIndexed : null,
      gscSitemapLastDownloaded: gscSitemapsSummary ? gscSitemapsSummary.latestDownloaded : null,
      extraSearchTypes: gscSync.extraSearchTypes || [],
      cfBotsStatus: fromRaw ? 'from_raw' : (!process.env.CLOUDFLARE_API_TOKEN || !site.cfZoneId ? 'not_configured' : (bots?.error ? `error: ${bots.error}` : 'ok')),
      aiSearchBotHits7d: bots?.totals?.ai_search ?? null,
      aiTrainingBotHits7d: bots?.totals?.ai_training ?? null,
      errors4xx5xx7d: bots?.errors4xx5xx ?? null,
      topAiCrawledPages: bots?.topAiCrawledPages ?? [],
      ga4Status: fromRaw ? (ga4 ? 'cached' : 'from_raw') : (!googleToken || !site.ga4PropertyId ? 'not_configured' : (ga4?.error ? `error: ${ga4.error}` : 'ok')),
      ga4Sessions7d: ga4 && !ga4.error ? ga4.sessions7d : null,
      ga4KeyEvents7d: ga4 && !ga4.error ? ga4.keyEvents7d : null,
      ga4ConversionRate7d: ga4 && !ga4.error ? ga4.conversionRate7d : null,
      cookielessPv7d: cl?.pv ?? null,
      cookielessUv7d: cl?.uv ?? null,
      aiReferralVisitors7d: cl?.ai_visitors ?? null,
      fakeTrafficAlerts: cl?.fake_traffic_alerts ?? [],
      bingStatus: fromRaw ? 'from_raw' : (!bingApiKey || !bingSiteUrl ? 'not_configured' : (bing?.error ? `error: ${bing.error}` : 'ok')),
      bingInIndex: bing && !bing.error ? bing.inIndex : null,
      bingInIndexDelta14d: bing && !bing.error ? bing.inIndexDelta14d : null,
      bingIndexDropAlert: Boolean(bing && !bing.error && bing.indexDropAlert),
      bingClicks30d: bing && !bing.error ? bing.clicks30d : null,
      bingAiStatus: bingAi.status,
      bingAiCitations: bingAi.available ? bingAi.totals.citations : null,
      bingAiCitations7d: bingAi.available ? bingAi.citations7d : null,
      bingAiCitationsDeltaPct7d: bingAi.available ? bingAi.citationsDeltaPct7d : null,
      bingAiDropAlert: Boolean(bingAi.citationDropAlert),
      bingAiStaleDays: bingAi.available ? bingAi.staleDays : null,
      sitemapUrlCount: hygiene && !hygiene.error ? hygiene.checks.sitemapUrlCount : null,
      geoHygieneScore: hygiene && !hygiene.error ? `${hygiene.score}/${hygiene.maxScore}` : null,
      clarityStatus: fromRaw ? 'from_raw' : (clarity ? (clarity.error || clarity.warning || clarity.status) : 'not_configured'),
      clarityFrictionPagesCount: clarity?.insights?.summary?.frictionPagesCount ?? null,
    };
    overview.push(overviewItem);

    // 记录每日历史快照（同日覆盖，零数据库累积趋势）
    const historyRows = recordSiteSnapshot(HISTORY_DIR, site.id, {
      date: today,
      avgPosition: overviewItem.avgPosition,
      gscClicks90d: overviewItem.gscClicks90d,
      gscImpressions90d: overviewItem.gscImpressions90d,
      gscPagesWithImpressions: overviewItem.gscPagesWithImpressions,
      brandImpressionShare: overviewItem.brandImpressionShare,
      genAiImpressions90d: overviewItem.genAiImpressions90d,
      genAiClicks90d: overviewItem.genAiClicks90d,
      bingInIndex: overviewItem.bingInIndex,
      sitemapUrlCount: overviewItem.sitemapUrlCount,
      aiSearchBotHits7d: overviewItem.aiSearchBotHits7d,
      aiReferralVisitors7d: overviewItem.aiReferralVisitors7d,
      ga4Sessions7d: overviewItem.ga4Sessions7d,
      ga4KeyEvents7d: overviewItem.ga4KeyEvents7d,
      geoHygieneScore: hygiene && !hygiene.error ? hygiene.score : null,
    });
    historyTrends.push(summarizeHistoryTrend(site.id, site.domain, historyRows));

    if (biz && !biz.error) {
      businessCockpit.push({ siteId: site.id, domain: site.domain, ...biz, admin_url: biz.admin_url || site.adminUrl || null });
    }

    if (trafficDropAlert) {
      priorityIssues.push({
        siteId: site.id,
        domain: site.domain,
        siteType,
        issueType: 'traffic_drop_cliff',
        dropDate: trafficDropAlert.dropDate,
        windowDays: trafficDropAlert.windowDays,
        preAvgClicks: trafficDropAlert.preAvgClicks,
        postAvgClicks: trafficDropAlert.postAvgClicks,
        clickDropPct: trafficDropAlert.clickDropPct,
        message: `Clicks dropped ${Math.round(trafficDropAlert.clickDropPct * 100)}% since ${trafficDropAlert.dropDate} (${trafficDropAlert.preAvgClicks}/d → ${trafficDropAlert.postAvgClicks}/d)`,
      });
    }

    for (const smAlert of gscSitemapsSummary?.alerts || []) {
      priorityIssues.push({
        siteId: site.id,
        domain: site.domain,
        siteType,
        issueType: smAlert.type,
        errors: smAlert.errors ?? 0,
        warnings: smAlert.warnings ?? 0,
        lastDownloaded: smAlert.lastDownloaded || gscSitemapsSummary.latestDownloaded || null,
        submitted: gscSitemapsSummary.totalSubmitted,
        indexed: gscSitemapsSummary.totalIndexed,
        message: smAlert.message,
      });
    }

    for (const item of gscAnalysis.buckets.edge_7_20_zero_click.slice(0, ISSUE_BUCKET_LIMIT)) {
      priorityIssues.push({
        siteId: site.id, domain: site.domain, siteType, issueType: 'edge_7_20_zero_click',
        isCorePage: corePageSet.has(item.page), ...item,
      });
    }
    for (const item of gscAnalysis.buckets.high_imp_low_ctr.slice(0, ISSUE_BUCKET_LIMIT)) {
      priorityIssues.push({
        siteId: site.id, domain: site.domain, siteType, issueType: 'high_imp_low_ctr',
        isCorePage: corePageSet.has(item.page), ...item,
      });
    }
    for (const item of gscAnalysis.buckets.decay_90d.slice(0, ISSUE_BUCKET_LIMIT)) {
      priorityIssues.push({
        siteId: site.id, domain: site.domain, siteType, issueType: 'decay_90d',
        isCorePage: corePageSet.has(item.page), ...item,
      });
    }
    for (const item of gscAnalysis.buckets.striking_distance_8_20.slice(0, ISSUE_BUCKET_LIMIT)) {
      priorityIssues.push({
        siteId: site.id, domain: site.domain, siteType, issueType: 'striking_distance_8_20',
        isCorePage: corePageSet.has(item.page), ...item,
      });
    }
    for (const p of genAiAnalysis.highImpLowCtrPages.slice(0, 5)) {
      priorityIssues.push({
        siteId: site.id, domain: site.domain, siteType, issueType: 'genai_high_imp_low_ctr',
        isCorePage: corePageSet.has(p.page), page: p.page, impressions: p.aiImpressions, clicks: p.aiClicks, ctr: p.aiCtr,
      });
    }
    if (bing && !bing.error && bing.indexDropAlert) {
      priorityIssues.push({
        siteId: site.id, domain: site.domain, siteType, issueType: 'bing_index_drop',
        inIndex: bing.inIndex, inIndexDelta14d: bing.inIndexDelta14d, dropPct: bing.inIndexDropPct14d,
        message: `Bing indexed pages dropped ${Math.round(bing.inIndexDropPct14d * 100)}% in 14d (now ${bing.inIndex})`,
      });
    }
    if (bingAi.citationDropAlert) {
      priorityIssues.push({
        siteId: site.id, domain: site.domain, siteType, issueType: 'bing_ai_citation_drop',
        citations7d: bingAi.citations7d, citationsPrev7d: bingAi.citationsPrev7d, dropPct: bingAi.citationsDeltaPct7d,
        message: `Bing AI citations dropped ${Math.round(-bingAi.citationsDeltaPct7d * 100)}% week over week (${bingAi.citationsPrev7d} → ${bingAi.citations7d})`,
      });
    }
    for (const q of (bingAi.lowShareQueries || []).slice(0, 5)) {
      priorityIssues.push({
        siteId: site.id, domain: site.domain, siteType, issueType: 'bing_ai_low_citation_share',
        query: q.query, citations: q.citations, citationShare: q.citationShare, intent: q.intent, topic: q.topic,
        message: `"${q.query}": only ${Math.round(q.citationShare * 100)}% of Bing AI citations go to this site`,
      });
    }
    for (const fp of (clarity?.insights?.frictionPages || []).slice(0, 5)) {
      priorityIssues.push({
        siteId: site.id, domain: site.domain, siteType, issueType: 'clarity_ux_friction',
        page: fp.url, device: fp.device, sessions: fp.sessions, frictionScore: fp.frictionScore,
        message: `${fp.path} (${fp.device}): ${fp.reasons.join(', ')}`,
      });
    }
    for (const alert of cl?.fake_traffic_alerts ?? []) {
      priorityIssues.push({ siteId: site.id, domain: site.domain, siteType, issueType: `fake_traffic:${alert.type}`, ...alert });
    }
    for (const q of gscAnalysis.questionQueries.slice(0, QUESTION_GAPS_LIMIT)) {
      questionGaps.push({ siteId: site.id, domain: site.domain, siteType, ...q });
    }
  }

  const changelogPath = path.join(cwd, 'context/changelog.md');
  const changelogText = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : '';
  const gscDailyReport = buildGscDailyReport({ sitesData: gscDailySites, changelogText });

  writeJson(path.join(DATA_DIR, 'overview.json'), overview);
  writeJson(path.join(DATA_DIR, 'priority-issues.json'), priorityIssues);
  writeJson(path.join(DATA_DIR, 'question-gaps.json'), questionGaps);
  if (!fromRaw || !fs.existsSync(path.join(DATA_DIR, 'business-cockpit.json'))) {
    writeJson(path.join(DATA_DIR, 'business-cockpit.json'), businessCockpit);
  }
  if (!fromRaw || !fs.existsSync(path.join(DATA_DIR, 'ga4.json'))) {
    writeJson(path.join(DATA_DIR, 'ga4.json'), ga4Report);
  }
  writeJson(path.join(DATA_DIR, 'gsc-genai.json'), genAiReport);
  writeJson(path.join(DATA_DIR, 'gsc-sitemaps.json'), gscSitemapsReport);
  writeJson(path.join(DATA_DIR, 'keyword-trends.json'), keywordTrends);
  writeJson(path.join(DATA_DIR, 'gsc-daily.json'), gscDailyReport);
  if (!fromRaw || !fs.existsSync(path.join(DATA_DIR, 'clarity.json'))) {
    writeJson(path.join(DATA_DIR, 'clarity.json'), clarityReport);
  }
  if (!fromRaw || !fs.existsSync(path.join(DATA_DIR, 'bing.json'))) {
    writeJson(path.join(DATA_DIR, 'bing.json'), bingReport);
  }
  writeJson(path.join(DATA_DIR, 'bing-ai.json'), bingAiReport);
  if (!fromRaw || !fs.existsSync(path.join(DATA_DIR, 'geo-hygiene.json'))) {
    writeJson(path.join(DATA_DIR, 'geo-hygiene.json'), geoHygieneReport);
  }
  writeJson(path.join(DATA_DIR, 'history-trends.json'), historyTrends);
  writeJson(path.join(DATA_DIR, 'gsc-extra-types.json'), gscExtraTypesReport);
  if (fs.existsSync(optimizationsFilePath(cwd))) {
    syncOptimizationsSnapshot(cwd, { today });
  }

  const na = (v) => v ?? 'N/A';
  const digest = [
    `# Weekly SEO/GEO Digest (${today})`,
    '',
    ...overview.map((s) =>
      `- **${s.domain}** (${s.siteType}): avgPos=${na(s.avgPosition)}, 7-20 zero-click=${s.edge7to20ZeroClickCount}, 8-20 seeds=${s.strikingDistanceCount}, ` +
      `low-CTR=${s.lowCtrCount}, decay=${s.decayCount}, GSC-AI=${na(s.genAiImpressions90d)}imp/${na(s.genAiClicks90d)}clk, ` +
      (s.anonymizedClicks !== null ? `anon-gap=${s.anonymizedClicks}clk(${Math.round((s.anonymizedClickShare || 0) * 100)}%), ` : '') +
      (s.gscSitemapCount !== null ? `GSC-sitemaps=${s.gscSitemapCount}(${s.gscSitemapErrors ?? 0}err/${s.gscSitemapWarnings ?? 0}warn), ` : '') +
      `Bing-index=${na(s.bingInIndex)}${s.bingIndexDropAlert ? ' [DROP ALERT]' : ''}, ` +
      (s.bingAiStatus !== 'no_export' ? `Bing-AI-citations=${na(s.bingAiCitations)}${s.bingAiDropAlert ? ' [DROP ALERT]' : ''}, ` : '') +
      `GEO-hygiene=${na(s.geoHygieneScore)}, ` +
      `AI-bots(7d)=${na(s.aiSearchBotHits7d)}, GA4=${na(s.ga4Sessions7d)}sess/${na(s.ga4KeyEvents7d)}ev, ` +
      `AI-visitors(7d)=${na(s.aiReferralVisitors7d)}, Clarity-friction=${na(s.clarityFrictionPagesCount)}, fake-alerts=${s.fakeTrafficAlerts.length}`
    ),
  ].join('\n');
  fs.writeFileSync(path.join(DATA_DIR, 'digest.md'), digest);
  log(`Updated ${overview.length} site(s) in data/latest/${fromRaw ? ' (from data/raw/)' : ''}`);
  return { overview, priorityIssues, gscSitemapsReport };
}

if (isMainModule(import.meta.url)) {
  try { process.loadEnvFile('.env'); } catch { /* 没有 .env 就只用已有的环境变量 */ }
  const cliArgs = new Set(process.argv.slice(2));
  runFetchAll({
    cwd: process.cwd(),
    fromRaw: cliArgs.has('--from-raw'),
    forceClarity: cliArgs.has('--force-clarity'),
    skipHygiene: cliArgs.has('--skip-hygiene'),
  }).catch((err) => {
    console.error(errMsg(err));
    process.exit(1);
  });
}
