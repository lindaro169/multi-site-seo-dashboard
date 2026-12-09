import fs from 'node:fs';
import path from 'node:path';
import { classifyOpportunities, mergeSnowballKeywords } from './lib/gsc-rules.mjs';
import { fetchCloudflareBots } from './lib/cloudflare-bots.mjs';

const DATA_DIR = path.resolve('data/latest');
fs.mkdirSync(DATA_DIR, { recursive: true });

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

async function fetchClarity(token) {
  if (!token) return null;
  const res = await fetch(
    'https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=1&dimension1=URL',
    { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }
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

async function main() {
  const sitesPath = fs.existsSync('sites.json') ? 'sites.json' : 'sites.example.json';
  const sites = readJsonSafe(sitesPath, []);
  const overview = [];
  const priorityIssues = [];
  const questionGaps = [];
  const businessCockpit = [];

  for (const site of sites) {
    const gscCurrent = readJsonSafe(path.join('data/raw', `${site.id}-gsc-90d.json`), []);
    const gscPrev = readJsonSafe(path.join('data/raw', `${site.id}-gsc-prev90d.json`), []);
    const gscAnalysis = classifyOpportunities(gscCurrent, gscPrev, site.brandTerms || []);

    const bots = await fetchCloudflareBots({
      token: process.env.CLOUDFLARE_API_TOKEN,
      zoneId: site.cfZoneId,
      days: 7,
    }).catch((e) => ({ error: e.message }));

    const clarity = await fetchClarity(process.env[site.clarityTokenEnv || '']).catch((e) => ({ error: e.message }));
    const biz = await fetchInternalMetrics(site.internalMetricsUrl, process.env[site.internalMetricsTokenEnv || '']).catch((e) => ({ error: e.message }));

    const prodFile = path.join(DATA_DIR, `${site.id}-product-keywords.json`);
    const quesFile = path.join(DATA_DIR, `${site.id}-question-keywords.json`);
    const prodMerged = mergeSnowballKeywords(
      readJsonSafe(prodFile, []),
      [...gscAnalysis.buckets.striking_distance_8_20, ...gscAnalysis.buckets.micro_volume_high_intent],
      'product'
    );
    const quesMerged = mergeSnowballKeywords(
      readJsonSafe(quesFile, []),
      gscAnalysis.questionQueries,
      'question'
    );
    fs.writeFileSync(prodFile, JSON.stringify(prodMerged.items, null, 2));
    fs.writeFileSync(quesFile, JSON.stringify(quesMerged.items, null, 2));

    overview.push({
      siteId: site.id,
      domain: site.domain,
      updatedAt: new Date().toISOString(),
      strikingDistanceCount: gscAnalysis.buckets.striking_distance_8_20.length,
      lowCtrCount: gscAnalysis.buckets.high_imp_low_ctr.length,
      decayCount: gscAnalysis.buckets.decay_90d.length,
      questionQueriesCount: gscAnalysis.questionQueries.length,
      aiSearchBotHits7d: bots?.totals?.ai_search ?? null,
      errors4xx5xx7d: bots?.errors4xx5xx ?? null,
      topAiCrawledPages: bots?.topAiCrawledPages ?? [],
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
    for (const q of gscAnalysis.questionQueries.slice(0, 25)) {
      questionGaps.push({ siteId: site.id, domain: site.domain, ...q });
    }
  }

  fs.writeFileSync(path.join(DATA_DIR, 'overview.json'), JSON.stringify(overview, null, 2));
  fs.writeFileSync(path.join(DATA_DIR, 'priority-issues.json'), JSON.stringify(priorityIssues, null, 2));
  fs.writeFileSync(path.join(DATA_DIR, 'question-gaps.json'), JSON.stringify(questionGaps, null, 2));
  fs.writeFileSync(path.join(DATA_DIR, 'business-cockpit.json'), JSON.stringify(businessCockpit, null, 2));

  const digest = [
    `# Weekly SEO/GEO Digest (${new Date().toISOString().slice(0, 10)})`,
    '',
    ...overview.map(
      (s) =>
        `- **${s.domain}**: 8-20 seeds=${s.strikingDistanceCount}, low-CTR=${s.lowCtrCount}, decay=${s.decayCount}, questions=${s.questionQueriesCount}, AI-search-bots(7d)=${s.aiSearchBotHits7d ?? 'N/A'}`
    ),
  ].join('\n');
  fs.writeFileSync(path.join(DATA_DIR, 'digest.md'), digest);
  console.log(`Updated ${overview.length} site(s) in data/latest/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
