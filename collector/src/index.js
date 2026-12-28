// 收数 Worker：各站把访问转发到 POST /ingest，看板用 GET /api/stats 拉汇总。
// 密钥（wrangler secret put）：INGEST_SECRET（站点转发用）、STATS_TOKEN（看板读取用）、HASH_SECRET（访客哈希的盐）
import {
  buildEvent, constantTimeEqual, detectFakeTraffic, isLegalPath,
  matchAllowedOrigin, parseAllowedOrigins, utcDay,
} from './lib.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

const RETENTION_DAYS = 90;
// 转化路径：每个站最多返回最近 5 次转化，每次最多 20 个页面；全部站合计最多查 30 次
const PATHS_PER_SITE = 5;
const PATH_LOOKUPS_MAX = 30;
const PATH_PAGES_MAX = 20;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (request.method === 'POST' && url.pathname === '/ingest') return await ingest(request, env);
      if (request.method === 'OPTIONS' && url.pathname === '/collect') return handleCollectPreflight(request, env);
      if (request.method === 'POST' && url.pathname === '/collect') return await collectDirect(request, env);
      if (request.method === 'GET' && url.pathname === '/api/stats') return await stats(request, env, url);
      return json({ error: 'not_found' }, 404);
    } catch (err) {
      console.error('collector error', err?.message);
      return json({ error: 'internal_error' }, 500);
    }
  },

  // 每天清理超过 90 天的数据，D1 免费版 5GB 足够
  async scheduled(_event, env) {
    const cutoff = utcDay(Date.now() - RETENTION_DAYS * 86400_000);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM page_events WHERE day < ?1').bind(cutoff),
      env.DB.prepare('DELETE FROM custom_events WHERE day < ?1').bind(cutoff),
    ]);
  },
};

