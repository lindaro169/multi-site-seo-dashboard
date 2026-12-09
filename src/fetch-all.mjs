import fs from 'node:fs';
import path from 'node:path';
import { classifyOpportunities, mergeSnowballKeywords } from './lib/gsc-rules.mjs';
import { fetchCloudflareBots } from './lib/cloudflare-bots.mjs';
import { fetchGa4Summary, fetchGscRows, fetchJson, getAccessToken, gscWindows, loadServiceAccount } from './lib/google.mjs';

try { process.loadEnvFile('.env'); } catch { /* 没有 .env 就只用已有的环境变量 */ }

const RAW_DIR = path.resolve('data/raw');
const DATA_DIR = path.resolve('data/latest');
fs.mkdirSync(RAW_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2));
const errMsg = (e) => String(e?.message || e).slice(0, 200);

async function fetchClarity(token) {
  if (!token) return null;
  const res = await fetch(
    'https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=1&dimension1=URL',
    { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15_000) }
  );
  if (res.status === 429) return { warning: 'Clarity 10/day quota reached' };
  if (!res.ok) return { error: `Clarity HTTP ${res.status}` };
  return res.json();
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

/** 有服务账号就自动拉 GSC 写进 data/raw；没有就沿用手动放进去的文件 */
async function syncGsc(site, token) {
  if (!token || !site.gscSiteUrl) return 'manual_files';
  const w = gscWindows();
  const [current, previous] = await Promise.all([
    fetchGscRows({ token, siteUrl: site.gscSiteUrl, startDate: w.current[0], endDate: w.current[1] }),
    fetchGscRows({ token, siteUrl: site.gscSiteUrl, startDate: w.previous[0], endDate: w.previous[1] }),
  ]);
  writeJson(path.join(RAW_DIR, `${site.id}-gsc-90d.json`), current);
  writeJson(path.join(RAW_DIR, `${site.id}-gsc-prev90d.json`), previous);
  return `api:${current.length}_rows`;
}

