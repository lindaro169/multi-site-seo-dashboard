// 轻量优化效果追踪：记录到 context/optimizations.jsonl，
// 用独立的前 28 天 vs 后 28 天 GSC 窗口（互不重叠）评估优化效果并检测同期干扰因素，
// 同步输出只读快照 data/latest/optimizations.json 供看板展示。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { entryMatchesSite, normalizeBareHost, normalizePageUrl, parseChangelogEntries } from './changelog.mjs';
import { fetchGscRows } from './google.mjs';
import { resolveGoogleToken } from './google-oauth.mjs';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_WINDOW_DAYS = 28;
const DEFAULT_GSC_LAG_DAYS = 3;
const MIN_IMPRESSIONS = 100;

const round2 = (n) => Number(Number(n || 0).toFixed(2));
const round4 = (n) => Number(Number(n || 0).toFixed(4));

function addDaysIso(isoDate, delta) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function diffDaysIso(startIso, endIso) {
  return Math.round((Date.parse(`${endIso}T00:00:00Z`) - Date.parse(`${startIso}T00:00:00Z`)) / 86400_000);
}

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content);
  fs.renameSync(tmpPath, filePath);
}

export function optimizationsFilePath(root) {
  return path.join(root, 'context/optimizations.jsonl');
}

export function optimizationsSnapshotPath(root) {
  return path.join(root, 'data/latest/optimizations.json');
}

/**
 * 计算互不重叠的改前/改后独立观察窗口（默认各 28 天，考虑 GSC 约 3 天自然滞后）。
 */
export function computeOptimizationWindows(
  changeDate,
  { today = new Date().toISOString().slice(0, 10), windowDays = DEFAULT_WINDOW_DAYS, gscLagDays = DEFAULT_GSC_LAG_DAYS } = {},
) {
  if (!ISO_DATE_RE.test(String(changeDate || ''))) {
    throw new Error(`Invalid date "${changeDate}". Expected YYYY-MM-DD.`);
  }
  const win = Math.max(7, Math.min(90, Math.round(Number(windowDays) || DEFAULT_WINDOW_DAYS)));
  const lag = Math.max(0, Math.min(7, Math.round(Number(gscLagDays) || DEFAULT_GSC_LAG_DAYS)));
  const gscAvailableEnd = addDaysIso(today, -lag);

  const dayBeforeChange = addDaysIso(changeDate, -1);
  const preEnd = dayBeforeChange < gscAvailableEnd ? dayBeforeChange : gscAvailableEnd;
  const preStart = addDaysIso(preEnd, -(win - 1));

  const postStart = addDaysIso(changeDate, 1);
  const postEnd = addDaysIso(changeDate, win);
  const dataReadyDate = addDaysIso(postEnd, lag);

  const readyForReview = postEnd <= gscAvailableEnd;
  const daysUntilReady = readyForReview ? 0 : Math.max(1, diffDaysIso(today, dataReadyDate));

  return {
    windowDays: win,
    gscLagDays: lag,
    preWindow: [preStart, preEnd],
    postWindow: [postStart, postEnd],
    targetReviewDate: postEnd,
    dataReadyDate,
    readyForReview,
    daysUntilReady,
  };
}

/**
 * 在一组 GSC query×page 行中，按目标页面（及可选目标搜索词）聚合指标，并附带全站同期合计。
 */
export function aggregateOptimizationMetrics(rows = [], { page = '', query = '' } = {}) {
  const targetNorm = normalizePageUrl(page);
  if (!targetNorm) {
    throw new Error(`Invalid page URL "${page}".`);
  }
  const targetQuery = String(query || '').trim().toLowerCase();

  let clicks = 0;
  let impressions = 0;
  let posWeighted = 0;
  let posImp = 0;
  let matchedRows = 0;

  let siteClicks = 0;
  let siteImpressions = 0;

  for (const r of Array.isArray(rows) ? rows : []) {
    const rClicks = Number(r?.clicks || 0) || 0;
    const rImp = Number(r?.impressions || 0) || 0;
    siteClicks += rClicks;
    siteImpressions += rImp;

    const rowNorm = normalizePageUrl(r?.page || '');
    if (!rowNorm || rowNorm.host !== targetNorm.host || rowNorm.pathname !== targetNorm.pathname) {
      continue;
    }
    if (targetQuery && String(r?.query || '').trim().toLowerCase() !== targetQuery) {
      continue;
    }
    matchedRows++;
    clicks += rClicks;
    impressions += rImp;
    if (typeof r?.position === 'number' && Number.isFinite(r.position) && rImp > 0) {
      posWeighted += r.position * rImp;
      posImp += rImp;
    }
  }

  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? round4(clicks / impressions) : 0,
    position: posImp > 0 ? round2(posWeighted / posImp) : null,
    matchedRows,
    siteClicks,
    siteImpressions,
  };
}

