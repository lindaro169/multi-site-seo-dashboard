// 用 Google 服务账号自动拉取 Search Console 和 GA4 数据，不需要安装任何 SDK。
// 准备：在 Google Cloud 建服务账号并下载 JSON 密钥，.env 里填 GOOGLE_APPLICATION_CREDENTIALS=密钥文件路径；
// 再把服务账号邮箱加为 Search Console 资源的用户、GA4 媒体资源的查看者。
import fs from 'node:fs';
import crypto from 'node:crypto';

const SCOPES = [
  'https://www.googleapis.com/auth/webmasters.readonly',
  'https://www.googleapis.com/auth/analytics.readonly',
].join(' ');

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

/** 拉一个时间窗口的 query × page 数据，最多 4 页 × 25000 行 */
export async function fetchGscRows({ token, siteUrl, startDate, endDate, maxPages = 4, fetchImpl }) {
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const rows = [];
  for (let page = 0; page < maxPages; page++) {
    const data = await fetchJson(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ startDate, endDate, dimensions: ['query', 'page'], rowLimit: 25000, startRow: page * 25000 }),
    }, { fetchImpl });
    const batch = data.rows || [];
    for (const r of batch) {
      rows.push({ query: r.keys?.[0] || '', page: r.keys?.[1] || '', clicks: r.clicks || 0, impressions: r.impressions || 0, ctr: r.ctr || 0, position: r.position || 0 });
    }
    if (batch.length < 25000) break;
  }
  return rows;
}

/** GA4 最近 7 天的基础指标 + 前 10 个着陆页 */
export async function fetchGa4Summary({ token, propertyId, fetchImpl }) {
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const dateRanges = [{ startDate: '7daysAgo', endDate: 'yesterday' }];
  const metricNames = ['sessions', 'activeUsers', 'engagementRate', 'keyEvents'];
  const [totals, landing] = await Promise.all([
    fetchJson(url, { method: 'POST', headers, body: JSON.stringify({ dateRanges, metrics: metricNames.map((name) => ({ name })) }) }, { fetchImpl }),
    fetchJson(url, {
      method: 'POST', headers,
      body: JSON.stringify({
        dateRanges, dimensions: [{ name: 'landingPage' }],
        metrics: [{ name: 'sessions' }, { name: 'engagementRate' }, { name: 'keyEvents' }],
        orderBys: [{ metric: { metricName: 'sessions' }, desc: true }], limit: 10,
      }),
    }, { fetchImpl }),
  ]);
  const t = totals.rows?.[0]?.metricValues || [];
  const num = (v) => Number(v?.value || 0);
  return {
    sessions7d: num(t[0]),
    activeUsers7d: num(t[1]),
    engagementRate7d: Number(num(t[2]).toFixed(3)),
    keyEvents7d: num(t[3]),
    topLandingPages: (landing.rows || []).map((r) => ({
      page: r.dimensionValues?.[0]?.value || '',
      sessions: num(r.metricValues?.[0]),
      engagementRate: Number(num(r.metricValues?.[1]).toFixed(3)),
      keyEvents: num(r.metricValues?.[2]),
    })),
  };
}
