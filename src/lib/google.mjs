// 用 Google 服务账号自动拉取 Search Console（含 generativeAi 报告）和 GA4（含渠道转化率）数据，不需要安装任何 SDK。
// 准备：在 Google Cloud 建服务账号并下载 JSON 密钥，.env 里填 GOOGLE_APPLICATION_CREDENTIALS=密钥文件路径；
// 再把服务账号邮箱加为 Search Console 资源的用户、GA4 媒体资源的查看者。
import fs from 'node:fs';
import crypto from 'node:crypto';

const SCOPES = [
  'https://www.googleapis.com/auth/webmasters.readonly',
  'https://www.googleapis.com/auth/analytics.readonly',
].join(' ');

/** Google Search Console API 中 scope=generativeAi 的最早可用数据日期 */
export const GSC_GENAI_MIN_DATE = '2026-05-18';

const AI_SOURCE_REGEX =
  /(^|\.)(chatgpt\.com|chat\.openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com|chat\.deepseek\.com|grok\.com)$|^(chatgpt|openai|perplexity|claude|anthropic|gemini|copilot|deepseek|grok)$/i;

const b64url = (buf) => Buffer.from(buf).toString('base64url');

let cachedToken = null;

export function loadServiceAccount(file) {
  if (!file) return null;
  const key = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!key.client_email || !key.private_key) throw new Error('Service account JSON is missing client_email or private_key');
  return key;
}

export function signJwt(key, now = Math.floor(Date.now() / 1000)) {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: key.client_email, scope: SCOPES, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }));
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${claims}`), key.private_key);
  return `${header}.${claims}.${b64url(signature)}`;
}

/** 带超时和一次重试（429 / 5xx / 网络错误）的请求 */
export async function fetchJson(url, init = {}, { timeoutMs = 30_000, retries = 1, fetchImpl = fetch } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      const data = await res.json().catch(() => ({}));
      // 只带状态码和 Google 的错误说明，不打印请求头（含 token）
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${data?.error?.message || data?.error_description || 'request failed'}`);
      return data;
    } catch (err) {
      if (attempt < retries && (err.name === 'TimeoutError' || err.name === 'TypeError')) continue;
      throw err;
    }
  }
}

export async function getAccessToken(key, opts = {}) {
  if (cachedToken && cachedToken.exp > Date.now() + 60_000) return cachedToken.token;
  const data = await fetchJson('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signJwt(key) }),
  }, opts);
  cachedToken = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  return cachedToken.token;
}

const day = (d) => d.toISOString().slice(0, 10);

/** 最近 90 天和再往前 90 天两个窗口；GSC 数据有约 3 天延迟，所以结束日往前推 3 天 */
export function gscWindows(now = new Date()) {
  const end = new Date(now.getTime() - 3 * 86400_000);
  const start = new Date(end.getTime() - 89 * 86400_000);
  const prevEnd = new Date(start.getTime() - 86400_000);
  const prevStart = new Date(prevEnd.getTime() - 89 * 86400_000);
  return { current: [day(start), day(end)], previous: [day(prevStart), day(prevEnd)] };
}

/** 支持的 GSC 搜索类型（默认只查 web；可在 sites.json 的 gscSearchTypes 里按需开启 webMultimodal / news 等） */
export const GSC_SEARCH_TYPES = ['web', 'webMultimodal', 'news', 'discover', 'image', 'video'];

/** 拉一个时间窗口的 query × page 数据，最多 4 页 × 25000 行 */
export async function fetchGscRows({ token, siteUrl, startDate, endDate, searchType = 'web', maxPages = 4, fetchImpl }) {
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const rows = [];
  for (let page = 0; page < maxPages; page++) {
    const reqBody = { startDate, endDate, dimensions: ['query', 'page'], rowLimit: 25000, startRow: page * 25000 };
    if (searchType && searchType !== 'web') reqBody.type = searchType;
    const data = await fetchJson(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(reqBody),
    }, { fetchImpl });
    const batch = data.rows || [];
    for (const r of batch) {
      rows.push({
        query: r.keys?.[0] || '',
        page: r.keys?.[1] || '',
        clicks: r.clicks || 0,
        impressions: r.impressions || 0,
        ctr: r.ctr || 0,
        position: typeof r.position === 'number' ? r.position : null,
      });
    }
    if (batch.length < 25000) break;
  }
  return rows;
}