/**
 * 对比独立前后窗口指标并识别干扰因素（大盘波动、同期其他改版、小样本、近似基线）。
 */
export function compareOptimizationMetrics(
  baseline,
  post,
  { otherSiteChanges = [], samePageChanges = [], baselineSource = 'live_api' } = {},
) {
  if (!baseline || !post) return null;
  const bClk = Number(baseline.clicks || 0) || 0;
  const pClk = Number(post.clicks || 0) || 0;
  const bImp = Number(baseline.impressions || 0) || 0;
  const pImp = Number(post.impressions || 0) || 0;
  const bCtr = typeof baseline.ctr === 'number' ? baseline.ctr : (bImp > 0 ? round4(bClk / bImp) : 0);
  const pCtr = typeof post.ctr === 'number' ? post.ctr : (pImp > 0 ? round4(pClk / pImp) : 0);
  const bPos = typeof baseline.position === 'number' ? baseline.position : null;
  const pPos = typeof post.position === 'number' ? post.position : null;

  const clickDelta = pClk - bClk;
  const clickDeltaPct = bClk > 0 ? round4(clickDelta / bClk) : null;
  const impDelta = pImp - bImp;
  const impDeltaPct = bImp > 0 ? round4(impDelta / bImp) : null;
  const ctrDelta = round4(pCtr - bCtr);
  // 排名数字越小越好，positionGain > 0 表示排名上升
  const positionGain = bPos !== null && pPos !== null ? round2(bPos - pPos) : null;

  const bSiteClk = Number(baseline.siteClicks || 0) || 0;
  const pSiteClk = Number(post.siteClicks || 0) || 0;
  const siteClickDeltaPct = bSiteClk > 0 ? round4((pSiteClk - bSiteClk) / bSiteClk) : null;

  const confounders = [];
  if (baselineSource !== 'live_api') {
    confounders.push({
      type: 'non_isolated_baseline',
      message: `Baseline source is "${baselineSource}" instead of an isolated 28-day API window; re-run review with Google API access for an accurate comparison.`,
    });
  }
  if (bImp < MIN_IMPRESSIONS || pImp < MIN_IMPRESSIONS) {
    confounders.push({
      type: 'low_sample',
      message: `Fewer than ${MIN_IMPRESSIONS} impressions before or after (before: ${bImp}, after: ${pImp}); do not draw conclusions yet.`,
    });
  }
  if (bSiteClk >= 20 && siteClickDeltaPct !== null && Math.abs(siteClickDeltaPct) >= 0.2) {
    confounders.push({
      type: 'site_wide_shift',
      message: `Site-wide clicks shifted ${siteClickDeltaPct > 0 ? '+' : ''}${Math.round(siteClickDeltaPct * 100)}% over the same period (${bSiteClk} -> ${pSiteClk}); seasonality or algorithm shifts may affect this result.`,
    });
  }
  if (samePageChanges.length > 0) {
    confounders.push({
      type: 'same_page_changes',
      count: samePageChanges.length,
      message: `This page had ${samePageChanges.length} other edit(s) during the review window; their effects cannot be separated.`,
      entries: samePageChanges.slice(0, 5),
    });
  }
  if (Array.isArray(otherSiteChanges) && otherSiteChanges.length > 0) {
    confounders.push({
      type: 'other_site_changes',
      count: otherSiteChanges.length,
      message: `${otherSiteChanges.length} other edit(s) occurred on this site during the review window.`,
      entries: otherSiteChanges.slice(0, 5),
    });
  }

  return {
    clickDelta,
    clickDeltaPct,
    impDelta,
    impDeltaPct,
    ctrDelta,
    ctrDeltaPctPoints: round2(ctrDelta * 100),
    positionGain,
    siteClickDeltaPct,
    confounders,
  };
}

