// 收数服务的纯逻辑：不依赖 Cloudflare 运行时，可以直接用 node --test 测试。

// AI 助手的来源：Referer 主机名或 utm_source 命中任意一个就算 AI 渠道
const AI_SOURCES = [
  ['chatgpt', /(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$|^chatgpt(\.com)?$|^openai$/i],
  ['perplexity', /(^|\.)perplexity\.ai$|^perplexity(\.ai)?$/i],
  ['claude', /(^|\.)claude\.ai$|^claude(\.ai)?$|^anthropic$/i],
  ['gemini', /(^|\.)gemini\.google\.com$|^gemini(\.google\.com)?$|^bard$/i],
  ['copilot', /(^|\.)copilot\.microsoft\.com$|^copilot$/i],
  ['deepseek', /(^|\.)chat\.deepseek\.com$|^deepseek$/i],
  ['grok', /(^|\.)grok\.com$|^grok$/i],
  ['kimi', /(^|\.)kimi\.moonshot\.cn$|(^|\.)kimi\.ai$|^kimi$/i],
];

const SEARCH_ENGINES = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|yandex\.[a-z.]+|baidu\.com|search\.yahoo\.com|ecosia\.org|naver\.com|so\.com|sogou\.com)$/i;
const SOCIAL = /(^|\.)(x\.com|twitter\.com|t\.co|facebook\.com|instagram\.com|linkedin\.com|lnkd\.in|reddit\.com|youtube\.com|tiktok\.com|pinterest\.com|xiaohongshu\.com|weibo\.com|v2ex\.com|news\.ycombinator\.com)$/i;

// 机房/云服务器网络：真人很少从这里上网，刷量和采集脚本几乎都跑在这里。
// 以网络编号（ASN）为准，名称只作补充。
const DATACENTER_ASNS = new Set([
  16509, 14618, // Amazon AWS
  15169, 396982, // Google / Google Cloud
  8075, // Microsoft Azure
  14061, // DigitalOcean
  63949, // Linode (Akamai Connected Cloud)
  24940, 213230, // Hetzner
  16276, // OVH
  20473, // Vultr (Choopa)
  51167, // Contabo
  12876, // Scaleway
  31898, // Oracle Cloud
  45102, 37963, // Alibaba Cloud
  132203, 45090, // Tencent Cloud
  60781, 28753, // Leaseweb
  9009, // M247
  60068, 212238, // DataCamp / CDN77
  47583, // Hostinger
  8560, // IONOS
  36352, // ColoCrossing
  53667, // FranTech / BuyVM
  8100, // QuadraNet
  40021, // Contabo US
  136907, // Huawei Cloud
]);
const DATACENTER_NAME = /\b(hosting|vps|dedicated|data ?cent(er|re)|colocation|servers?)\b/i;
// 这些网络背后是真人：iCloud 私人中继（Akamai 36183、Cloudflare、Fastly）和 Cloudflare WARP
const CONSUMER_RELAY_ASNS = new Set([13335, 36183, 54113, 209242]);

export function isDatacenterNetwork(asn, asOrg = '') {
  const n = Number(asn) || 0;
  if (!n || CONSUMER_RELAY_ASNS.has(n)) return false;
  return DATACENTER_ASNS.has(n) || DATACENTER_NAME.test(asOrg);
}

// 爬虫和无头浏览器不计入访客
const BOT_UA = /bot|crawler|spider|crawling|slurp|headless|phantomjs|puppeteer|playwright|lighthouse|python-requests|curl\/|wget\/|go-http-client|axios\/|node-fetch/i;

export function isBotUserAgent(ua = '') {
  return !ua || BOT_UA.test(ua);
}