async function insertEvent(env, event) {
  if (event.event_name) {
    await env.DB.prepare(
      `INSERT INTO custom_events (site_id, day, visitor_hash, event_name, path, country, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`
    ).bind(event.site_id, event.day, event.visitor_hash, event.event_name, event.path, event.country, event.created_at).run();
    return;
  }
  await env.DB.prepare(
    `INSERT INTO page_events (site_id, day, visitor_hash, path, source, referrer_host, is_ai_source, country, os_browser, screen, created_at, asn, as_org, is_datacenter)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`
  ).bind(
    event.site_id, event.day, event.visitor_hash, event.path, event.source, event.referrer_host,
    event.is_ai_source, event.country, event.os_browser, event.screen, event.created_at,
    event.asn, event.as_org, event.is_datacenter,
  ).run();
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function handleCollectPreflight(request, env) {
  const origin = request.headers.get('Origin') || '';
  const matched = matchAllowedOrigin(origin, parseAllowedOrigins(env.ALLOWED_ORIGINS));
  if (!matched) return json({ error: 'origin_not_allowed' }, 403);
  return new Response(null, { status: 204, headers: corsHeaders(origin) });
}

/**
 * 浏览器直连收数模式（给 Shopify / WordPress / Webflow / 静态站等非 Cloudflare 托管站点使用）。
 * 默认关闭，仅当配置了 ALLOWED_ORIGINS 白名单且 Origin 命中时生效；
 * Cloudflare 会自动附带国家与 ASN 机房网络信息。
 */
async function collectDirect(request, env) {
  const origin = request.headers.get('Origin') || '';
  const matched = matchAllowedOrigin(origin, parseAllowedOrigins(env.ALLOWED_ORIGINS));
  if (!matched) return json({ error: 'origin_not_allowed' }, 403);

  const text = await request.text();
  if (text.length > 2048) return json({ error: 'payload_too_large' }, 413);
  let body;
  try { body = JSON.parse(text || '{}'); } catch { return json({ error: 'bad_json' }, 400); }

  const event = await buildEvent({
    body,
    siteId: matched.siteId,
    siteHost: matched.siteHost,
    ip: request.headers.get('CF-Connecting-IP') || '',
    ua: request.headers.get('User-Agent') || '',
    country: request.headers.get('CF-IPCountry') || '',
    asn: request.cf?.asn ?? '',
    asOrg: request.cf?.asOrganization ?? '',
    secret: env.HASH_SECRET,
  });
  if (event) await insertEvent(env, event);
  return new Response(null, { status: 204, headers: corsHeaders(origin) });
}

async function ingest(request, env) {
  if (!constantTimeEqual(request.headers.get('X-Ingest-Secret') || '', env.INGEST_SECRET || '')) {
    return json({ error: 'unauthorized' }, 401);
  }
  const text = await request.text();
  if (text.length > 2048) return json({ error: 'payload_too_large' }, 413);
  let body;
  try { body = JSON.parse(text || '{}'); } catch { return json({ error: 'bad_json' }, 400); }

  const event = await buildEvent({
    body,
    siteId: request.headers.get('X-Site-Id') || '',
    siteHost: (request.headers.get('X-Site-Host') || '').toLowerCase().replace(/^www\./, ''),
    ip: request.headers.get('X-Client-IP') || '',
    ua: request.headers.get('X-Client-UA') || '',
    country: request.headers.get('X-Client-Country') || '',
    asn: request.headers.get('X-Client-ASN') || '',
    asOrg: request.headers.get('X-Client-AS-Org') || '',
    secret: env.HASH_SECRET,
  });
  if (!event) return new Response(null, { status: 204 });

  await insertEvent(env, event);
  return new Response(null, { status: 204 });
}

async function stats(request, env, url) {
  const auth = request.headers.get('Authorization') || '';
  if (!constantTimeEqual(auth.replace(/^Bearer\s+/i, ''), env.STATS_TOKEN || '')) {
    return json({ error: 'unauthorized' }, 401);
  }
  const days = Math.min(Math.max(parseInt(url.searchParams.get('days') || '7', 10) || 7, 1), RETENTION_DAYS);
  const since = utcDay(Date.now() - (days - 1) * 86400_000);
  const db = env.DB;
  const q = (sql) => db.prepare(sql).bind(since).all().then((r) => r.results || []);

  const [totals, allSources, aiSources, topReferrers, landings, aiLandings, countries, fingerprints, legal, referrers, dcNetworks, eventTotals, recentEvents] = await Promise.all([
    q(`SELECT site_id, COUNT(*) AS pv, COUNT(DISTINCT day || visitor_hash) AS uv,
              SUM(is_datacenter) AS datacenter_pv,
              COUNT(DISTINCT CASE WHEN is_ai_source = 1 THEN day || visitor_hash END) AS ai_visitors
       FROM page_events WHERE day >= ?1 GROUP BY site_id`),
    q(`SELECT site_id, source, COUNT(DISTINCT day || visitor_hash) AS visitors, COUNT(*) AS views
       FROM page_events WHERE day >= ?1 GROUP BY site_id, source ORDER BY visitors DESC`),
    q(`SELECT site_id, source, COUNT(DISTINCT day || visitor_hash) AS visitors
       FROM page_events WHERE day >= ?1 AND is_ai_source = 1 GROUP BY site_id, source ORDER BY visitors DESC`),
    q(`SELECT site_id, referrer_host AS host, COUNT(DISTINCT day || visitor_hash) AS visitors, COUNT(*) AS views
       FROM page_events WHERE day >= ?1 AND referrer_host != '' GROUP BY site_id, referrer_host ORDER BY visitors DESC`),
    // 着陆页：每个访客每天的第一条访问
    q(`SELECT e.site_id, e.path, COUNT(*) AS visitors FROM page_events e
       JOIN (SELECT site_id, day, visitor_hash, MIN(id) AS first_id FROM page_events WHERE day >= ?1
             GROUP BY site_id, day, visitor_hash) f ON e.id = f.first_id
       GROUP BY e.site_id, e.path ORDER BY visitors DESC`),
    // AI 引荐着陆页：仅统计带 AI 来源标记的访客首屏落点
    q(`SELECT e.site_id, e.path, COUNT(*) AS visitors FROM page_events e
       JOIN (SELECT site_id, day, visitor_hash, MIN(id) AS first_id FROM page_events WHERE day >= ?1 AND is_ai_source = 1
             GROUP BY site_id, day, visitor_hash) f ON e.id = f.first_id
       GROUP BY e.site_id, e.path ORDER BY visitors DESC`),
    q(`SELECT site_id, country, COUNT(DISTINCT day || visitor_hash) AS visitors
       FROM page_events WHERE day >= ?1 AND country != '' GROUP BY site_id, country ORDER BY visitors DESC`),
    q(`SELECT site_id, COUNT(*) AS n FROM page_events
       WHERE day >= ?1 AND os_browser = 'Linux/Chrome' AND screen = '1920x1080' GROUP BY site_id`),
    q(`SELECT site_id, path, COUNT(*) AS n FROM page_events WHERE day >= ?1 GROUP BY site_id, path`),
    q(`SELECT site_id, referrer_host AS host, COUNT(*) AS views,
              SUM(CASE WHEN os_browser = 'Linux/Chrome' AND screen = '1920x1080' THEN 1 ELSE 0 END) AS fingerprint_views
       FROM page_events WHERE day >= ?1 AND referrer_host != '' GROUP BY site_id, referrer_host`),
    q(`SELECT site_id, asn, MAX(as_org) AS as_org, COUNT(*) AS views
       FROM page_events WHERE day >= ?1 AND is_datacenter = 1 GROUP BY site_id, asn ORDER BY views DESC`),
    q(`SELECT site_id, event_name, COUNT(*) AS n, COUNT(DISTINCT day || visitor_hash) AS visitors
       FROM custom_events WHERE day >= ?1 GROUP BY site_id, event_name ORDER BY n DESC`),
    q(`SELECT site_id, day, visitor_hash, event_name, country, created_at
       FROM custom_events WHERE day >= ?1 ORDER BY id DESC LIMIT 200`),
  ]);

  // 转化路径：同一天同一访客在转化前后看过的页面（哈希次日即变，所以只能到天）
  const picked = [];
  const perSite = new Map();
  for (const e of recentEvents) {
    const n = perSite.get(e.site_id) || 0;
    if (n >= PATHS_PER_SITE || picked.length >= PATH_LOOKUPS_MAX) continue;
    perSite.set(e.site_id, n + 1);
    picked.push(e);
  }
  const pageRows = picked.length
    ? await db.batch(picked.map((e) => db.prepare(
      `SELECT path, source, created_at FROM page_events WHERE site_id = ?1 AND day = ?2 AND visitor_hash = ?3 ORDER BY id LIMIT ${PATH_PAGES_MAX}`,
    ).bind(e.site_id, e.day, e.visitor_hash)))
    : [];
  const conversionPaths = picked.map((e, i) => {
    const rows = pageRows[i]?.results || [];
    return {
      site_id: e.site_id,
      event: e.event_name,
      at: new Date(e.created_at * 1000).toISOString(),
      country: e.country,
      landing_source: rows[0]?.source || '',
      // 从当天第一次打开页面到触发事件的秒数
      seconds_to_event: rows[0]?.created_at ? Math.max(0, e.created_at - rows[0].created_at) : null,
      pages: rows.map((r) => r.path).filter((path, k, arr) => k === 0 || path !== arr[k - 1]),
    };
  });

  const top = (rows, siteId, n, map) => rows.filter((r) => r.site_id === siteId).slice(0, n).map(map);
  const sites = totals.map((t) => {
    const legalCount = legal.filter((r) => r.site_id === t.site_id && isLegalPath(r.path)).reduce((s, r) => s + r.n, 0);
    const fingerprintCount = fingerprints.find((r) => r.site_id === t.site_id)?.n || 0;
    const networks = top(dcNetworks, t.site_id, 5, (r) => ({ asn: r.asn, as_org: r.as_org, views: r.views }));
    return {
      site_id: t.site_id,
      pv: t.pv,
      uv: t.uv,
      datacenter_share: t.pv ? Math.round(((t.datacenter_pv || 0) / t.pv) * 1000) / 1000 : 0,
      sources: top(allSources, t.site_id, 15, (r) => ({ source: r.source, visitors: r.visitors, views: r.views })),
      top_referrers: top(topReferrers, t.site_id, 10, (r) => ({ host: r.host, visitors: r.visitors, views: r.views })),
      ai_visitors: t.ai_visitors,
      ai_sources: top(aiSources, t.site_id, 10, (r) => ({ source: r.source.replace(/^ai:/, ''), visitors: r.visitors })),
      ai_landing_pages: top(aiLandings, t.site_id, 10, (r) => ({ path: r.path, visitors: r.visitors })),
      top_landing_pages: top(landings, t.site_id, 10, (r) => ({ path: r.path, visitors: r.visitors })),
      top_countries: top(countries, t.site_id, 5, (r) => ({ country: r.country, visitors: r.visitors })),
      events: top(eventTotals, t.site_id, 10, (r) => ({ name: r.event_name, count: r.n, visitors: r.visitors })),
      conversion_paths: conversionPaths.filter((c) => c.site_id === t.site_id).map(({ site_id, ...rest }) => rest),
      fake_traffic_alerts: detectFakeTraffic({
        total: t.pv,
        fingerprintCount,
        legalCount,
        referrers: referrers.filter((r) => r.site_id === t.site_id)
          .map((r) => ({ host: r.host, views: r.views, fingerprintViews: r.fingerprint_views })),
        datacenterCount: t.datacenter_pv || 0,
        datacenterNetworks: networks,
      }),
    };
  });
  return json({ days, since, generated_at: new Date().toISOString(), sites });
}