/** 读取 context/optimizations.jsonl（忽略损坏行） */
export function readOptimizations(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const entries = [];
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && obj.id && obj.date && obj.page) entries.push(obj);
    } catch { /* ignore malformed line */ }
  }
  return entries;
}

export function writeOptimizations(filePath, entries = []) {
  const body = entries.length > 0
    ? entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
    : '';
  writeAtomic(filePath, body);
}

export function appendOptimization(filePath, entry) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify(entry) + '\n');
}

function loadSitesList(root) {
  const sitesPath = path.join(root, 'sites.json');
  const overviewPath = path.join(root, 'data/latest/overview.json');
  const sites = readJsonSafe(sitesPath, null);
  if (Array.isArray(sites) && sites.length > 0) return sites;
  const ov = readJsonSafe(overviewPath, []);
  return Array.isArray(ov) ? ov : [];
}

function findOtherChangelogChanges(root, { domain, siteId, knownSites, startDate, endDate, excludeText = '' }) {
  const changelogPath = path.join(root, 'context/changelog.md');
  if (!fs.existsSync(changelogPath)) return [];
  const text = fs.readFileSync(changelogPath, 'utf8');
  const parsed = parseChangelogEntries(text, { knownSites });
  const excludeLower = String(excludeText || '').trim().toLowerCase();
  const out = [];
  for (const item of parsed) {
    if (item.date < startDate || item.date > endDate) continue;
    if (!entryMatchesSite(item, { domain, siteId, allowUnscoped: knownSites.length <= 1 })) continue;
    if (excludeLower && item.summary.toLowerCase().includes(excludeLower)) continue;
    out.push({ date: item.date, summary: item.summary.slice(0, 140) });
  }
  return out;
}

/** 同站同期的其他优化记录，按是否同一页面分开 */
function findOtherLoggedChanges(entries, target, { startDate, endDate }) {
  const host = normalizeBareHost(target.domain);
  const pathOf = (raw) => normalizePageUrl(raw)?.pathname;
  const samePage = [];
  const otherPages = [];
  for (const e of entries) {
    if (e.id === target.id || normalizeBareHost(e.domain) !== host || e.date < startDate || e.date > endDate) continue;
    (pathOf(e.page) === pathOf(target.page) ? samePage : otherPages)
      .push({ date: e.date, page: e.page, summary: String(e.action || '').slice(0, 140) });
  }
  return { samePage, otherPages };
}

function enrichEntryStatus(entry, today) {
  const winDays = entry.windowDays || DEFAULT_WINDOW_DAYS;
  const computed = computeOptimizationWindows(entry.date, { today, windowDays: winDays });
  const status = entry.review?.reviewedAt
    ? 'reviewed'
    : (computed.readyForReview ? 'ready_for_review' : 'observing');
  return {
    ...entry,
    windowDays: winDays,
    preWindow: entry.preWindow || computed.preWindow,
    postWindow: entry.postWindow || computed.postWindow,
    targetReviewDate: entry.targetReviewDate || computed.targetReviewDate,
    dataReadyDate: entry.dataReadyDate || computed.dataReadyDate,
    readyForReview: computed.readyForReview,
    daysUntilReady: status === 'reviewed' ? 0 : computed.daysUntilReady,
    status,
  };
}

/** 读取全部优化记录并按今天的日期计算状态 */
export function loadOptimizations(root, { today = new Date().toISOString().slice(0, 10) } = {}) {
  return readOptimizations(optimizationsFilePath(root)).map((e) => enrichEntryStatus(e, today));
}

/** 同步生成只读快照 data/latest/optimizations.json 供看板直接读取 */
export function syncOptimizationsSnapshot(root, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const entries = loadOptimizations(root, { today })
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const snapshot = {
    generatedAt: new Date().toISOString(),
    total: entries.length,
    observing: entries.filter((e) => e.status === 'observing').length,
    readyForReview: entries.filter((e) => e.status === 'ready_for_review').length,
    reviewed: entries.filter((e) => e.status === 'reviewed').length,
    items: entries,
  };
  writeAtomic(optimizationsSnapshotPath(root), JSON.stringify(snapshot, null, 2) + '\n');
  return snapshot;
}

/**
 * 记录一次优化动作并冻结改前独立 28 天基线（有 Google API 时直接拉取；否则留空待复查时补拉）。
 */
