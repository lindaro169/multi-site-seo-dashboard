// 零配置本地 GEO 基建体检：仅用标准 HTTP 检查每个站点的
// 1. robots.txt 是否放行主流 AI 爬虫
// 2. /llms.txt 是否存在且非空
// 3. 首页是否包含 Organization（含 LocalBusiness/Corporation）与 sameAs JSON-LD
// 4. sitemap.xml 是否可用及收录 URL 总数

export const KEY_AI_BOTS = [
  'OAI-SearchBot',
  'GPTBot',
  'PerplexityBot',
  'Claude-SearchBot',
  'ClaudeBot',
  'Google-Extended',
];

/** 解析 robots.txt，判断每个主流 AI 爬虫是否被根路径（/）封禁 */
export function parseRobotsForAiBots(robotsText = '', bots = KEY_AI_BOTS) {
  const groups = new Map();
  let activeAgents = [];

  for (const rawLine of String(robotsText || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) {
      activeAgents = [];
      continue;
    }
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const directive = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();

    if (directive === 'user-agent') {
      const agent = value.toLowerCase();
      if (!groups.has(agent)) groups.set(agent, { allow: [], disallow: [] });
      activeAgents.push(agent);
    } else if ((directive === 'disallow' || directive === 'allow') && activeAgents.length > 0) {
      for (const agent of activeAgents) {
        groups.get(agent)[directive].push(value);
      }
    }
  }

  const isRootBlocked = (rules) => {
    if (!rules) return false;
    const hasRootAllow = rules.allow.some((p) => p === '/' || p === '/*');
    const hasRootDisallow = rules.disallow.some((p) => p === '/' || p === '/*');
    return hasRootDisallow && !hasRootAllow;
  };

  const wildcardRules = groups.get('*') || null;
  const blockedAiBots = [];
  const allowedAiBots = [];

  for (const bot of bots) {
    const specific = groups.get(bot.toLowerCase()) || null;
    const rules = specific || wildcardRules;
    if (isRootBlocked(rules)) {
      blockedAiBots.push(bot);
    } else {
      allowedAiBots.push(bot);
    }
  }

  return {
    allAllowed: blockedAiBots.length === 0,
    allowedAiBots,
    blockedAiBots,
  };
}

/** 从首页 HTML 提取所有 JSON-LD 对象，检查 Organization / LocalBusiness / Corporation 及 sameAs */
export function inspectHomepageJsonLd(html = '') {
  const scripts = [...String(html || '').matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  const nodes = [];

  const collect = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (const item of obj) collect(item);
      return;
    }
    nodes.push(obj);
    if (Array.isArray(obj['@graph'])) collect(obj['@graph']);
  };

  for (const m of scripts) {
    try {
      collect(JSON.parse(m[1].trim()));
    } catch { /* ignore invalid JSON-LD block */ }
  }

  const ORG_TYPES = new Set(['organization', 'localbusiness', 'corporation', 'onlinestore', 'store']);
  let hasOrganization = false;
  const sameAsSet = new Set();

  for (const node of nodes) {
    const types = (Array.isArray(node['@type']) ? node['@type'] : [node['@type']])
      .filter(Boolean)
      .map((t) => String(t).toLowerCase());
    if (types.some((t) => ORG_TYPES.has(t))) {
      hasOrganization = true;
      const rawSameAs = node.sameAs;
      const list = Array.isArray(rawSameAs) ? rawSameAs : (typeof rawSameAs === 'string' ? [rawSameAs] : []);
      for (const u of list) {
        if (typeof u === 'string' && /^https?:\/\//i.test(u.trim())) sameAsSet.add(u.trim());
      }
    }
  }

  return {
    jsonLdCount: scripts.length,
    hasOrganization,
    sameAsCount: sameAsSet.size,
    sameAsLinks: [...sameAsSet],
  };
}

/** 从 sitemap.xml 或 sitemapindex 文本中提取 <loc> 列表 */
export function extractSitemapLocs(xml = '') {
  const text = String(xml || '');
  const isIndex = /<sitemapindex\b/i.test(text);
  const locs = [...text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].trim());
  return { isIndex, locs };
}

