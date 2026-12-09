const BOT_RULES = [
  ['ai_search', /OAI-SearchBot|PerplexityBot|Claude-SearchBot|ChatGPT-User/i],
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

export async function fetchCloudflareBots({ token, zoneId, days = 7 }) {
  if (!token || !zoneId) return null;
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const query = `
    query ($zoneTag: string!, $since: Time!) {
      viewer {
        zones(filter: { zoneTag: $zoneTag }) {
          httpRequestsAdaptiveGroups(limit: 500, filter: { datetime_geq: $since }, orderBy: [count_DESC]) {
            count
            dimensions { userAgent clientRequestPath edgeResponseStatus }
          }
        }
      }
    }
  `;
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { zoneTag: zoneId, since } }),
  });
  if (!res.ok) throw new Error(`Cloudflare GraphQL error: ${res.status}`);
  const json = await res.json();
  const groups = json?.data?.viewer?.zones?.[0]?.httpRequestsAdaptiveGroups || [];

  const totals = { ai_search: 0, ai_training: 0, search: 0, seo_and_ad: 0 };
  const aiPages = new Map();
  let errors4xx5xx = 0;

  for (const g of groups) {
    const count = g.count || 0;
    const { userAgent, clientRequestPath, edgeResponseStatus } = g.dimensions || {};
    if (edgeResponseStatus >= 400) errors4xx5xx += count;
    const cat = classifyBot(userAgent);
    if (!cat) continue;
    totals[cat] += count;
    if (cat === 'ai_search' && clientRequestPath) {
      aiPages.set(clientRequestPath, (aiPages.get(clientRequestPath) || 0) + count);
    }
  }

  const topAiCrawledPages = [...aiPages.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([path, hits]) => ({ path, hits }));

  return { days, totals, topAiCrawledPages, errors4xx5xx };
}
