// 统一解析 context/changelog.md 并按站点/页面隔离，避免多站串站。

const URL_RE = /https?:\/\/[^\s\]\)>,;"'`]+/gi;
const LEADING_TAG_RE = /^\[([^\]]+)\]\s*/;

export function normalizeBareHost(raw = '') {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./, '');
}

export function normalizePageUrl(raw = '') {
  try {
    const u = new URL(String(raw || '').trim());
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    return {
      host: u.hostname.toLowerCase().replace(/^www\./, ''),
      pathname: pathname.toLowerCase(),
      full: `${u.origin.toLowerCase()}${pathname.toLowerCase()}`,
    };
  } catch {
    return null;
  }
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMentionsHost(lowerText, bareHost) {
  if (!bareHost) return false;
  const re = new RegExp(`(?<![a-z0-9.-])(?:www\\.)?${escapeRegExp(bareHost)}(?![a-z0-9.-])`, 'i');
  return re.test(lowerText);
}

/**
 * 解析 changelog.md 中的所有带 `[YYYY-MM-DD]` 日期的条目，提取其站点归属信息。
 */
export function parseChangelogEntries(changelogText = '', { knownSites = [] } = {}) {
  if (!changelogText) return [];
  const known = (Array.isArray(knownSites) ? knownSites : [])
    .map((s) => ({
      siteId: String(s?.siteId || s?.id || '').trim().toLowerCase(),
      host: normalizeBareHost(s?.domain || ''),
    }))
    .filter((s) => s.host || s.siteId);
  const knownSiteIdSet = new Set(known.map((s) => s.siteId).filter(Boolean));
  const knownHostById = new Map(known.filter((s) => s.siteId && s.host).map((s) => [s.siteId, s.host]));

  const entries = [];
  for (const rawLine of String(changelogText).split(/\r?\n/)) {
    const m = rawLine.match(/\[(\d{4}-\d{2}-\d{2})\]\s*(.*)/);
    if (!m) continue;
    const [, date, rawSummary] = m;
    const summary = rawSummary.trim();
    if (!summary) continue;

    const lower = summary.toLowerCase();
    const hosts = new Set();
    const siteIds = new Set();
    const urls = [];
    let isGlobal = false;

    // 1. 提取条目中的所有完整 URL
    for (const match of summary.matchAll(URL_RE)) {
      const cleaned = match[0].replace(/[.,;:!?]+$/, '');
      const parsed = normalizePageUrl(cleaned);
      if (parsed) {
        urls.push(parsed);
        hosts.add(parsed.host);
      }
    }

    // 2. 提取紧跟在日期后的 [scope] 标签，如 [alpha.example] / [site:alpha] / [alpha] / [all]
    const tagMatch = summary.match(LEADING_TAG_RE);
    if (tagMatch) {
      const rawTag = tagMatch[1].trim();
      const lowerTag = rawTag.toLowerCase();
      if (!/^https?:\/\//i.test(rawTag)) {
        if (lowerTag === 'all' || lowerTag === 'global' || lowerTag === '*') {
          isGlobal = true;
        } else if (lowerTag.startsWith('site:')) {
          const id = lowerTag.slice(5).trim();
          if (id) {
            siteIds.add(id);
            if (knownHostById.has(id)) hosts.add(knownHostById.get(id));
          }
        } else if (lowerTag.includes('.')) {
          const h = normalizeBareHost(lowerTag);
          if (h) hosts.add(h);
        } else if (knownSiteIdSet.has(lowerTag)) {
          siteIds.add(lowerTag);
          if (knownHostById.has(lowerTag)) hosts.add(knownHostById.get(lowerTag));
        }
      }
    }

    // 3. 在正文中匹配已知站点域名（边界匹配，避免子串误伤）
    for (const site of known) {
      if (site.host && textMentionsHost(lower, site.host)) {
        hosts.add(site.host);
        if (site.siteId) siteIds.add(site.siteId);
      }
    }

    const scoped = !isGlobal && (hosts.size > 0 || siteIds.size > 0);
    entries.push({ date, summary, hosts, siteIds, urls, scoped, isGlobal });
  }
  return entries;
}

/**
 * 判断单条解析后的 changelog 条目是否属于指定站点。
 * - 带明确域名/URL/siteId 归属的条目：只匹配对应站点，绝不串站；
 * - `[all]`/`[global]` 条目：匹配所有站点；
 * - 完全未标站点的条目：仅在 allowUnscoped=true（如单站模式）时归入该站。
 */
export function entryMatchesSite(entry, { domain = '', siteId = '', allowUnscoped = false } = {}) {
  if (!entry) return false;
  if (entry.isGlobal) return true;
  const targetHost = normalizeBareHost(domain);
  const targetId = String(siteId || '').trim().toLowerCase();
  if (entry.scoped) {
    if (targetHost && entry.hosts.has(targetHost)) return true;
    if (targetId && entry.siteIds.has(targetId)) return true;
    // 若调用方传入了未在 knownSites 中的域名，再做一次正文精确域名兜底匹配
    if (targetHost && entry.urls.length === 0 && textMentionsHost(entry.summary.toLowerCase(), targetHost)) {
      return true;
    }
    return false;
  }
  if (targetHost && textMentionsHost(entry.summary.toLowerCase(), targetHost)) {
    return true;
  }
  return Boolean(allowUnscoped);
}

/**
 * 判断单条解析后的 changelog 条目是否命中指定页面 URL。
 * - 若条目含完整 URL，则要求 host 与 pathname 同时一致，防止其他站同名路径串入；
 * - 若条目不含 URL，则必须先属于该站点，且正文包含该页面路径。
 */
export function entryMatchesPage(entry, targetNorm, { siteId = '', allowUnscoped = false } = {}) {
  if (!entry || !targetNorm) return false;
  if (entry.urls.length > 0) {
    return entry.urls.some((u) => u.host === targetNorm.host && u.pathname === targetNorm.pathname);
  }
  if (!entryMatchesSite(entry, { domain: targetNorm.host, siteId, allowUnscoped })) {
    return false;
  }
  const lower = entry.summary.toLowerCase();
  if (lower.includes(targetNorm.full)) return true;
  if (targetNorm.pathname !== '/' && lower.includes(targetNorm.pathname)) return true;
  return false;
}
