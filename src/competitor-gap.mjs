// 竞品关键词差集：竞品在 Google 有排名、而你的站在 GSC 里一次都没出现过的词。
// 用法：npm run competitor-gap -- <siteId> <competitor1.com> [competitor2.com ...]
// 每个竞品调一次 AgentGate /v1/seo/bulk-data（最多 100 词，约 $0.05/次），需要 .env 里的 AGENTGATE_KEY。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const readJsonSafe = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };

/** 把 AgentGate /v1/seo/bulk-data 返回的排名词条目整理成简单字段 */
export function normalizeRankedKeyword(item, competitor) {
  const kd = item?.keyword_data || {};
  const serp = item?.ranked_serp_element?.serp_item || {};
  const keyword = String(kd.keyword || '').trim();
  if (!keyword) return null;
  return {
    keyword,
    competitor,
    searchVolume: kd.keyword_info?.search_volume ?? null,
    competitorRank: serp.rank_group ?? serp.rank_absolute ?? null,
    competitorUrl: serp.url || '',
    intent: kd.search_intent_info?.main_intent || null,
  };
}

/** 差集：去掉自己已经有曝光的词，多个竞品都排上的词排在前面，再按搜索量排 */
export function keywordGap(competitorKeywords, ownQueries) {
  const own = new Set([...ownQueries].map((q) => String(q).trim().toLowerCase()));
  const byKw = new Map();
  for (const k of competitorKeywords) {
    if (!k) continue;
    const key = k.keyword.toLowerCase();
    if (own.has(key)) continue;
    const prev = byKw.get(key);
    if (prev) {
      prev.competitors.push({ domain: k.competitor, rank: k.competitorRank, url: k.competitorUrl });
      prev.searchVolume = Math.max(prev.searchVolume ?? 0, k.searchVolume ?? 0);
    } else {
      byKw.set(key, {
        keyword: k.keyword, searchVolume: k.searchVolume, intent: k.intent,
        competitors: [{ domain: k.competitor, rank: k.competitorRank, url: k.competitorUrl }],
      });
    }
  }
  return [...byKw.values()].sort((a, b) =>
    b.competitors.length - a.competitors.length || (b.searchVolume ?? 0) - (a.searchVolume ?? 0));
}

export async function fetchCompetitorKeywords({ baseUrl, apiKey, domain, limit = 100, fetchImpl = fetch }) {
  const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/v1/seo/bulk-data`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain, type: 'keywords', limit }),
    signal: AbortSignal.timeout(60_000),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 404) return { items: [], costUsd: 0 }; // 查无数据，AgentGate 不扣费
  if (!res.ok) throw new Error(`AgentGate HTTP ${res.status}: ${json?.error?.message || json?.error?.code || 'request failed'}`);
  return {
    items: (json?.data?.items || []).map((i) => normalizeRankedKeyword(i, domain)).filter(Boolean),
    costUsd: json?.meta?.cost_usd ?? 0,
  };
}

function ownQueriesFor(siteId) {
  const rows = [
    ...readJsonSafe(`data/raw/${siteId}-gsc-90d.json`, []),
    ...readJsonSafe(`data/latest/${siteId}-product-keywords.json`, []),
    ...readJsonSafe(`data/latest/${siteId}-question-keywords.json`, []),
  ];
  return rows.map((r) => r.query).filter(Boolean);
}

async function main() {
  try { process.loadEnvFile('.env'); } catch { /* 没有 .env */ }
  const [siteId, ...competitors] = process.argv.slice(2);
  if (!siteId || competitors.length === 0) {
    console.error('Usage: npm run competitor-gap -- <siteId> <competitor1.com> [competitor2.com ...]');
    process.exit(1);
  }
  if (!process.env.AGENTGATE_KEY) {
    console.error('Missing AGENTGATE_KEY in .env (get one at https://agentgate.top/dashboard)');
    process.exit(1);
  }
  const baseUrl = process.env.AGENTGATE_BASE_URL || 'https://api.agentgate.top';
  const all = [];
  let totalCost = 0;
  for (const domain of competitors.slice(0, 5)) {
    const r = await fetchCompetitorKeywords({ baseUrl, apiKey: process.env.AGENTGATE_KEY, domain });
    totalCost += r.costUsd;
    all.push(...r.items);
    console.log(`${domain}: ${r.items.length} ranking keywords ($${r.costUsd})`);
  }
  const gap = keywordGap(all, ownQueriesFor(siteId));
  fs.mkdirSync('data/latest', { recursive: true });
  const out = path.join('data/latest', `${siteId}-competitor-gap.json`);
  fs.writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), competitors, items: gap }, null, 2));
  console.log(`${gap.length} gap keywords -> ${out} (total cost $${totalCost.toFixed(4)})`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(String(err?.message || err)); process.exit(1); });
}