async function main() {
  const sitesPath = fs.existsSync('sites.json') ? 'sites.json' : 'sites.example.json';
  const sites = readJsonSafe(sitesPath, []);
  const overview = [];
  const priorityIssues = [];
  const questionGaps = [];
  const businessCockpit = [];
  const ga4Report = [];

  const serviceAccount = loadServiceAccount(process.env.GOOGLE_APPLICATION_CREDENTIALS);
  const googleToken = serviceAccount ? await getAccessToken(serviceAccount) : null;
  const cookieless = await fetchCookielessStats().catch((e) => ({ error: errMsg(e) }));
  if (cookieless) writeJson(path.join(DATA_DIR, 'cookieless-stats.json'), cookieless);

  for (const site of sites) {
    const gscStatus = await syncGsc(site, googleToken).catch((e) => `error: ${errMsg(e)}`);
    const gscCurrent = readJsonSafe(path.join(RAW_DIR, `${site.id}-gsc-90d.json`), []);
    const gscPrev = readJsonSafe(path.join(RAW_DIR, `${site.id}-gsc-prev90d.json`), []);
    const gscAnalysis = classifyOpportunities(gscCurrent, gscPrev, site.brandTerms || []);

    const bots = await fetchCloudflareBots({
      token: process.env.CLOUDFLARE_API_TOKEN,
      zoneId: site.cfZoneId,
      days: 7,
    }).catch((e) => ({ error: errMsg(e) }));

    const ga4 = googleToken && site.ga4PropertyId
      ? await fetchGa4Summary({ token: googleToken, propertyId: site.ga4PropertyId }).catch((e) => ({ error: errMsg(e) }))
      : null;
    if (ga4) ga4Report.push({ siteId: site.id, domain: site.domain, ...ga4 });

    const clarity = await fetchClarity(process.env[site.clarityTokenEnv || '']).catch((e) => ({ error: errMsg(e) }));
    const biz = await fetchInternalMetrics(site.internalMetricsUrl, process.env[site.internalMetricsTokenEnv || '']).catch((e) => ({ error: errMsg(e) }));
    const cl = cookieless?.sites?.find((s) => s.site_id === site.id) || null;

    const prodFile = path.join(DATA_DIR, `${site.id}-product-keywords.json`);
    const quesFile = path.join(DATA_DIR, `${site.id}-question-keywords.json`);
    const prodMerged = mergeSnowballKeywords(
      readJsonSafe(prodFile, []),
      [...gscAnalysis.buckets.striking_distance_8_20, ...gscAnalysis.buckets.micro_volume_high_intent],
      'product'
    );
    const quesMerged = mergeSnowballKeywords(readJsonSafe(quesFile, []), gscAnalysis.questionQueries, 'question');
    writeJson(prodFile, prodMerged.items);
    writeJson(quesFile, quesMerged.items);

    overview.push({
      siteId: site.id,
      domain: site.domain,
      updatedAt: new Date().toISOString(),
      gscStatus,
      strikingDistanceCount: gscAnalysis.buckets.striking_distance_8_20.length,
      lowCtrCount: gscAnalysis.buckets.high_imp_low_ctr.length,
      decayCount: gscAnalysis.buckets.decay_90d.length,
      questionQueriesCount: gscAnalysis.questionQueries.length,
      aiSearchBotHits7d: bots?.totals?.ai_search ?? null,
      errors4xx5xx7d: bots?.errors4xx5xx ?? null,
      topAiCrawledPages: bots?.topAiCrawledPages ?? [],
      ga4Sessions7d: ga4?.sessions7d ?? null,
      ga4KeyEvents7d: ga4?.keyEvents7d ?? null,
      cookielessPv7d: cl?.pv ?? null,
      cookielessUv7d: cl?.uv ?? null,
      aiReferralVisitors7d: cl?.ai_visitors ?? null,
      fakeTrafficAlerts: cl?.fake_traffic_alerts ?? [],
      clarityStatus: clarity ? (clarity.error || clarity.warning || 'ok') : 'not_configured',
    });

    if (biz && !biz.error) {
      businessCockpit.push({ ...biz, admin_url: biz.admin_url || site.adminUrl || null });
    }
    for (const item of gscAnalysis.buckets.high_imp_low_ctr.slice(0, 10)) {
      priorityIssues.push({ siteId: site.id, domain: site.domain, issueType: 'high_imp_low_ctr', ...item });
    }
    for (const item of gscAnalysis.buckets.decay_90d.slice(0, 10)) {
      priorityIssues.push({ siteId: site.id, domain: site.domain, issueType: 'decay_90d', ...item });
    }
    for (const alert of cl?.fake_traffic_alerts ?? []) {
      priorityIssues.push({ siteId: site.id, domain: site.domain, issueType: `fake_traffic:${alert.type}`, ...alert });
    }
    for (const q of gscAnalysis.questionQueries.slice(0, 25)) {
      questionGaps.push({ siteId: site.id, domain: site.domain, ...q });
    }
  }

  writeJson(path.join(DATA_DIR, 'overview.json'), overview);
  writeJson(path.join(DATA_DIR, 'priority-issues.json'), priorityIssues);
  writeJson(path.join(DATA_DIR, 'question-gaps.json'), questionGaps);
  writeJson(path.join(DATA_DIR, 'business-cockpit.json'), businessCockpit);
  writeJson(path.join(DATA_DIR, 'ga4.json'), ga4Report);

  const na = (v) => v ?? 'N/A';
  const digest = [
    `# Weekly SEO/GEO Digest (${new Date().toISOString().slice(0, 10)})`,
    '',
    ...overview.map((s) =>
      `- **${s.domain}**: 8-20 seeds=${s.strikingDistanceCount}, low-CTR=${s.lowCtrCount}, decay=${s.decayCount}, questions=${s.questionQueriesCount}, ` +
      `AI-search-bots(7d)=${na(s.aiSearchBotHits7d)}, GA4 sessions(7d)=${na(s.ga4Sessions7d)}, cookieless UV(7d)=${na(s.cookielessUv7d)}, ` +
      `AI referral visitors(7d)=${na(s.aiReferralVisitors7d)}, fake-traffic alerts=${s.fakeTrafficAlerts.length}`
    ),
  ].join('\n');
  fs.writeFileSync(path.join(DATA_DIR, 'digest.md'), digest);
  console.log(`Updated ${overview.length} site(s) in data/latest/`);
}

main().catch((err) => {
  console.error(errMsg(err));
  process.exit(1);
});