export async function recordOptimization({
  root,
  env = process.env,
  input = {},
  today = new Date().toISOString().slice(0, 10),
  deps = {},
} = {}) {
  const targetNorm = normalizePageUrl(input.url || input.page);
  if (!targetNorm) throw new Error('url must be a valid http:// or https:// URL.');
  const action = String(input.action || '').trim();
  if (!action) throw new Error('action is required (describe what was changed on the page).');
  const changeDate = input.date ? String(input.date).trim() : today;
  const query = String(input.query || '').trim();
  const changeType = String(input.change_type || input.changeType || 'content_title').trim().slice(0, 40);
  const windowDays = input.window_days || input.windowDays || DEFAULT_WINDOW_DAYS;
  const fetchBaseline = input.fetch_baseline !== false;

  const sites = loadSitesList(root);
  const site = sites.find((s) => normalizeBareHost(s.domain) === targetNorm.host) || null;
  const domain = site?.domain || targetNorm.host;
  const siteId = site?.id || site?.siteId || targetNorm.host.replace(/[^a-z0-9._-]/gi, '-');
  const gscSiteUrl = site?.gscSiteUrl || '';

  const windows = computeOptimizationWindows(changeDate, { today, windowDays });
  const resolveTokenImpl = deps.resolveGoogleToken || resolveGoogleToken;
  const fetchGscRowsImpl = deps.fetchGscRows || fetchGscRows;

  let baseline = null;
  let baselineSource = 'pending_backfill';
  let baselineWarning = null;

  if (fetchBaseline && gscSiteUrl) {
    try {
      const token = await resolveTokenImpl({ env });
      if (token) {
        const rows = await fetchGscRowsImpl({
          token,
          siteUrl: gscSiteUrl,
          startDate: windows.preWindow[0],
          endDate: windows.preWindow[1],
        });
        baseline = aggregateOptimizationMetrics(rows, { page: targetNorm.full, query });
        baselineSource = 'live_api';
      }
    } catch (err) {
      baselineWarning = String(err?.message || err).slice(0, 180);
    }
  }

  // 若未拉到实时基线，保留 null（GSC 保留 16 个月历史，复查时可补拉独立 28 天窗口，避免混入 90d 重叠噪声）
  const id = `opt-${changeDate.replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}`;
  const entry = {
    id,
    createdAt: new Date().toISOString(),
    date: changeDate,
    siteId,
    domain,
    page: String(input.url || input.page).trim(),
    query,
    action,
    changeType,
    windowDays: windows.windowDays,
    preWindow: windows.preWindow,
    postWindow: windows.postWindow,
    targetReviewDate: windows.targetReviewDate,
    dataReadyDate: windows.dataReadyDate,
    baselineSource,
    baseline,
    ...(baselineWarning ? { baselineWarning } : {}),
    review: null,
  };

  appendOptimization(optimizationsFilePath(root), entry);
  const snapshot = syncOptimizationsSnapshot(root, { today });
  const saved = snapshot.items.find((x) => x.id === id) || enrichEntryStatus(entry, today);
  return {
    ok: true,
    entry: saved,
    snapshotSummary: {
      total: snapshot.total,
      observing: snapshot.observing,
      readyForReview: snapshot.readyForReview,
      reviewed: snapshot.reviewed,
    },
  };
}

/**
 * 对到期（或指定 id / site_id）的优化记录拉取独立 28 天前后窗口数据并生成复查对比。
 */