/** 按日期拉取 GSC 每日趋势（用于流量暴跌诊断定位拐点日） */
export async function fetchGscDaily({ token, siteUrl, startDate, endDate, searchType = 'web', fetchImpl }) {
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const reqBody = { startDate, endDate, dimensions: ['date'], rowLimit: 1000 };
  if (searchType && searchType !== 'web') reqBody.type = searchType;
  const data = await fetchJson(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(reqBody),
  }, { fetchImpl });
  return (data.rows || [])
    .map((r) => ({
      date: r.keys?.[0] || '',
      clicks: r.clicks || 0,
      impressions: r.impressions || 0,
      ctr: Number((r.ctr || 0).toFixed(4)),
      position: typeof r.position === 'number' ? Number(r.position.toFixed(2)) : null,
    }))
    .filter((r) => r.date)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** 调用 GSC URL Inspection API 查询单页实时索引状态（免费，每站每天上限 2000 次） */
export async function inspectGscUrl({ token, siteUrl, inspectionUrl, languageCode = 'en-US', fetchImpl }) {
  const url = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';
  const data = await fetchJson(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ inspectionUrl, siteUrl, languageCode }),
  }, { fetchImpl });
  const idx = data?.inspectionResult?.indexStatusResult || {};
  const norm = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
  const googleCanonical = idx.googleCanonical || null;
  const userCanonical = idx.userCanonical || null;
  const canonicalMismatch = Boolean(googleCanonical && norm(googleCanonical) !== norm(userCanonical || inspectionUrl));
  return {
    url: inspectionUrl,
    verdict: idx.verdict || 'VERDICT_UNSPECIFIED',
    coverageState: idx.coverageState || null,
    indexingState: idx.indexingState || null,
    robotsTxtState: idx.robotsTxtState || null,
    pageFetchState: idx.pageFetchState || null,
    lastCrawlTime: idx.lastCrawlTime || null,
    crawledAs: idx.crawledAs || null,
    googleCanonical,
    userCanonical,
    canonicalMismatch,
  };
}

/**
 * 拉取 GSC Generative AI（AI Overviews / AI Mode）表现报告。
 * Google 官方写法：保留 type: "web"，加上 scope: "generativeAi"。
 * 注意：该 scope 不支持 query 维度也不返回 position，仅支持 page / date / country / device。
 */
export async function fetchGscGenerativeAi({ token, siteUrl, startDate, endDate, searchType = 'web', fetchImpl }) {
  if (endDate < GSC_GENAI_MIN_DATE) {
    return {
      available: false,
      reason: `before_${GSC_GENAI_MIN_DATE}`,
      startDate,
      endDate,
      totals: { clicks: 0, impressions: 0, ctr: 0 },
      pages: [],
      byDate: [],
    };
  }
  const effectiveStart = startDate < GSC_GENAI_MIN_DATE ? GSC_GENAI_MIN_DATE : startDate;
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const [pageData, dateData] = await Promise.all([
    fetchJson(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        startDate: effectiveStart,
        endDate,
        type: searchType,
        scope: 'generativeAi',
        dimensions: ['page'],
        rowLimit: 25000,
      }),
    }, { fetchImpl }),
    fetchJson(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        startDate: effectiveStart,
        endDate,
        type: searchType,
        scope: 'generativeAi',
        dimensions: ['date'],
        rowLimit: 1000,
      }),
    }, { fetchImpl }),
  ]);

  const pages = (pageData.rows || []).map((r) => ({
    page: r.keys?.[0] || '',
    clicks: r.clicks || 0,
    impressions: r.impressions || 0,
    ctr: Number((r.ctr || 0).toFixed(4)),
  })).sort((a, b) => b.impressions - a.impressions);

  const byDate = (dateData.rows || []).map((r) => ({
    date: r.keys?.[0] || '',
    clicks: r.clicks || 0,
    impressions: r.impressions || 0,
    ctr: Number((r.ctr || 0).toFixed(4)),
  })).sort((a, b) => a.date.localeCompare(b.date));

  const sumSource = byDate.length > 0 ? byDate : pages;
  const clicks = sumSource.reduce((s, r) => s + r.clicks, 0);
  const impressions = sumSource.reduce((s, r) => s + r.impressions, 0);
  const ctr = impressions > 0 ? Number((clicks / impressions).toFixed(4)) : 0;

  return {
    available: true,
    startDate: effectiveStart,
    endDate,
    searchType,
    totals: { clicks, impressions, ctr },
    pages,
    byDate,
  };
}

