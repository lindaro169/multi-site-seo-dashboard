// 无记忆 AI 推荐可见度抽测（调用 AgentGate POST /v1/seo/ai-visibility + GET /v1/jobs/:id）。
// 用法：
//   npm run geo-probe -- <siteId> (--prompts "q1,q2" | --use-gsc-queries) [--engines chatgpt,perplexity,google_ai_overview] [--country us] [--limit 8] [--dry-run]
// 默认不会把 Search Console 查询词发出去：必须显式传 --prompts，或 --use-gsc-queries 同意从本地数据挑词。
// 费用：$0.004 / 条答上的回答（提交时按 prompts × engines 预扣，没答上的自动退回）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ENGINES = ['chatgpt', 'perplexity', 'google_ai_overview'];
export const VALID_ENGINES = ['chatgpt', 'gemini', 'perplexity', 'copilot', 'google_ai_overview', 'google_ai_mode'];
export const PRICE_PER_ANSWER_USD = 0.004;

const readJsonSafe = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };

/** 从本地问题词与高意图长尾词里自动挑出无记忆抽测问题（优先具体场景超长尾） */
export function selectProbePrompts({ questionKeywords = [], productKeywords = [], limit = 8 } = {}) {
  const maxPrompts = Math.min(Math.max(1, limit), 10);
  const picked = [];
  const seen = new Set();
  const add = (query, bucket) => {
    const q = String(query || '').trim();
    const key = q.toLowerCase();
    if (!q || seen.has(key) || q.length > 500) return;
    seen.add(key);
    picked.push({ prompt: q, bucket });
  };

  // 优先选多词具体场景问句（>=4 个词），再补其他问题词与高意图产品词
  const sortedQuestions = [...questionKeywords].sort((a, b) => (b.impressions || 0) - (a.impressions || 0));
  for (const q of sortedQuestions) {
    if (picked.length >= maxPrompts) break;
    const words = String(q.query || '').trim().split(/\s+/).length;
    if (words >= 4) add(q.query, 'long_tail_question');
  }
  for (const q of sortedQuestions) {
    if (picked.length >= maxPrompts) break;
    add(q.query, 'question');
  }
  const sortedProducts = [...productKeywords]
    .filter((p) => p.isHighIntentSpec || String(p.query || '').trim().split(/\s+/).length >= 3)
    .sort((a, b) => (b.impressions || 0) - (a.impressions || 0));
  for (const p of sortedProducts) {
    if (picked.length >= maxPrompts) break;
    add(p.query, 'high_intent_long_tail');
  }
  return picked.slice(0, maxPrompts);
}

/** 汇总 AI 回答中实际被引用的竞品页面 URL 榜单，方便 /audit-page 对标拆解 */
export function extractTopCitedUrls(answers = [], ownDomain = '') {
  const own = String(ownDomain || '').toLowerCase().replace(/^www\./, '');
  const byUrl = new Map();
  for (const a of answers) {
    if (!a?.answered) continue;
    for (const c of a.citations || []) {
      const url = String(c?.url || '').trim();
      if (!url) continue;
      let host = '';
      try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { host = String(c?.domain || '').toLowerCase(); }
      const isOwn = Boolean(own && (host === own || host.endsWith(`.${own}`)));
      const prev = byUrl.get(url) || { url, domain: host, title: c?.title || '', isOwn, citations: 0, engines: new Set(), prompts: new Set() };
      prev.citations += 1;
      if (!prev.title && c?.title) prev.title = c.title;
      if (a.engine) prev.engines.add(a.engine);
      if (a.prompt) prev.prompts.add(a.prompt);
      byUrl.set(url, prev);
    }
  }
  return [...byUrl.values()]
    .map((u) => ({
      url: u.url,
      domain: u.domain,
      title: u.title,
      isOwn: u.isOwn,
      citations: u.citations,
      engines: [...u.engines],
      prompts: [...u.prompts],
    }))
    .sort((a, b) => b.citations - a.citations)
    .slice(0, 30);
}