export function referrerHost(referrer = '') {
  try {
    return new URL(referrer).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * 判断来源。AI 渠道优先看 utm_source：很多 AI 助手不带 Referer，
 * 只在链接上加 utm_source=chatgpt.com，否则会全部算成 Direct。
 */
export function classifySource({ referrer = '', utmSource = '', siteHost = '' }) {
  const host = referrerHost(referrer);
  const utm = String(utmSource || '').trim().toLowerCase();
  for (const [name, re] of AI_SOURCES) {
    if ((host && re.test(host)) || (utm && re.test(utm))) return { source: `ai:${name}`, isAi: true, host };
  }
  if (!host || (siteHost && (host === siteHost || host.endsWith(`.${siteHost}`)))) {
    return { source: utm ? `utm:${utm.slice(0, 40)}` : 'direct', isAi: false, host: '' };
  }
  if (SEARCH_ENGINES.test(host)) return { source: 'search', isAi: false, host };
  if (SOCIAL.test(host)) return { source: 'social', isAi: false, host };
  return { source: 'referral', isAi: false, host };
}

/** 只粗分系统和浏览器，够做假流量识别；不保存完整 UA */
export function osBrowser(ua = '') {
  const os = /Windows/i.test(ua) ? 'Windows'
    : /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Android/i.test(ua) ? 'Android'
    : /Mac OS X|Macintosh/i.test(ua) ? 'macOS'
    : /CrOS/i.test(ua) ? 'ChromeOS'
    : /Linux/i.test(ua) ? 'Linux' : 'Other';
  const browser = /Edg\//i.test(ua) ? 'Edge'
    : /OPR\/|Opera/i.test(ua) ? 'Opera'
    : /Firefox\//i.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS/i.test(ua) ? 'Chrome'
    : /Safari\//i.test(ua) ? 'Safari' : 'Other';
  return `${os}/${browser}`;
}

/** 事件名只允许字母、数字、下划线和连字符，最长 40；不合规返回空串 */
export function cleanEventName(e) {
  return typeof e === 'string' && /^[a-z0-9_-]{1,40}$/i.test(e) ? e : '';
}

/** 只保留路径，去掉查询参数和片段，避免把邮箱、token 之类存进库 */
export function cleanPath(p = '/') {
  let path = String(p || '/');
  try { path = new URL(path, 'https://x.invalid').pathname; } catch { path = '/'; }
  return path.slice(0, 200) || '/';
}

export function cleanScreen(s = '') {
  return /^\d{2,5}x\d{2,5}$/.test(String(s)) ? String(s) : '';
}

export function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 每日加盐哈希：同一个人同一天在同一站是同一个值，第二天就变；
 * 盐 = 服务密钥 + 日期，没有密钥无法从哈希反推出 IP。原始 IP 不入库。
 */
export async function visitorHash({ secret, day, siteId, ip, ua }) {
  const full = await sha256Hex(`${secret}|${day}|${siteId}|${ip}|${ua}`);
  return full.slice(0, 32);
}

export function constantTimeEqual(a = '', b = '') {
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  if (x.length !== y.length || x.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * 把收到的一条访问整理成要入库的一行；返回 null 表示不记录（爬虫、缺字段）。
 */
export async function buildEvent({ body, siteId, ip, ua, country, asn, asOrg, secret, siteHost, now = Date.now() }) {
  if (!siteId || !/^[a-z0-9][a-z0-9-]{0,39}$/i.test(siteId)) return null;
  if (isBotUserAgent(ua)) return null;
  const day = utcDay(now);
  // 转化事件：带了 e 字段就只记事件，名称不合规直接丢弃，绝不当成页面访问
  if (body?.e !== undefined) {
    const name = cleanEventName(body.e);
    if (!name) return null;
    return {
      event_name: name,
      site_id: siteId,
      day,
      visitor_hash: await visitorHash({ secret, day, siteId, ip: ip || '', ua }),
      path: cleanPath(body?.p),
      country: /^[A-Z]{2}$/.test(country || '') ? country : '',
      created_at: Math.floor(now / 1000),
    };
  }
  const src = classifySource({ referrer: body?.r, utmSource: body?.u, siteHost });
  return {
    site_id: siteId,
    day,
    visitor_hash: await visitorHash({ secret, day, siteId, ip: ip || '', ua }),
    path: cleanPath(body?.p),
    source: src.source,
    referrer_host: src.host.slice(0, 100),
    is_ai_source: src.isAi ? 1 : 0,
    country: /^[A-Z]{2}$/.test(country || '') ? country : '',
    asn: Number.isInteger(Number(asn)) && Number(asn) > 0 ? Number(asn) : 0,
    as_org: String(asOrg || '').slice(0, 60),
    is_datacenter: isDatacenterNetwork(asn, asOrg) ? 1 : 0,
    os_browser: osBrowser(ua),
    screen: cleanScreen(body?.s),
    created_at: Math.floor(now / 1000),
  };
}

const LEGAL_PATHS = /^\/(privacy|terms|privacy-policy|terms-of-service|legal)(\/|$)/i;

/**
 * 假流量告警。输入是某个站一段时间内的聚合行，返回告警列表。
 * 规则（样本少于 minEvents 不判断，避免小站误报）：
 * 1. Linux + Chrome + 1920x1080 占比过高：服务器上跑的无头浏览器最常见的默认配置
 * 2. 法律页（/privacy、/terms）浏览占比过高：真人很少看，刷量脚本常拿它们凑数
 * 3. 某个外部来源的访问大多来自上面那个指纹：典型的伪造 Referer 刷量
 * 4. 来自机房/云服务器网络的访问占比过高：真人很少从机房上网
 */
export function detectFakeTraffic({ total, fingerprintCount, legalCount, referrers = [], datacenterCount = 0, datacenterNetworks = [] }, { minEvents = 30 } = {}) {
  const alerts = [];
  if (total < minEvents) return alerts;
  const fpShare = fingerprintCount / total;
  if (fpShare >= 0.3) {
    alerts.push({ type: 'headless_fingerprint', share: round(fpShare), message: `${pct(fpShare)} of views come from Linux + Chrome + 1920x1080 (typical headless browser)` });
  }
  const legalShare = legalCount / total;
  if (legalShare >= 0.2) {
    alerts.push({ type: 'legal_page_spike', share: round(legalShare), message: `${pct(legalShare)} of views hit /privacy or /terms` });
  }
  for (const r of referrers) {
    if (r.views >= Math.max(10, total * 0.1) && r.fingerprintViews / r.views >= 0.8) {
      alerts.push({ type: 'suspicious_referrer', host: r.host, share: round(r.views / total), message: `Referrer ${r.host}: ${pct(r.fingerprintViews / r.views)} of its views share the headless fingerprint` });
    }
  }
  const dcShare = datacenterCount / total;
  if (dcShare >= 0.25) {
    const names = datacenterNetworks.slice(0, 3).map((n) => `${n.as_org || 'AS' + n.asn} (AS${n.asn})`).join(', ');
    alerts.push({
      type: 'datacenter_traffic', share: round(dcShare), networks: datacenterNetworks.slice(0, 5),
      message: `${pct(dcShare)} of views come from cloud/datacenter networks${names ? `: ${names}` : ''}`,
    });
  }
  return alerts;
}

export function isLegalPath(path = '') {
  return LEGAL_PATHS.test(path);
}

/**
 * 解析直连模式白名单（环境变量 ALLOWED_ORIGINS）。
 * 支持两种写法：
 *   1. "site-a=https://example.com,site-b=https://shop.example.org"
 *   2. JSON 对象 '{"site-a":"https://example.com"}'
 * 每个域名会自动同时放行带 www 与不带 www 的 https 来源。
 */
export function parseAllowedOrigins(raw = '') {
  const map = new Map();
  const s = String(raw || '').trim();
  if (!s) return map;

  const register = (siteId, originStr) => {
    const id = String(siteId || '').trim();
    if (!id || !/^[a-z0-9][a-z0-9-]{0,39}$/i.test(id)) return;
    try {
      const u = new URL(String(originStr || '').trim());
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return;
      const baseHost = u.hostname.toLowerCase().replace(/^www\./, '');
      const port = u.port ? `:${u.port}` : '';
      map.set(`${u.protocol}//${baseHost}${port}`, { siteId: id, siteHost: baseHost });
      map.set(`${u.protocol}//www.${baseHost}${port}`, { siteId: id, siteHost: baseHost });
    } catch { /* ignore invalid origin */ }
  };

  if (s.startsWith('{')) {
    try {
      const obj = JSON.parse(s);
      for (const [k, v] of Object.entries(obj)) {
        if (/^https?:\/\//i.test(k)) register(v, k);
        else register(k, v);
      }
      return map;
    } catch { return map; }
  }

  for (const pair of s.split(',')) {
    const eq = pair.indexOf('=');
    if (eq < 1) continue;
    register(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return map;
}

export function matchAllowedOrigin(origin = '', allowedMap = new Map()) {
  if (!origin || !(allowedMap instanceof Map) || allowedMap.size === 0) return null;
  try {
    const u = new URL(String(origin).trim());
    const key = `${u.protocol}//${u.hostname.toLowerCase()}${u.port ? `:${u.port}` : ''}`;
    return allowedMap.get(key) || null;
  } catch {
    return null;
  }
}

function round(n) { return Math.round(n * 1000) / 1000; }
function pct(n) { return `${Math.round(n * 100)}%`; }
