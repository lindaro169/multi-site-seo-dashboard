// AI 搜索类：爬虫名同时用于本地归类和查询里的页面过滤
const AI_SEARCH_AGENTS = ['OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Perplexity-User', 'Claude-SearchBot', 'Claude-User'];

const BOT_RULES = [
  ['ai_search', new RegExp(AI_SEARCH_AGENTS.join('|'), 'i')],
  ['ai_training', /GPTBot|ClaudeBot|Google-Extended|Bytespider/i],
  ['search', /Googlebot|Bingbot|YandexBot|DuckDuckBot|Applebot/i],
  ['seo_and_ad', /AhrefsBot|SemrushBot|MJ12bot|Mediapartners-Google|AdsBot-Google/i],
];

export function classifyBot(ua = '') {
  for (const [bucket, re] of BOT_RULES) {
    if (re.test(ua)) return bucket;
  }
  return null;
}

// 扫描器常冒充 AI 爬虫去探测 /.env 等路径，爬虫统计只算成功返回的请求
const OK = ', edgeResponseStatus_lt: 300';

// 三个数分别聚合：混在一个「UA × 路径 × 状态码」查询里会被行数上限截断
const buildQuery = () => {
  const aiFilter = AI_SEARCH_AGENTS.map((name) => `{ userAgent_like: "%${name}%" }`).join(', ');
  const groups = (alias, limit, filter, dimension) =>
    `${alias}: httpRequestsAdaptiveGroups(limit: ${limit}, filter: { datetime_geq: $since${filter} }, orderBy: [count_DESC]) { count dimensions { ${dimension} } }`;
  return `
    query ($zoneTag: string!, $since: Time!) {
      viewer {
        zones(filter: { zoneTag: $zoneTag }) {
          ${groups('agents', 10000, OK, 'userAgent')}
          ${groups('errors', 200, ', edgeResponseStatus_geq: 400', 'edgeResponseStatus')}
          ${groups('aiPages', 5, `${OK}, OR: [${aiFilter}]`, 'clientRequestPath')}
        }
      }
    }
  `;
};

export async function fetchCloudflareBots({ token, zoneId, days = 7, fetchImpl = fetch }) {
  if (!token || !zoneId) return null;
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const res = await fetchImpl('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: buildQuery(), variables: { zoneTag: zoneId, since } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Cloudflare GraphQL error: ${res.status}`);
  const json = await res.json();
  if (json?.errors?.length) throw new Error(`Cloudflare GraphQL error: ${json.errors[0].message}`);
  const zone = json?.data?.viewer?.zones?.[0];
  if (!zone) throw new Error('Cloudflare zone not found: check cfZoneId and the token permissions');

  const totals = { ai_search: 0, ai_training: 0, search: 0, seo_and_ad: 0 };
  for (const g of zone.agents || []) {
    const cat = classifyBot(g.dimensions?.userAgent);
    if (cat) totals[cat] += g.count || 0;
  }
  const errors4xx5xx = (zone.errors || []).reduce((sum, g) => sum + (g.count || 0), 0);
  const topAiCrawledPages = (zone.aiPages || []).map((g) => ({ path: g.dimensions.clientRequestPath, hits: g.count }));

  return { days, totals, topAiCrawledPages, errors4xx5xx };
}