async function fetchTextSafe(url, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'multi-site-seo-dashboard/1.2 (+https://github.com/lindaro169/multi-site-seo-dashboard)' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    return { ok: false, status: 0, text: '', error: String(err?.message || err).slice(0, 120) };
  }
}

/** 递归读取 sitemap（最多 2 层、最多展开 10 个子 sitemap），返回去重后的 URL 列表 */
export async function fetchSitemapUrls(sitemapUrl, { fetchImpl = fetch, maxSubSitemaps = 10 } = {}) {
  const first = await fetchTextSafe(sitemapUrl, { fetchImpl });
  if (!first.ok) return { ok: false, status: first.status, urls: [], error: first.error || `HTTP ${first.status}` };
  const parsed = extractSitemapLocs(first.text);
  if (!parsed.isIndex) {
    return { ok: true, status: first.status, urls: [...new Set(parsed.locs)] };
  }
  const all = new Set();
  for (const childUrl of parsed.locs.slice(0, maxSubSitemaps)) {
    const child = await fetchTextSafe(childUrl, { fetchImpl });
    if (!child.ok) continue;
    for (const u of extractSitemapLocs(child.text).locs) all.add(u);
  }
  return { ok: true, status: first.status, urls: [...all], childSitemapsChecked: Math.min(parsed.locs.length, maxSubSitemaps) };
}

/**
 * 执行单站 4 项免费 GEO 基建体检：
 * 1. robots.txt 放行 AI 爬虫
 * 2. /llms.txt 可访问且非空
 * 3. 首页 Organization + sameAs JSON-LD
 * 4. sitemap.xml 可访问且含 URL
 */
export async function checkGeoHygiene({ domain, sitemapUrl, fetchImpl = fetch } = {}) {
  if (!domain) return null;
  const origin = /^https?:\/\//i.test(domain) ? domain.replace(/\/$/, '') : `https://${domain}`;
  const smUrl = sitemapUrl || `${origin}/sitemap.xml`;

  const [robotsRes, llmsRes, homeRes, sitemapRes] = await Promise.all([
    fetchTextSafe(`${origin}/robots.txt`, { fetchImpl }),
    fetchTextSafe(`${origin}/llms.txt`, { fetchImpl }),
    fetchTextSafe(`${origin}/`, { fetchImpl }),
    fetchSitemapUrls(smUrl, { fetchImpl }),
  ]);

  const robots = robotsRes.ok
    ? { ok: true, ...parseRobotsForAiBots(robotsRes.text) }
    : { ok: false, status: robotsRes.status, allAllowed: true, allowedAiBots: KEY_AI_BOTS, blockedAiBots: [] };

  const llmsBytes = llmsRes.ok ? Buffer.byteLength(llmsRes.text.trim(), 'utf8') : 0;
  const llmsTxt = {
    ok: llmsRes.ok && llmsBytes >= 20 && !/<html[\s>]/i.test(llmsRes.text.slice(0, 200)),
    status: llmsRes.status,
    bytes: llmsBytes,
  };

  const schema = homeRes.ok
    ? { ok: true, ...inspectHomepageJsonLd(homeRes.text) }
    : { ok: false, status: homeRes.status, jsonLdCount: 0, hasOrganization: false, sameAsCount: 0, sameAsLinks: [] };

  const sitemap = {
    ok: sitemapRes.ok && sitemapRes.urls.length > 0,
    url: smUrl,
    urlCount: sitemapRes.urls.length,
    status: sitemapRes.status,
  };

  const passChecks = [
    robots.allAllowed,
    llmsTxt.ok,
    schema.hasOrganization && schema.sameAsCount > 0,
    sitemap.ok,
  ];
  const score = passChecks.filter(Boolean).length;

  return {
    checkedAt: new Date().toISOString(),
    score,
    maxScore: 4,
    checks: {
      aiBotsAllowed: robots.allAllowed,
      blockedAiBots: robots.blockedAiBots,
      llmsTxtOk: llmsTxt.ok,
      llmsTxtBytes: llmsTxt.bytes,
      hasOrganizationSchema: schema.hasOrganization,
      sameAsCount: schema.sameAsCount,
      sitemapOk: sitemap.ok,
      sitemapUrlCount: sitemap.urlCount,
    },
  };
}
