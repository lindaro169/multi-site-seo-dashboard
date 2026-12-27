// 一键配置自检（npm run doctor）：
// 默认仅做离线静态检查（不发网络请求、不耗 Clarity 配额、不触碰付费接口）；
// 传入 live=true（--live）时，额外做安全的只读连通性验证（Google、Cloudflare、Bing、Collector、IndexNow 密钥文件），
// 仍跳过 Clarity（保护 10 次/天配额）与 AgentGate（避免任何费用）。
// 注意：所有输出绝不打印密钥或令牌原文，只引用环境变量名或文件路径。
import fs from 'node:fs';
import path from 'node:path';
import { isNodeVersionAtLeast } from './cli.mjs';
import { SCOPES, resolveGoogleToken, tokenFilePath } from './google-oauth.mjs';
import { fetchJson, loadServiceAccount } from './google.mjs';
import { fetchCloudflareBots } from './cloudflare-bots.mjs';
import { fetchBingStats } from './bing.mjs';
import { checkKeyFile, isValidKey } from './indexnow-key.mjs';

const VALID_SITE_TYPES = new Set(['b2b', 'b2c', 'content', 'tool', 'saas']);
const COLLECTOR_SITE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const CF_ZONE_ID_RE = /^[a-f0-9]{32}$/i;
const DEFAULT_EXAMPLE_DOMAIN = 'example.com';

const item = (id, category, status, title, detail, fix = '') => ({
  id,
  category,
  status,
  title,
  detail,
  ...(fix ? { fix } : {}),
});