export async function runAiVisibilityProbe({
  baseUrl = 'https://api.agentgate.top',
  apiKey,
  prompts,
  brand,
  domain,
  engines = DEFAULT_ENGINES,
  country = 'us',
  pollIntervalMs = 15_000,
  maxWaitMs = 300_000,
  fetchImpl = fetch,
  sleepImpl = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const root = baseUrl.replace(/\/$/, '');
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  const submitRes = await fetchImpl(`${root}/v1/seo/ai-visibility`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ prompts, brand, domain, engines, country }),
    signal: AbortSignal.timeout(30_000),
  });
  const submitJson = await submitRes.json().catch(() => ({}));
  if (!submitRes.ok) {
    throw new Error(`AgentGate HTTP ${submitRes.status}: ${submitJson?.error?.message || submitJson?.error?.code || 'submit failed'}`);
  }

  const jobId = submitJson?.data?.job_id;
  if (!jobId) throw new Error('AgentGate did not return job_id');

  const deadline = Date.now() + maxWaitMs;
  while (Date.now() <= deadline) {
    const pollRes = await fetchImpl(`${root}/v1/jobs/${encodeURIComponent(jobId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(30_000),
    });
    const pollJson = await pollRes.json().catch(() => ({}));
    if (!pollRes.ok) {
      throw new Error(`AgentGate poll HTTP ${pollRes.status}: ${pollJson?.error?.message || 'poll failed'}`);
    }
    const status = pollJson?.data?.status;
    if (status === 'succeeded') {
      const data = pollJson.data || {};
      return {
        jobId,
        status: 'succeeded',
        costUsd: pollJson?.meta?.cost_usd ?? 0,
        refundedUsd: pollJson?.meta?.refunded_usd ?? 0,
        brand: data.brand || brand,
        domain: data.domain || domain,
        answered: data.answered ?? 0,
        notAnswered: data.not_answered ?? 0,
        brandMentionRate: data.brand_mention_rate ?? 0,
        domainCitationRate: data.domain_citation_rate ?? 0,
        byEngine: data.by_engine || {},
        topCitedDomains: data.top_cited_domains || [],
        topCitedUrls: extractTopCitedUrls(data.answers || [], domain),
        answers: data.answers || [],
      };
    }
    if (status === 'failed') {
      throw new Error(`AI visibility job ${jobId} failed: ${pollJson?.data?.reason || 'unknown'}`);
    }
    await sleepImpl(pollIntervalMs);
  }
  throw new Error(`Timed out waiting for job ${jobId} (check GET ${root}/v1/jobs/${jobId})`);
}

function parseCli(argv) {
  const opts = { siteId: '', promptsRaw: '', enginesRaw: '', country: 'us', limit: 8, dryRun: false, useGscQueries: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--prompts') opts.promptsRaw = argv[++i] || '';
    else if (a === '--engines') opts.enginesRaw = argv[++i] || '';
    else if (a === '--country') opts.country = argv[++i] || 'us';
    else if (a === '--limit') opts.limit = parseInt(argv[++i] || '8', 10) || 8;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--use-gsc-queries') opts.useGscQueries = true;
    else if (!a.startsWith('--') && !opts.siteId) opts.siteId = a;
  }
  return opts;
}

async function main() {
  try { process.loadEnvFile('.env'); } catch { /* 没有 .env */ }
  const opts = parseCli(process.argv.slice(2));
  if (!opts.siteId) {
    console.error('Usage: npm run geo-probe -- <siteId> (--prompts "q1,q2" | --use-gsc-queries) [--engines chatgpt,perplexity,google_ai_overview] [--country us] [--limit 8] [--dry-run]');
    process.exit(1);
  }
  const sites = readJsonSafe(fs.existsSync('sites.json') ? 'sites.json' : 'sites.example.json', []);
  const site = sites.find((s) => s.id === opts.siteId || s.domain === opts.siteId);
  if (!site) {
    console.error(`Site "${opts.siteId}" not found in sites.json`);
    process.exit(1);
  }

  const engines = opts.enginesRaw
    ? opts.enginesRaw.split(',').map((e) => e.trim().toLowerCase()).filter((e) => VALID_ENGINES.includes(e))
    : DEFAULT_ENGINES;
  if (!engines.length) {
    console.error(`Invalid engines. Valid options: ${VALID_ENGINES.join(', ')}`);
    process.exit(1);
  }

  if (!opts.promptsRaw && !opts.useGscQueries) {
    console.error(
      'No prompts given. Nothing was sent.\n' +
      '  --prompts "q1,q2"    send only the questions you type\n' +
      '  --use-gsc-queries    pick questions from your local Search Console data and send them to AgentGate (add --dry-run to preview first)'
    );
    process.exit(1);
  }

  const promptSpecs = opts.promptsRaw
    ? opts.promptsRaw.split(',').map((p) => p.trim()).filter(Boolean).slice(0, 10).map((p) => ({ prompt: p, bucket: 'manual' }))
    : selectProbePrompts({
        questionKeywords: readJsonSafe(`data/latest/${site.id}-question-keywords.json`, []),
        productKeywords: readJsonSafe(`data/latest/${site.id}-product-keywords.json`, []),
        limit: opts.limit,
      });

  if (!promptSpecs.length) {
    console.error('No prompts found. Run `npm run fetch` first or pass --prompts "question 1,question 2".');
    process.exit(1);
  }

  const prompts = promptSpecs.map((p) => p.prompt);
  const brand = site.brandTerms?.[0] || site.domain.split('.')[0];
  const maxCost = Number((prompts.length * engines.length * PRICE_PER_ANSWER_USD).toFixed(4));

  if (opts.dryRun) {
    console.log(JSON.stringify({ siteId: site.id, domain: site.domain, brand, engines, country: opts.country, estimatedMaxCostUsd: maxCost, prompts: promptSpecs }, null, 2));
    return;
  }

  if (!process.env.AGENTGATE_KEY) {
    console.error('Missing AGENTGATE_KEY in .env (get one at https://agentgate.top/dashboard)');
    process.exit(1);
  }

  console.log(`Submitting ${prompts.length} prompt(s) × ${engines.length} engine(s) for ${site.domain} (max hold $${maxCost})...`);
  const result = await runAiVisibilityProbe({
    baseUrl: process.env.AGENTGATE_BASE_URL || 'https://api.agentgate.top',
    apiKey: process.env.AGENTGATE_KEY,
    prompts,
    brand,
    domain: site.domain,
    engines,
    country: opts.country,
  });

  fs.mkdirSync('data/latest', { recursive: true });
  const out = path.join('data/latest', `${site.id}-ai-visibility.json`);
  const payload = {
    generatedAt: new Date().toISOString(),
    siteId: site.id,
    promptSpecs,
    ...result,
  };
  fs.writeFileSync(out, JSON.stringify(payload, null, 2));
  console.log(
    `Done (${result.answered} answered, cost $${result.costUsd}, refunded $${result.refundedUsd}): ` +
    `brand mention ${(result.brandMentionRate * 100).toFixed(1)}%, domain cited ${(result.domainCitationRate * 100).toFixed(1)}% -> ${out}`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(String(err?.message || err)); process.exit(1); });
}