/** 把 GA4 的 sessionSource + sessionDefaultChannelGroup 归类为易对比的渠道桶 */
export function classifyGa4Channel(source = '', channelGroup = '') {
  const src = String(source || '').trim().toLowerCase().replace(/^www\./, '');
  const grp = String(channelGroup || '').trim().toLowerCase();
  if (AI_SOURCE_REGEX.test(src)) return 'ai';
  if (grp.includes('organic search')) return 'organic_search';
  if (grp.includes('paid')) return 'paid';
  if (grp.includes('social')) return 'social';
  if (grp === 'direct' || src === '(direct)') return 'direct';
  if (grp.includes('email')) return 'email';
  if (grp.includes('referral')) return 'referral';
  return 'other';
}

const round3 = (n) => Number(Number(n || 0).toFixed(3));
const round4 = (n) => Number(Number(n || 0).toFixed(4));
const clampRate = (n) => round4(Math.max(0, Math.min(1, Number(n || 0))));

const num = (v) => Number(v?.value || 0);
const hasVal = (v) => v?.value !== undefined && v?.value !== null && v?.value !== '';
const resolveCvr = (rateCell, sessions, keyEvents) => (
  hasVal(rateCell)
    ? clampRate(num(rateCell))
    : (sessions > 0 ? clampRate(keyEvents / sessions) : 0)
);

const seconds = (cell) => (hasVal(cell) ? Math.round(num(cell)) : null);

const parseLandingRows = (report) => (report.rows || []).map((r) => {
  const sessions = num(r.metricValues?.[0]);
  const keyEvents = num(r.metricValues?.[2]);
  return {
    page: r.dimensionValues?.[0]?.value || '',
    sessions,
    engagementRate: round3(num(r.metricValues?.[1])),
    keyEvents,
    conversionRate: resolveCvr(r.metricValues?.[3], sessions, keyEvents),
    avgSessionSec: seconds(r.metricValues?.[4]),
  };
});

/** 把“事件 × 落地页 × 来源”和“落地页 × 来源的平均停留”拼成转化明细 */
export function summarizeGa4Conversions(eventRows, visitRows) {
  const keyOf = (dims) => dims.map((d) => d?.value || '').join('||');
  const durations = new Map((visitRows.rows || []).map((r) => [keyOf(r.dimensionValues || []), seconds(r.metricValues?.[1])]));
  return (eventRows.rows || []).map((r) => {
    const [event, ...visit] = r.dimensionValues || [];
    const [page, source, group] = visit.map((d) => d?.value || '');
    return {
      event: event?.value || '',
      count: num(r.metricValues?.[0]),
      page,
      source,
      channel: classifyGa4Channel(source, group),
      avgSessionSec: durations.get(keyOf(visit)) ?? null,
    };
  });
}

/** 解析一个时间窗口的合计与渠道行 */
function summarizeGa4(totals, channelRows) {
  const t = totals.rows?.[0]?.metricValues || [];
  const sessions = num(t[0]);
  const keyEvents = num(t[3]);
  const summary = {
    sessions,
    activeUsers: num(t[1]),
    engagementRate: round3(num(t[2])),
    keyEvents,
    conversionRate: resolveCvr(t[4], sessions, keyEvents),
    avgSessionSec: seconds(t[5]),
  };

  const byChannel = new Map();
  const sourceBreakdown = [];
  for (const r of channelRows.rows || []) {
    const source = r.dimensionValues?.[0]?.value || '(not set)';
    const group = r.dimensionValues?.[1]?.value || '';
    const sessions = num(r.metricValues?.[0]);
    const eng = num(r.metricValues?.[1]);
    const keyEvents = num(r.metricValues?.[2]);
    const cvr = resolveCvr(r.metricValues?.[3], sessions, keyEvents);
    const duration = seconds(r.metricValues?.[4]);
    const channel = classifyGa4Channel(source, group);
    sourceBreakdown.push({
      source,
      channel,
      sessions,
      engagementRate: round3(eng),
      keyEvents,
      conversionRate: cvr,
      avgSessionSec: duration,
    });
    const acc = byChannel.get(channel) || { channel, sessions: 0, engagedWeighted: 0, cvrWeighted: 0, keyEvents: 0, secWeighted: 0, secSessions: 0 };
    if (duration !== null) {
      acc.secWeighted += duration * sessions;
      acc.secSessions += sessions;
    }
    acc.sessions += sessions;
    acc.engagedWeighted += eng * sessions;
    acc.cvrWeighted += cvr * sessions;
    acc.keyEvents += keyEvents;
    byChannel.set(channel, acc);
  }

  const channels = [...byChannel.values()]
    .map((c) => ({
      channel: c.channel,
      sessions: c.sessions,
      engagementRate: c.sessions > 0 ? round3(c.engagedWeighted / c.sessions) : 0,
      keyEvents: c.keyEvents,
      conversionRate: c.sessions > 0 ? clampRate(c.cvrWeighted / c.sessions) : 0,
      avgSessionSec: c.secSessions > 0 ? Math.round(c.secWeighted / c.secSessions) : null,
    }))
    .sort((a, b) => b.sessions - a.sessions);

  return { ...summary, channels, sourceBreakdown: sourceBreakdown.slice(0, 15) };
}