export async function reviewOptimizations({
  root,
  env = process.env,
  id = '',
  siteId = '',
  onlyDue = true,
  today = new Date().toISOString().slice(0, 10),
  deps = {},
} = {}) {
  const filePath = optimizationsFilePath(root);
  const allEntries = readOptimizations(filePath);
  if (allEntries.length === 0) {
    const snapshot = syncOptimizationsSnapshot(root, { today });
    return { ok: true, reviewedCount: 0, skipped: [], results: [], snapshotSummary: { total: 0, observing: 0, readyForReview: 0, reviewed: 0 } };
  }

  const sites = loadSitesList(root);
  const siteById = new Map(sites.map((s) => [String(s.id || s.siteId || ''), s]));
  const siteByHost = new Map(sites.map((s) => [normalizeBareHost(s.domain), s]));
  const resolveTokenImpl = deps.resolveGoogleToken || resolveGoogleToken;
  const fetchGscRowsImpl = deps.fetchGscRows || fetchGscRows;

  let cachedToken;
  const getToken = async () => {
    if (cachedToken === undefined) {
      cachedToken = await resolveTokenImpl({ env }).catch(() => null);
    }
    return cachedToken;
  };

  const results = [];
  const skipped = [];
  let updated = false;
  const filterId = String(id || '').trim();
  const filterSite = String(siteId || '').trim().toLowerCase();

  for (let i = 0; i < allEntries.length; i++) {
    const raw = allEntries[i];
    if (filterId && raw.id !== filterId) continue;
    if (filterSite && String(raw.siteId || '').toLowerCase() !== filterSite && normalizeBareHost(raw.domain) !== normalizeBareHost(filterSite)) {
      continue;
    }

    const enriched = enrichEntryStatus(raw, today);
    if (!filterId && onlyDue && enriched.status === 'observing') {
      skipped.push({ id: raw.id, page: raw.page, reason: 'still_observing', dataReadyDate: enriched.dataReadyDate, daysUntilReady: enriched.daysUntilReady });
      continue;
    }
    if (!enriched.readyForReview) {
      skipped.push({ id: raw.id, page: raw.page, reason: 'post_window_incomplete', dataReadyDate: enriched.dataReadyDate, daysUntilReady: enriched.daysUntilReady });
      continue;
    }

    const site = siteById.get(String(raw.siteId || '')) || siteByHost.get(normalizeBareHost(raw.domain)) || null;
    if (!site?.gscSiteUrl) {
      skipped.push({ id: raw.id, page: raw.page, reason: 'missing_gsc_site_url' });
      continue;
    }
    const token = await getToken();
    if (!token) {
      skipped.push({ id: raw.id, page: raw.page, reason: 'google_auth_required' });
      continue;
    }

    try {
      let baseline = raw.baseline;
      let baselineSource = raw.baselineSource || 'pending_backfill';
      if (!baseline || baselineSource !== 'live_api') {
        const preRows = await fetchGscRowsImpl({
          token,
          siteUrl: site.gscSiteUrl,
          startDate: enriched.preWindow[0],
          endDate: enriched.preWindow[1],
        });
        baseline = aggregateOptimizationMetrics(preRows, { page: raw.page, query: raw.query });
        baselineSource = 'live_api';
      }

      const postRows = await fetchGscRowsImpl({
        token,
        siteUrl: site.gscSiteUrl,
        startDate: enriched.postWindow[0],
        endDate: enriched.postWindow[1],
      });
      const post = aggregateOptimizationMetrics(postRows, { page: raw.page, query: raw.query });
      const reviewRange = { startDate: enriched.preWindow[0], endDate: enriched.postWindow[1] };
      const logged = findOtherLoggedChanges(allEntries, raw, reviewRange);
      const loggedTexts = [...logged.samePage, ...logged.otherPages].map((x) => x.summary.slice(0, 60).toLowerCase()).filter(Boolean);
      // 同一次改动可能既写进 changelog 又有优化记录，只算一次
      const fromChangelog = findOtherChangelogChanges(root, {
        domain: raw.domain,
        siteId: raw.siteId,
        knownSites: sites,
        ...reviewRange,
        excludeText: raw.action,
      }).filter((c) => !loggedTexts.some((x) => c.summary.toLowerCase().includes(x)));
      const delta = compareOptimizationMetrics(baseline, post, {
        samePageChanges: logged.samePage,
        otherSiteChanges: [...logged.otherPages, ...fromChangelog],
        baselineSource,
      });

      const review = {
        reviewedAt: new Date().toISOString(),
        preWindow: enriched.preWindow,
        postWindow: enriched.postWindow,
        post,
        delta,
      };
      allEntries[i] = {
        ...raw,
        baseline,
        baselineSource,
        review,
      };
      updated = true;
      results.push({ id: raw.id, domain: raw.domain, page: raw.page, query: raw.query, baseline, post, delta });
    } catch (err) {
      skipped.push({ id: raw.id, page: raw.page, reason: `error: ${String(err?.message || err).slice(0, 160)}` });
    }
  }

  if (updated) writeOptimizations(filePath, allEntries);
  const snapshot = syncOptimizationsSnapshot(root, { today });
  return {
    ok: true,
    reviewedCount: results.length,
    skipped,
    results,
    snapshotSummary: {
      total: snapshot.total,
      observing: snapshot.observing,
      readyForReview: snapshot.readyForReview,
      reviewed: snapshot.reviewed,
    },
  };
}