function readJsonWithError(filePath) {
  try {
    return { ok: true, data: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
  } catch (err) {
    return { ok: false, error: String(err?.message || err).slice(0, 180) };
  }
}

function isHttpUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * 执行完整配置体检，返回结构化报告。
 */
export async function runDoctor({
  cwd = process.cwd(),
  env = process.env,
  nodeVersion = process.versions.node,
  platform = process.platform,
  live = false,
  fetchImpl = fetch,
} = {}) {
  const checks = [];
  const resolvePath = (p) => path.resolve(cwd, p);

  // 1. Node.js 版本
  if (isNodeVersionAtLeast(nodeVersion, [20, 12, 0])) {
    checks.push(item('runtime.node', 'runtime', 'ok', 'Node.js version', `v${String(nodeVersion).replace(/^v/, '')} (>= 20.12.0)`));
  } else {
    checks.push(item(
      'runtime.node',
      'runtime',
      'fail',
      'Node.js version',
      `v${String(nodeVersion).replace(/^v/, '')} is below the required >= 20.12.0`,
      'Install Node.js 20.12+, 22 LTS, or 24 LTS (process.loadEnvFile requires >= 20.12.0).',
    ));
  }

  // 2. .env 文件
  const envPath = resolvePath('.env');
  if (fs.existsSync(envPath)) {
    checks.push(item('config.env', 'config', 'ok', '.env file', 'Found .env in repository root'));
  } else {
    checks.push(item(
      'config.env',
      'config',
      'warn',
      '.env file',
      '.env not found (optional if you only use `npm run login` or shell env vars)',
      'Run `cp .env.example .env` (Windows PowerShell: `Copy-Item .env.example .env`) when adding optional tokens.',
    ));
  }

  // 3. sites.json 解析与结构检查
  const sitesPath = resolvePath('sites.json');
  let sites = [];
  let hasRealSitesFile = false;
  if (!fs.existsSync(sitesPath)) {
    checks.push(item(
      'config.sites',
      'config',
      'warn',
      'sites.json',
      'sites.json not found (`npm run fetch` needs it)',
      'Run `npm run login` to auto-generate sites.json from Search Console + GA4, or copy sites.example.json to sites.json.',
    ));
  } else {
    const parsed = readJsonWithError(sitesPath);
    if (!parsed.ok) {
      checks.push(item(
        'config.sites',
        'config',
        'fail',
        'sites.json',
        `Invalid JSON: ${parsed.error}`,
        'Fix the JSON syntax in sites.json (check trailing commas or missing quotes).',
      ));
    } else if (!Array.isArray(parsed.data)) {
      checks.push(item(
        'config.sites',
        'config',
        'fail',
        'sites.json',
        'sites.json must be a JSON array of site objects',
        'Compare your file against sites.example.json.',
      ));
    } else if (parsed.data.length === 0) {
      checks.push(item(
        'config.sites',
        'config',
        'warn',
        'sites.json',
        'sites.json is an empty array',
        'Add at least one site object, or delete sites.json and run `npm run login`.',
      ));
    } else {
      hasRealSitesFile = true;
      sites = parsed.data;
      const onlyPlaceholder = sites.every((s) => String(s?.domain || '').toLowerCase() === DEFAULT_EXAMPLE_DOMAIN);
      checks.push(item(
        'config.sites',
        'config',
        onlyPlaceholder ? 'warn' : 'ok',
        'sites.json',
        onlyPlaceholder
          ? `Loaded ${sites.length} site(s), still using placeholder domain "${DEFAULT_EXAMPLE_DOMAIN}"`
          : `Loaded ${sites.length} site(s)`,
        onlyPlaceholder ? 'Replace example.com in sites.json with your real site domain(s).' : '',
      ));
    }
  }

  // 4. Google 授权（OAuth 优先，其次服务账号）
  const oauthPath = tokenFilePath(env);
  let googleAuthMode = 'none';
  if (fs.existsSync(oauthPath)) {
    const parsedOAuth = readJsonWithError(oauthPath);
    if (!parsedOAuth.ok || !parsedOAuth.data?.refresh_token) {
      checks.push(item(
        'google.auth',
        'google',
        'fail',
        'Google OAuth token',
        `Token file at ${oauthPath} is unreadable or missing refresh_token`,
        'Run `npm run logout` and then `npm run login` to re-authorize.',
      ));
    } else {
      googleAuthMode = 'oauth';
      const granted = String(parsedOAuth.data.scope || '').split(/\s+/).filter(Boolean);
      const missingScopes = SCOPES.filter((s) => !granted.includes(s));
      if (missingScopes.length > 0) {
        checks.push(item(
          'google.auth',
          'google',
          'warn',
          'Google OAuth token',
          `Signed in (${oauthPath}), but missing scope(s): ${missingScopes.join(', ')}`,
          'Run `npm run login` again and keep both Search Console and GA4 checkboxes ticked.',
        ));
      } else {
        checks.push(item(
          'google.auth',
          'google',
          'ok',
          'Google OAuth token',
          `Signed in with Search Console & GA4 read-only scopes (${oauthPath})`,
        ));
      }
      if (platform !== 'win32') {
        try {
          const mode = fs.statSync(oauthPath).mode & 0o777;
          if ((mode & 0o077) !== 0) {
            checks.push(item(
              'google.oauth_permissions',
              'google',
              'warn',
              'Google OAuth token permissions',
              `Permissions on ${oauthPath} are ${mode.toString(8)} (readable by group/others)`,
              `Restrict permissions with \`chmod 600 "${oauthPath}"\`.`,
            ));
          }
        } catch { /* ignore stat failure */ }
      }
    }
  } else {
    const saRaw = String(env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
    if (saRaw) {
      const saPath = path.isAbsolute(saRaw) ? saRaw : resolvePath(saRaw);
      const isDefaultPlaceholder = saRaw === './service-account.json' || saRaw === 'service-account.json';
      if (fs.existsSync(saPath)) {
        try {
          loadServiceAccount(saPath);
          googleAuthMode = 'service_account';
          checks.push(item('google.auth', 'google', 'ok', 'Google Service Account', `Valid service account JSON at ${saRaw}`));
        } catch (err) {
          checks.push(item(
            'google.auth',
            'google',
            'fail',
            'Google Service Account',
            `Invalid service account JSON at ${saRaw}: ${String(err?.message || err)}`,
            'Download a fresh JSON key from Google Cloud IAM → Service Accounts, or switch to `npm run login`.',
          ));
        }
      } else if (isDefaultPlaceholder) {
        checks.push(item(
          'google.auth',
          'google',
          'warn',
          'Google authentication',
          'Not signed in yet (default GOOGLE_APPLICATION_CREDENTIALS=./service-account.json not present)',
          'Run `npm run login` for zero-setup Google sign-in, or place service-account.json in the repo root.',
        ));
      } else {
        checks.push(item(
          'google.auth',
          'google',
          'fail',
          'Google Service Account',
          `GOOGLE_APPLICATION_CREDENTIALS points to missing file: ${saRaw}`,
          'Fix the path in .env, or remove GOOGLE_APPLICATION_CREDENTIALS and run `npm run login`.',
        ));
      }
    } else {
      checks.push(item(
        'google.auth',
        'google',
        'warn',
        'Google authentication',
        'Neither Google OAuth login nor GOOGLE_APPLICATION_CREDENTIALS is configured',
        'Run `npm run login` (recommended) to pull Search Console & GA4 automatically, or export GSC JSON into data/raw/.',
      ));
    }
  }

  // 5. 逐站配置检查
  const seenIds = new Set();
  let anyCfZone = false;
  let anyBingKey = Boolean(String(env.BING_WEBMASTER_API_KEY || '').trim());
  const liveTargets = { cf: [], bing: [], indexNow: [] };

  for (let idx = 0; idx < sites.length; idx++) {
    const s = sites[idx] || {};
    const label = String(s.id || s.domain || `site#${idx + 1}`);

    // id
    if (!s.id || typeof s.id !== 'string') {
      checks.push(item(`sites.${idx}.id`, 'sites', 'fail', `Site #${idx + 1} id`, 'Missing string `id` field', 'Add a unique lowercase id such as "main-site".'));
    } else if (seenIds.has(s.id)) {
      checks.push(item(`sites.${label}.id`, 'sites', 'fail', `[${label}] id`, `Duplicate site id "${s.id}"`, 'Give every entry in sites.json a unique `id`.'));
    } else {
      seenIds.add(s.id);
      if (!COLLECTOR_SITE_ID_RE.test(s.id)) {
        checks.push(item(
          `sites.${label}.id`,
          'sites',
          'warn',
          `[${label}] id format`,
          `id "${s.id}" contains uppercase or unsupported characters for cookieless collector`,
          'Use lowercase letters, digits, "-" or "_" (max 32 chars) if you plan to use the cookieless collector.',
        ));
      }
    }

    // domain
    const domain = String(s.domain || '').trim();
    if (!domain) {
      checks.push(item(`sites.${label}.domain`, 'sites', 'fail', `[${label}] domain`, 'Missing `domain` field', 'Set `domain` to the bare hostname, e.g. "example.com".'));
    } else if (/^https?:\/\//i.test(domain) || domain.includes('/')) {
      checks.push(item(
        `sites.${label}.domain`,
        'sites',
        'fail',
        `[${label}] domain`,
        `Invalid domain "${domain}" (must not include protocol or path)`,
        `Change "domain" to just the hostname, e.g. "${domain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')}".`,
      ));
    }

    // type
    if (s.type && !VALID_SITE_TYPES.has(String(s.type).toLowerCase())) {
      checks.push(item(
        `sites.${label}.type`,
        'sites',
        'warn',
        `[${label}] type`,
        `Unknown site type "${s.type}" (will fall back to "b2b")`,
        'Set `type` to one of: b2b, b2c, content, tool, saas.',
      ));
    }

    // gscSiteUrl
    if (s.gscSiteUrl) {
      const gscUrl = String(s.gscSiteUrl).trim();
      if (!gscUrl.startsWith('sc-domain:') && !isHttpUrl(gscUrl)) {
        checks.push(item(
          `sites.${label}.gsc`,
          'sites',
          'warn',
          `[${label}] gscSiteUrl`,
          `Unusual gscSiteUrl "${gscUrl}"`,
          'Use either "sc-domain:example.com" (Domain property) or "https://example.com/" (URL-prefix property).',
        ));
      }
    }

    // ga4PropertyId
    if (s.ga4PropertyId !== undefined && String(s.ga4PropertyId).trim() !== '') {
      const ga4Id = String(s.ga4PropertyId).trim();
      if (/^G-[A-Z0-9]+$/i.test(ga4Id)) {
        checks.push(item(
          `sites.${label}.ga4`,
          'sites',
          'fail',
          `[${label}] ga4PropertyId`,
          `"${ga4Id}" is a GA4 Measurement ID, not a numeric Property ID`,
          'In GA4 go to Admin → Property details and copy the numeric Property ID (e.g. "123456789").',
        ));
      } else if (/^properties\/\d+$/i.test(ga4Id)) {
        checks.push(item(
          `sites.${label}.ga4`,
          'sites',
          'warn',
          `[${label}] ga4PropertyId`,
          `Remove the "properties/" prefix from "${ga4Id}"`,
          `Set "ga4PropertyId" to "${ga4Id.replace(/^properties\//i, '')}".`,
        ));
      } else if (!/^\d+$/.test(ga4Id)) {
        checks.push(item(
          `sites.${label}.ga4`,
          'sites',
          'fail',
          `[${label}] ga4PropertyId`,
          `"${ga4Id}" is not a numeric GA4 Property ID`,
          'Use numbers only (GA4 Admin → Property details → Property ID).',
        ));
      }
    }

    // Cloudflare Zone ID + Token
    const cfZoneId = String(s.cfZoneId || '').trim();
    if (cfZoneId) {
      anyCfZone = true;
      if (!CF_ZONE_ID_RE.test(cfZoneId)) {
        checks.push(item(
          `sites.${label}.cloudflare_zone`,
          'sites',
          'warn',
          `[${label}] cfZoneId`,
          `cfZoneId "${cfZoneId}" does not look like a 32-char hex Cloudflare Zone ID`,
          'Copy the Zone ID from your Cloudflare site Overview (right sidebar, API section).',
        ));
      }
      if (!String(env.CLOUDFLARE_API_TOKEN || '').trim()) {
        checks.push(item(
          `sites.${label}.cloudflare_token`,
          'sites',
          'warn',
          `[${label}] Cloudflare token`,
          'cfZoneId is set, but CLOUDFLARE_API_TOKEN is empty',
          'Create a read-only token (Zone → Analytics → Read) and set CLOUDFLARE_API_TOKEN in .env.',
        ));
      } else {
        liveTargets.cf.push({ label, zoneId: cfZoneId });
      }
    }

    // Clarity token env
    const clarityEnvName = String(s.clarityTokenEnv || '').trim();
    if (clarityEnvName) {
      const hasVal = Boolean(String(env[clarityEnvName] || '').trim());
      if (hasVal) {
        checks.push(item(
          `sites.${label}.clarity`,
          'sites',
          'ok',
          `[${label}] Clarity`,
          `${clarityEnvName} is set (live probe skipped to save 10/day quota)`,
        ));
      } else if (clarityEnvName !== 'CLARITY_TOKEN_SITE_1') {
        checks.push(item(
          `sites.${label}.clarity`,
          'sites',
          'warn',
          `[${label}] Clarity`,
          `clarityTokenEnv references "${clarityEnvName}", which is empty`,
          `Add ${clarityEnvName}=<your-token> to .env (Clarity → Settings → Data Export → Generate new API token).`,
        ));
      }
    }

    // Bing API Key
    const bingEnvName = String(s.bingApiKeyEnv || '').trim();
    const siteBingKey = (bingEnvName ? String(env[bingEnvName] || '').trim() : '') || String(env.BING_WEBMASTER_API_KEY || '').trim();
    if (bingEnvName && !String(env[bingEnvName] || '').trim()) {
      checks.push(item(
        `sites.${label}.bing`,
        'sites',
        'warn',
        `[${label}] Bing Webmaster`,
        `bingApiKeyEnv references "${bingEnvName}", which is empty`,
        `Set ${bingEnvName} or global BING_WEBMASTER_API_KEY in .env.`,
      ));
    } else if (siteBingKey) {
      anyBingKey = true;
      const bingSiteUrl = String(s.bingSiteUrl || (domain ? `https://${domain}/` : '')).trim();
      if (bingSiteUrl) liveTargets.bing.push({ label, siteUrl: bingSiteUrl, apiKey: siteBingKey });
    }

    // IndexNow key
    const indexNowKey = String(s.indexNowKey || '').trim();
    if (indexNowKey) {
      if (!isValidKey(indexNowKey)) {
        checks.push(item(
          `sites.${label}.indexnow`,
          'sites',
          'fail',
          `[${label}] IndexNow key`,
          'indexNowKey must be 8–128 alphanumeric/hyphen characters',
          `Fix indexNowKey in sites.json or regenerate with \`npm run indexnow-key -- --site ${label}\`.`,
        ));
      } else {
        liveTargets.indexNow.push({ label, domain, key: indexNowKey });
      }
    }

    // Internal metrics
    if (s.internalMetricsUrl) {
      if (!isHttpUrl(s.internalMetricsUrl)) {
        checks.push(item(
          `sites.${label}.metrics`,
          'sites',
          'fail',
          `[${label}] internalMetricsUrl`,
          `Invalid URL "${s.internalMetricsUrl}"`,
          'Use a full https:// URL for internalMetricsUrl.',
        ));
      } else if (s.internalMetricsTokenEnv && !String(env[s.internalMetricsTokenEnv] || '').trim()) {
        checks.push(item(
          `sites.${label}.metrics_token`,
          'sites',
          'warn',
          `[${label}] internalMetricsTokenEnv`,
          `${s.internalMetricsTokenEnv} is empty while internalMetricsUrl is set`,
          `Set ${s.internalMetricsTokenEnv} in .env if the endpoint requires Bearer auth.`,
        ));
      }
    }
  }

  // 全局 Cloudflare / Bing 汇总提示
  const hasCfToken = Boolean(String(env.CLOUDFLARE_API_TOKEN || '').trim());
  if (hasCfToken && hasRealSitesFile && !anyCfZone) {
    checks.push(item(
      'cloudflare.zones',
      'sites',
      'warn',
      'Cloudflare AI crawler monitor',
      'CLOUDFLARE_API_TOKEN is set, but no site in sites.json has `cfZoneId`',
      'Add `cfZoneId` to each site you want to monitor in sites.json.',
    ));
  } else if (hasCfToken && anyCfZone) {
    checks.push(item(
      'cloudflare.config',
      'sites',
      'ok',
      'Cloudflare AI crawler monitor',
      `CLOUDFLARE_API_TOKEN set for ${liveTargets.cf.length} site(s)`,
    ));
  } else {
    checks.push(item(
      'cloudflare.config',
      'sites',
      'skip',
      'Cloudflare AI crawler monitor',
      'Not configured (optional; dashboard will show N/A for AI crawler hits)',
    ));
  }

  if (anyBingKey) {
    checks.push(item(
      'bing.config',
      'sites',
      'ok',
      'Bing Webmaster API',
      `Configured for ${liveTargets.bing.length || 'configured'} site(s)`,
    ));
  } else {
    checks.push(item(
      'bing.config',
      'sites',
      'skip',
      'Bing Webmaster API',
      'Not configured (optional; set BING_WEBMASTER_API_KEY in .env to enable)',
    ));
  }

  if (!checks.some((c) => c.id.endsWith('.clarity'))) {
    checks.push(item(
      'clarity.config',
      'sites',
      'skip',
      'Microsoft Clarity',
      'Not configured (optional; set clarityTokenEnv in sites.json and the token in .env to see UX friction)',
    ));
  }

  // 6. 免 Cookie 收集端（Collector Worker + D1）
  const statsUrl = String(env.ANALYTICS_STATS_URL || '').trim();
  const statsToken = String(env.ANALYTICS_STATS_TOKEN || '').trim();
  if (!statsUrl && !statsToken) {
    checks.push(item(
      'collector.config',
      'collector',
      'skip',
      'Cookieless analytics collector',
      'Not configured (optional; deploy collector/ to Cloudflare Workers + D1 when ready)',
    ));
  } else if (!statsUrl || !statsToken) {
    const missing = !statsUrl ? 'ANALYTICS_STATS_URL' : 'ANALYTICS_STATS_TOKEN';
    checks.push(item(
      'collector.config',
      'collector',
      'warn',
      'Cookieless analytics collector',
      `Partially configured: missing ${missing}`,
      `Set both ANALYTICS_STATS_URL and ANALYTICS_STATS_TOKEN (matching Worker secret STATS_TOKEN) in .env.`,
    ));
  } else if (!isHttpUrl(statsUrl)) {
    checks.push(item(
      'collector.config',
      'collector',
      'fail',
      'Cookieless analytics collector',
      `ANALYTICS_STATS_URL is not a valid http(s) URL: "${statsUrl}"`,
      'Set ANALYTICS_STATS_URL to your deployed Worker URL, e.g. https://seo-dashboard-collector.<subdomain>.workers.dev',
    ));
  } else {
    checks.push(item('collector.config', 'collector', 'ok', 'Cookieless analytics collector', 'ANALYTICS_STATS_URL and ANALYTICS_STATS_TOKEN are set'));
    const wranglerPath = resolvePath('collector/wrangler.jsonc');
    const localWranglerPath = resolvePath('collector/wrangler.local.json');
    if (fs.existsSync(wranglerPath) && !fs.existsSync(localWranglerPath)) {
      const content = fs.readFileSync(wranglerPath, 'utf8');
      if (content.includes('REPLACE_WITH_YOUR_D1_DATABASE_ID')) {
        checks.push(item(
          'collector.wrangler',
          'collector',
          'warn',
          'collector/wrangler.jsonc',
          'database_id still contains placeholder REPLACE_WITH_YOUR_D1_DATABASE_ID (ignore if deployed from another copy)',
          'Replace database_id in collector/wrangler.jsonc (or collector/wrangler.local.json) before running collector:deploy.',
        ));
      }
    }
  }

  // 7. AgentGate 可选付费源
  if (String(env.AGENTGATE_KEY || '').trim()) {
    checks.push(item(
      'optional.agentgate',
      'optional',
      'ok',
      'AgentGate (competitor-gap & geo-probe)',
      'AGENTGATE_KEY is set (live probe skipped to avoid any paid API call)',
    ));
  } else {
    checks.push(item(
      'optional.agentgate',
      'optional',
      'skip',
      'AgentGate (competitor-gap & geo-probe)',
      'Not configured (optional pay-as-you-go external data; core dashboard is 100% free)',
    ));
  }

  // 8. 本地快照状态
  const overviewPath = resolvePath('data/latest/overview.json');
  if (fs.existsSync(overviewPath)) {
    const parsedOv = readJsonWithError(overviewPath);
    if (parsedOv.ok && Array.isArray(parsedOv.data)) {
      const latestTs = parsedOv.data[0]?.updatedAt || '';
      checks.push(item(
        'snapshot.latest',
        'snapshot',
        'ok',
        'Local dashboard snapshot',
        `data/latest/overview.json has ${parsedOv.data.length} site(s)${latestTs ? ` (updated ${latestTs})` : ''}`,
      ));
    } else {
      checks.push(item(
        'snapshot.latest',
        'snapshot',
        'warn',
        'Local dashboard snapshot',
        'data/latest/overview.json is unreadable',
        'Run `npm run fetch` to regenerate data/latest/.',
      ));
    }
  } else {
    checks.push(item(
      'snapshot.latest',
      'snapshot',
      'warn',
      'Local dashboard snapshot',
      'No data/latest/overview.json yet',
      'Run `npm run fetch` to pull data, then `npm run serve` to open the dashboard.',
    ));
  }

  // 9. 可选只读在线探针（--live）
  if (live) {
    if (googleAuthMode !== 'none') {
      try {
        const token = await resolveGoogleToken({ env, fetchImpl });
        if (!token) throw new Error('Could not obtain Google access token');
        const gsc = await fetchJson('https://www.googleapis.com/webmasters/v3/sites', {
          headers: { Authorization: `Bearer ${token}` },
        }, { fetchImpl, timeoutMs: 15_000, retries: 0 });
        const count = Array.isArray(gsc?.siteEntry) ? gsc.siteEntry.length : 0;
        checks.push(item('live.google', 'live', 'ok', 'Live: Google API access', `Token valid; ${count} Search Console site(s) visible`));
      } catch (err) {
        checks.push(item(
          'live.google',
          'live',
          'fail',
          'Live: Google API access',
          String(err?.message || err).slice(0, 200),
          googleAuthMode === 'oauth'
            ? 'Run `npm run login` to refresh authorization and make sure both permissions are checked.'
            : 'Verify the service account has been added to Search Console & GA4 and both APIs are enabled in Google Cloud.',
        ));
      }
    }

    if (liveTargets.cf.length > 0 && hasCfToken) {
      for (const target of liveTargets.cf) {
        try {
          await fetchCloudflareBots({ token: env.CLOUDFLARE_API_TOKEN, zoneId: target.zoneId, days: 1, fetchImpl });
          checks.push(item(`live.cf.${target.label}`, 'live', 'ok', `Live: Cloudflare (${target.label})`, 'GraphQL analytics readable'));
        } catch (err) {
          checks.push(item(
            `live.cf.${target.label}`,
            'live',
            'fail',
            `Live: Cloudflare (${target.label})`,
            String(err?.message || err).slice(0, 200),
            'Check CLOUDFLARE_API_TOKEN has Zone → Analytics → Read permission for this zone and verify cfZoneId.',
          ));
        }
      }
    }

    if (liveTargets.bing.length > 0) {
      for (const target of liveTargets.bing) {
        try {
          await fetchBingStats({ siteUrl: target.siteUrl, apiKey: target.apiKey, fetchImpl });
          checks.push(item(`live.bing.${target.label}`, 'live', 'ok', `Live: Bing (${target.label})`, 'Bing Webmaster API reachable'));
        } catch (err) {
          checks.push(item(
            `live.bing.${target.label}`,
            'live',
            'fail',
            `Live: Bing (${target.label})`,
            String(err?.message || err).slice(0, 200),
            'Verify the site is verified in Bing Webmaster Tools and BING_WEBMASTER_API_KEY / bingSiteUrl match.',
          ));
        }
      }
    }

    if (statsUrl && statsToken && isHttpUrl(statsUrl)) {
      try {
        const res = await fetchJson(`${statsUrl.replace(/\/$/, '')}/api/stats?days=1`, {
          headers: { Authorization: `Bearer ${statsToken}` },
        }, { fetchImpl, timeoutMs: 15_000, retries: 0 });
        const count = Array.isArray(res?.sites) ? res.sites.length : 0;
        checks.push(item('live.collector', 'live', 'ok', 'Live: Cookieless collector', `/api/stats reachable (${count} site(s) with recent events)`));
      } catch (err) {
        checks.push(item(
          'live.collector',
          'live',
          'fail',
          'Live: Cookieless collector',
          String(err?.message || err).slice(0, 200),
          'Confirm the Worker is deployed, D1 migrations (0001–0003) are applied, and ANALYTICS_STATS_TOKEN equals Worker secret STATS_TOKEN.',
        ));
      }
    }

    for (const target of liveTargets.indexNow) {
      if (!target.domain) continue;
      const r = await checkKeyFile(target.domain, target.key, fetchImpl);
      if (r.ok) {
        checks.push(item(`live.indexnow.${target.label}`, 'live', 'ok', `Live: IndexNow key (${target.label})`, `${r.url} verified`));
      } else {
        checks.push(item(
          `live.indexnow.${target.label}`,
          'live',
          'warn',
          `Live: IndexNow key (${target.label})`,
          `${r.url} not reachable (${r.reason})`,
          `Upload data/indexnow/${target.label}/${target.key}.txt to your site web root.`,
        ));
      }
    }
  }

  const summary = { ok: 0, warn: 0, fail: 0, skip: 0 };
  for (const c of checks) summary[c.status] = (summary[c.status] || 0) + 1;

  return {
    ok: summary.fail === 0,
    mode: live ? 'live' : 'offline',
    nodeVersion: `v${String(nodeVersion).replace(/^v/, '')}`,
    platform,
    summary,
    checks,
  };
}

/** 格式化为纯 ASCII 人类可读报告，保证 Windows/macOS/Linux 终端均不乱码 */
export function formatDoctorReport(report) {
  const tags = { ok: '[OK]  ', warn: '[WARN]', fail: '[FAIL]', skip: '[SKIP]' };
  const lines = [
    `multi-site-seo-dashboard doctor (${report.mode} mode · Node ${report.nodeVersion} · ${report.platform})`,
    '',
  ];
  for (const c of report.checks) {
    lines.push(`${tags[c.status] || '[INFO]'} ${c.title}: ${c.detail}`);
    if (c.fix) lines.push(`       Fix: ${c.fix}`);
  }
  lines.push('');
  lines.push(
    `Summary: ${report.summary.ok} ok, ${report.summary.warn} warn, ${report.summary.fail} fail, ${report.summary.skip} skipped.`
  );
  if (report.summary.fail > 0) {
    lines.push('Action needed: fix the [FAIL] items above, then run `npm run doctor` again.');
  } else if (report.summary.warn > 0) {
    lines.push('Ready to continue: resolve [WARN] items as needed, or run `npm run doctor -- --live` to verify live API connectivity.');
  } else {
    lines.push('All configured checks passed.');
  }
  return lines.join('\n');
}