/** GA4 最近 7 天的基础指标 + 前 10 个着陆页 + 渠道转化率，另附 28 天对比 last28d 与转化明细 conversions28d（用官方 sessionKeyEventRate，避免单会话多事件算出 >100%） */
export async function fetchGa4Summary({ token, propertyId, fetchImpl }) {
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const metricNames = ['sessions', 'activeUsers', 'engagementRate', 'keyEvents', 'sessionKeyEventRate', 'averageSessionDuration'];
  const report = (days, extra) => fetchJson(url, {
    method: 'POST', headers,
    body: JSON.stringify({ dateRanges: [{ startDate: `${days}daysAgo`, endDate: 'yesterday' }], ...extra }),
  }, { fetchImpl });
  const totalsQuery = { metrics: metricNames.map((name) => ({ name })) };
  const rowMetrics = [{ name: 'sessions' }, { name: 'engagementRate' }, { name: 'keyEvents' }, { name: 'sessionKeyEventRate' }, { name: 'averageSessionDuration' }];
  const bySessions = [{ metric: { metricName: 'sessions' }, desc: true }];
  const channelQuery = {
    dimensions: [{ name: 'sessionSource' }, { name: 'sessionDefaultChannelGroup' }],
    metrics: rowMetrics, orderBys: bySessions, limit: 50,
  };
  const landingQuery = { dimensions: [{ name: 'landingPage' }], metrics: rowMetrics, orderBys: bySessions, limit: 10 };
  const visitDims = [{ name: 'landingPage' }, { name: 'sessionSource' }, { name: 'sessionDefaultChannelGroup' }];
  const onlyConverted = {
    metricFilter: { filter: { fieldName: 'keyEvents', numericFilter: { operation: 'GREATER_THAN', value: { int64Value: '0' } } } },
    orderBys: [{ metric: { metricName: 'keyEvents' }, desc: true }],
    limit: 50,
  };
  const [totals, landing, channelRows, last28d, conversions28d] = await Promise.all([
    report(7, totalsQuery),
    report(7, landingQuery),
    report(7, channelQuery),
    // 28 天只用于看板对比，失败不影响 7 天数据
    Promise.all([report(28, totalsQuery), report(28, channelQuery), report(28, { ...landingQuery, limit: 25 })])
      .then(([t, c, l]) => ({ ...summarizeGa4(t, c), landingPages: parseLandingRows(l) }))
      .catch(() => null),
    // 转化从哪来：失败时留 null，和“没有转化”（空数组）区分开
    Promise.all([
      report(28, { dimensions: [{ name: 'eventName' }, ...visitDims], metrics: [{ name: 'keyEvents' }], ...onlyConverted }),
      report(28, { dimensions: visitDims, metrics: [{ name: 'keyEvents' }, { name: 'averageSessionDuration' }], ...onlyConverted }),
    ]).then(([events, visits]) => summarizeGa4Conversions(events, visits)).catch(() => null),
  ]);
  const week = summarizeGa4(totals, channelRows);

  return {
    sessions7d: week.sessions,
    activeUsers7d: week.activeUsers,
    engagementRate7d: week.engagementRate,
    keyEvents7d: week.keyEvents,
    conversionRate7d: week.conversionRate,
    avgSessionSec7d: week.avgSessionSec,
    topLandingPages: parseLandingRows(landing),
    channels: week.channels,
    sourceBreakdown: week.sourceBreakdown,
    last28d,
    conversions28d,
  };
}
