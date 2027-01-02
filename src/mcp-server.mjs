import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMainModule } from './lib/cli.mjs';
import { entryMatchesPage, entryMatchesSite, normalizeBareHost, normalizePageUrl, parseChangelogEntries } from './lib/changelog.mjs';
import { loadOptimizations, recordOptimization, reviewOptimizations } from './lib/optimizations.mjs';
import { runDoctor } from './lib/doctor.mjs';
import { browserOpenCommand, buildSitesDraft, discoverGoogleSites, resolveGoogleToken, runLogin } from './lib/google-oauth.mjs';
import { compareGscWindows, inspectGscUrl, queryGscAnalytics } from './lib/google.mjs';
import { startServer } from './serve.mjs';
import { buildSiteBrief } from './lib/site-brief.mjs';
import { buildGeoBrief } from './lib/geo-brief.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

export const TOOLS = [
  {
    name: 'check_setup_status',
    description: 'Check local setup status (Google OAuth / Search Console & GA4 scopes, sites.json, optional integrations, snapshot freshness) without requiring the user to open a terminal. Call this first when a user starts using the dashboard or asks what needs to be configured.',
    inputSchema: {
      type: 'object',
      properties: {
        live: { type: 'boolean', description: 'When true, also run safe read-only API connectivity checks (skips Clarity quota and paid AgentGate endpoints).' },
      },
    },
  },
  {
    name: 'connect_google',
    description: 'Sign in with Google (read-only Search Console + GA4) by opening the user browser to Google OAuth consent screen. Automatically discovers Search Console sites, matches GA4 properties by domain, and creates sites.json if missing. Never overwrites an existing sites.json.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'refresh_snapshots',
    description: 'Fetch fresh SEO, GEO, GA4, Clarity, Bing, Cloudflare AI crawler, and cookieless analytics snapshots into data/latest/ (equivalent to running `npm run fetch`). Free & local; skips paid AgentGate probes.',
    inputSchema: {
      type: 'object',
      properties: {
        force_clarity: { type: 'boolean', description: 'Bypass same-day Clarity cache (uses 2 of 10 daily requests per site). Default false.' },
        skip_hygiene: { type: 'boolean', description: 'Skip HTTP GEO hygiene checks (robots.txt, llms.txt, sitemap). Default false.' },
        from_raw: { type: 'boolean', description: 'Skip online API calls and recompute data/latest/ from local data/raw/ snapshots. Default false.' },
      },
    },
  },
  {
    name: 'get_site_report',
    description: 'Call this first whenever a user asks about one of their sites ("show me the data for this site", "how is my site doing", "where do my inquiries come from", "what should I optimize"). For one site it returns `report`, a finished Markdown report: Google Search totals and changes, traffic and time on site by channel, where conversions/inquiries came from (source, landing page, time on site, likely queries), rising and falling keywords, AI/Bing/Clarity data, missing data, and the full prioritized optimization list. Follow `howToAnswer` when replying. Without a domain it returns a short summary per site. Also opens the dashboard filtered to that site.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'Target site domain (e.g. example.com) or site_id. Omit for all sites.' },
        lang: { type: 'string', enum: ['zh', 'en'], description: 'Report language: zh when the user writes Chinese, otherwise en (default).' },
        include_raw: { type: 'boolean', description: 'Also return the raw snapshot rows (large). Default false; use only when the report lacks a detail you need.' },
        refresh: { type: 'boolean', description: 'When true, run refresh_snapshots first to pull fresh data before building the report. Default false.' },
        open_dashboard: { type: 'boolean', description: 'Start the local dashboard and return/open the pre-filtered URL. Default true.' },
        open_browser: { type: 'boolean', description: 'When open_dashboard is true, also launch the browser automatically. Default true.' },
      },
    },
  },
  {
    name: 'open_dashboard',
    description: 'Start the local loopback-only visual dashboard server (127.0.0.1) and return its clickable URL (optionally pre-filtered to a specific site via ?site=<domain> and opened in the user browser).',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'Optional site domain to pre-filter the dashboard via ?site=<domain>.' },
        open_browser: { type: 'boolean', description: 'Open the dashboard URL in the default browser automatically. Default true.' },
      },
    },
  },
  {
    name: 'run_drop_diagnosis',
    description: 'Run automated traffic-drop diagnosis for a site: pinpoint the click cliff date, list top losing pages/queries, run free Google URL Inspection checks on the worst losers, and correlate with changelog.md and GSC Generative AI.',
    inputSchema: {
      type: 'object',
      properties: {
        site_id: { type: 'string', description: 'Site id from sites.json / overview.json.' },
        days: { type: 'number', description: 'Lookback window in days (default 90, range 14-180).' },
        inspect_limit: { type: 'number', description: 'Max losing URLs to inspect via Google URL Inspection API (default 5, range 0-10).' },
      },
      required: ['site_id'],
    },
  },
  {
    name: 'get_page_audit_context',
    description: 'Gather all local SEO, GEO, UX friction, AI visibility, question gaps, 14-day changelog history and logged optimizations for a specific page URL so you can audit and propose Title/Meta/H2/FAQ/CRO rewrites without manual CLI commands. When `optimizations.observing` is true the page was changed recently: do not propose another edit before `dataReadyDate`.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full page URL (https://...) to audit.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'get_site_anomalies',
    description: 'Return overview and priority SEO/GEO anomalies (traffic cliff drops, 90d decay & vanished queries, 7-20 near-zero click, low CTR, Bing index drops, Bing AI citation drops, Clarity UX friction, fake traffic) from local snapshots.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' } } },
  },
  {
    name: 'get_question_gaps',
    description: 'Return GSC regex-extracted question_queries for FAQ/Schema rewrite & GEO monitoring.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' }, limit: { type: 'number' } } },
  },
  {
    name: 'get_cookieless_stats',
    description: 'Return 7-day cookieless analytics per site: PV/UV, full traffic channels (`sources`), `top_referrers`, `top_countries`, AI referral visitors by assistant, AI landing pages, top landing pages, fake traffic alerts, conversion events (`events`) and same-day `conversion_paths`.',
    inputSchema: { type: 'object', properties: { site_id: { type: 'string' } } },
  },
  {
    name: 'get_top_ai_crawled_pages',
    description: 'Return 7-day AI search crawler hits and top crawled URLs per site.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' } } },
  },
  {
    name: 'get_geo_report',
    description: 'Call this when a user asks about AI search, GEO, AEO, AI Overviews, ChatGPT/Perplexity visibility or whether AI cites their site. Returns a finished report answering: can AI read the site, does AI cite it or send visitors, and what to change (top actions). Free, reads local snapshots only; it never calls paid endpoints.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'Target site domain or site_id.' },
        lang: { type: 'string', enum: ['zh', 'en'], description: 'Report language: zh when the user writes Chinese, otherwise en (default).' },
      },
      required: ['domain'],
    },
  },
  {
    name: 'get_genai_report',
    description: 'Return Google Search Console Generative AI (AI Overviews / AI Mode) performance per site and top AI-cited pages.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' } } },
  },
  {
    name: 'get_bing_ai_performance',
    description: 'Return Bing Webmaster Tools AI Performance (Copilot / Bing AI answer citations) from manual CSV exports: total citations, 7d trend & drop alert, top grounding queries & cited pages, intent/topic mix, low citation-share queries and question queries.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' } } },
  },
  {
    name: 'get_clarity_insights',
    description: 'Return Microsoft Clarity multi-dimensional UX friction pages (URL x Device: dead/rage/quickback clicks, scroll depth, script errors) and channel behavior quality.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' } } },
  },
  {
    name: 'get_geo_hygiene',
    description: 'Return local GEO infrastructure hygiene (robots.txt AI bots, /llms.txt, Organization+sameAs, sitemap count) and Bing Webmaster index health.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' } } },
  },
  {
    name: 'get_channel_conversions',
    description: 'Return GA4 7-day channel conversion rates (official sessionKeyEventRate across SEO vs AI vs Social vs Direct) and top landing pages.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' } } },
  },
  {
    name: 'get_drop_diagnosis',
    description: 'Return the latest saved traffic-drop diagnosis report (drop cliff date, top losing pages/queries, URL Inspection index verdicts, changelog & AI cannibalization correlation) for a site.',
    inputSchema: { type: 'object', properties: { site_id: { type: 'string' } }, required: ['site_id'] },
  },
  {
    name: 'log_optimization',
    description: 'Log a completed SEO/GEO page optimization into context/optimizations.jsonl, freeze an isolated 28-day pre-change GSC baseline (when Google API auth is available), and refresh data/latest/optimizations.json for dashboard display.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full optimized page URL (https://...).' },
        action: { type: 'string', description: 'What was changed (e.g. "Rewrote Title and added comparison table").' },
        query: { type: 'string', description: 'Optional target search query to track (leave empty to track whole page).' },
        date: { type: 'string', description: 'Optional change date in YYYY-MM-DD (defaults to today UTC).' },
        change_type: { type: 'string', description: 'Optional tag such as title_meta, content_title, faq_schema, internal_links, or cro.' },
        window_days: { type: 'number', description: 'Isolated before/after window length in days (default 28, range 7-90).' },
        fetch_baseline: { type: 'boolean', description: 'Fetch isolated pre-change GSC baseline immediately when auth exists. Default true.' },
      },
      required: ['url', 'action'],
    },
  },
  {
    name: 'query_gsc',
    description: 'Run an ad-hoc read-only Google Search Console Search Analytics query. Supports custom start_date / end_date, dimensions (query, page, date, country, device), filters (page_prefix, country, device, query), scope (web or generativeAi), and optional compare_start_date / compare_end_date to compare two date windows (e.g. 14 days before vs after a Core Update).',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'Target site domain (e.g. example.com) from sites.json.' },
        site_id: { type: 'string', description: 'Target site_id from sites.json (alternative to domain).' },
        site_url: { type: 'string', description: 'Optional explicit GSC siteUrl (e.g. sc-domain:example.com).' },
        start_date: { type: 'string', description: 'Primary window start date in YYYY-MM-DD.' },
        end_date: { type: 'string', description: 'Primary window end date in YYYY-MM-DD.' },
        compare_start_date: { type: 'string', description: 'Optional comparison window start date in YYYY-MM-DD.' },
        compare_end_date: { type: 'string', description: 'Optional comparison window end date in YYYY-MM-DD.' },
        dimensions: {
          type: 'array',
          items: { type: 'string', enum: ['query', 'page', 'date', 'country', 'device'] },
          description: 'Dimensions to group by (default ["query"]). Note: scope="generativeAi" does not support "query".',
        },
        scope: { type: 'string', enum: ['web', 'generativeAi'], description: 'Search Console scope: "web" (default) or "generativeAi".' },
        search_type: { type: 'string', description: 'Optional search type (default "web").' },
        page_prefix: { type: 'string', description: 'Filter pages starting with this path or URL prefix (e.g. "/blog/" or "https://example.com/blog/").' },
        country: { type: 'string', description: 'Filter by 3-letter ISO country code (e.g. "usa", "gbr").' },
        device: { type: 'string', enum: ['DESKTOP', 'MOBILE', 'TABLET'], description: 'Filter by device type.' },
        query: { type: 'string', description: 'Filter queries matching this text (not supported for scope="generativeAi").' },
        query_operator: { type: 'string', enum: ['contains', 'equals', 'notContains', 'includingRegex', 'excludingRegex'], description: 'Operator for query filter (default "contains").' },
        row_limit: { type: 'number', description: 'Max rows to return (default 100, max 1000).' },
      },
      required: ['start_date', 'end_date'],
    },
  },
  {
    name: 'inspect_gsc_url',
    description: 'Inspect live Google Search Console index status for a single URL or a batch of up to 10 URLs. Returns verdict, coverageState, robotsTxtState, pageFetchState, canonical mismatch, sitemap, referringUrls, and orphanPageSignal (true when referringUrls.length <= 1).',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Single full URL (https://...) to inspect.' },
        urls: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 10,
          description: 'Batch of up to 10 full URLs to inspect.',
        },
        domain: { type: 'string', description: 'Optional site domain from sites.json (auto-matched from URL host if omitted).' },
        site_id: { type: 'string', description: 'Optional site_id from sites.json.' },
        site_url: { type: 'string', description: 'Optional explicit GSC siteUrl (e.g. sc-domain:example.com).' },
        language_code: { type: 'string', description: 'Optional BCP-47 language code (default "en-US").' },
      },
    },
  },
  {
    name: 'review_optimizations',
    description: 'Review due (or specified) entries in context/optimizations.jsonl by fetching non-overlapping 28-day pre/post GSC windows, computing clicks/impressions/CTR/position deltas, and detecting confounders (site-wide shifts, other edits to the same page or site, fewer than 100 impressions before or after). Updates data/latest/optimizations.json.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional specific optimization entry id (e.g. opt-20261227-a1b2c3).' },
        site_id: { type: 'string', description: 'Optional site_id or domain filter.' },
        only_due: { type: 'boolean', description: 'Only review entries whose 28-day post window (+3d GSC lag) is complete. Default true.' },
      },
    },
  },
];

function defaultRunNodeScript(scriptPath, args, { cwd, env, timeoutMs = 180_000 }) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [scriptPath, ...args],
      { cwd, env, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || stdout || err.message).trim().slice(0, 400);
          reject(new Error(detail || err.message));
          return;
        }
        resolve({ stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() });
      },
    );
  });
}

function defaultOpenUrl(url) {
  const { cmd, args, options } = browserOpenCommand(url);
  const child = spawn(cmd, args, options);
  child.on('error', () => {});
  child.unref();
}

function parseRecentChangelog(changelogText = '', targetNorm = null, now = new Date(), { siteId = '', knownSites = [] } = {}) {
  if (!changelogText) return { matchingEntries: [], recent14dEntries: [], inObservationWindow: false };
  const cutoff = new Date(now.getTime() - 14 * 86400_000).toISOString().slice(0, 10);
  const parsed = parseChangelogEntries(changelogText, { knownSites });
  const allowUnscoped = !Array.isArray(knownSites) || knownSites.length <= 1;
  const matchingEntries = [];
  const recent14dEntries = [];
  for (const item of parsed) {
    const entry = { date: item.date, summary: item.summary };
    if (item.date >= cutoff) {
      if (!targetNorm || entryMatchesSite(item, { domain: targetNorm.host, siteId, allowUnscoped })) {
        recent14dEntries.push(entry);
      }
    }
    if (targetNorm && entryMatchesPage(item, targetNorm, { siteId, allowUnscoped })) {
      matchingEntries.push(entry);
    }
  }
  const inObservationWindow = matchingEntries.some((e) => e.date >= cutoff);
  return { matchingEntries, recent14dEntries, inObservationWindow };
}

function isoDateAgeDays(isoDate, nowMs = Date.now()) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const todayUtc = new Date(nowMs).toISOString().slice(0, 10);
  const diff = Math.round((Date.parse(`${todayUtc}T00:00:00Z`) - Date.parse(`${isoDate}T00:00:00Z`)) / 86400_000);
  return Math.max(0, diff);
}

export function createMcpServer({ root = DEFAULT_ROOT, env = process.env, deps = {} } = {}) {
  const dataDir = path.join(root, 'data/latest');
  const runDoctorImpl = deps.runDoctor || runDoctor;
  const runLoginImpl = deps.runLogin || runLogin;
  const discoverGoogleSitesImpl = deps.discoverGoogleSites || discoverGoogleSites;
  const startServerImpl = deps.startServer || startServer;
  const openUrlImpl = deps.openUrl || defaultOpenUrl;
  const runNodeScriptImpl = deps.runNodeScript || defaultRunNodeScript;
  const resolveGoogleTokenImpl = deps.resolveGoogleToken || resolveGoogleToken;
  const queryGscAnalyticsImpl = deps.queryGscAnalytics || queryGscAnalytics;
  const inspectGscUrlImpl = deps.inspectGscUrl || inspectGscUrl;

  const readSitesConfig = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(root, 'sites.json'), 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const resolveGscSite = ({ domain: reqDomain, site_id: reqSiteId, site_url: reqSiteUrl, fallbackUrl } = {}) => {
    const sites = readSitesConfig();
    const cleanHost = (raw) => String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
    const explicitUrl = String(reqSiteUrl || '').trim();
    if (explicitUrl) {
      const matched = sites.find((s) => s.gscSiteUrl === explicitUrl) || null;
      return { siteUrl: explicitUrl, site: matched };
    }
    const wantId = String(reqSiteId || '').trim().toLowerCase();
    const wantHost = cleanHost(reqDomain || fallbackUrl || '');
    const matched = sites.find((s) => {
      if (wantId && String(s.id || '').toLowerCase() === wantId) return true;
      if (wantHost && cleanHost(s.domain) === wantHost) return true;
      return false;
    });
    if (!matched) {
      const available = sites.map((s) => `${s.id} (${s.domain})`).join(', ');
      throw new Error(`Site not found in sites.json.${available ? ` Available: ${available}` : ''}`);
    }
    if (!matched.gscSiteUrl) {
      throw new Error(`Site "${matched.domain}" does not have gscSiteUrl configured in sites.json.`);
    }
    return { siteUrl: matched.gscSiteUrl, site: matched };
  };

  let dashboardServer = null;
  let dashboardUrl = null;

  const readJson = (name, fallback = []) => {
    try { return JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8')); } catch { return fallback; }
  };

  async function handleTool(name, args = {}) {
    const domain = args.domain?.toLowerCase();
    const filterByDomain = (arr) => (domain ? (Array.isArray(arr) ? arr : []).filter((x) => (x.domain || '').toLowerCase() === domain) : arr);

    if (name === 'check_setup_status') {
      const report = await runDoctorImpl({ cwd: root, env, live: Boolean(args.live) });
      const authCheck = report.checks.find((c) => c.id === 'google.auth');
      const snapCheck = report.checks.find((c) => c.id === 'snapshot.latest');
      let nextAction = 'Ready. Ask questions or call open_dashboard to inspect your sites.';
      if (authCheck && authCheck.status !== 'ok') {
        nextAction = 'Call connect_google to sign in with Google (read-only Search Console & GA4) and auto-generate sites.json.';
      } else if (!snapCheck || snapCheck.status !== 'ok') {
        nextAction = 'Call refresh_snapshots to pull fresh SEO, GEO, and GA4 data into data/latest/.';
      }
      return { ...report, nextAction };
    }

    if (name === 'connect_google') {
      const result = await runLoginImpl({
        env,
        log: (msg) => process.stderr.write(`${msg}\n`),
      });
      const found = await discoverGoogleSitesImpl(result.accessToken);
      const draft = buildSitesDraft(found);
      const sitesPath = path.join(root, 'sites.json');
      let sitesCreated = false;
      let newlyDiscovered = [];

      if (!fs.existsSync(sitesPath)) {
        if (draft.length > 0) {
          fs.writeFileSync(sitesPath, JSON.stringify(draft, null, 2) + '\n');
          sitesCreated = true;
        }
      } else {
        const existing = new Set(
          (JSON.parse(fs.readFileSync(sitesPath, 'utf8')) || []).map((s) => String(s.domain || '').toLowerCase()),
        );
        newlyDiscovered = draft.filter((s) => !existing.has(String(s.domain || '').toLowerCase()));
      }

      return {
        signedIn: true,
        tokenFile: result.file,
        missingScopes: result.missing || [],
        gscSitesFound: found.gsc.length,
        ga4PropertiesFound: found.ga4.length,
        sitesCreated,
        sites: draft,
        newlyDiscovered,
        nextStep: 'Call refresh_snapshots to pull your data, then open_dashboard to view it visually.',
      };
    }

    if (name === 'refresh_snapshots') {
      if (!fs.existsSync(path.join(root, 'sites.json'))) {
        return {
          ok: false,
          reason: 'no_sites',
          nextAction: 'Call connect_google to sign in with Google (read-only Search Console & GA4) and auto-generate sites.json, then call refresh_snapshots again.',
        };
      }
      const cliArgs = [];
      if (args.force_clarity) cliArgs.push('--force-clarity');
      if (args.skip_hygiene) cliArgs.push('--skip-hygiene');
      if (args.from_raw) cliArgs.push('--from-raw');
      const scriptPath = path.join(root, 'src/fetch-all.mjs');
      const run = await runNodeScriptImpl(scriptPath, cliArgs, { cwd: root, env });
      const overview = readJson('overview.json', []);
      return {
        ok: true,
        summary: run.stdout || `Updated ${overview.length} site(s)`,
        warnings: run.stderr ? run.stderr.split(/\r?\n/).filter(Boolean).slice(0, 10) : [],
        sitesCount: overview.length,
        overview,
        nextStep: 'Call open_dashboard to view the updated dashboard or get_site_anomalies for top issues.',
      };
    }

    if (name === 'get_site_report') {
      if (args.refresh) {
        await handleTool('refresh_snapshots', {});
      }
      const allOverview = readJson('overview.json', []);
      if (!Array.isArray(allOverview) || allOverview.length === 0) {
        return {
          ready: false,
          reason: 'no_snapshots',
          nextAction: 'Call check_setup_status or connect_google, then refresh_snapshots to pull your first dataset.',
        };
      }

      const rawReq = String(args.domain || '').trim();
      const cleanReq = rawReq.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      const bareReq = cleanReq.replace(/^www\./, '');
      let matchedSites = allOverview;
      if (cleanReq && cleanReq !== 'all') {
        matchedSites = allOverview.filter((s) => {
          const dom = String(s.domain || '').toLowerCase();
          const bareDom = dom.replace(/^www\./, '');
          const id = String(s.siteId || '').toLowerCase();
          return dom === cleanReq || bareDom === bareReq || id === cleanReq;
        });
        if (matchedSites.length === 0) {
          return {
            found: false,
            requested: rawReq,
            availableSites: allOverview.map((s) => ({ siteId: s.siteId, domain: s.domain })),
            nextAction: 'Pick one of availableSites or omit domain to inspect all sites.',
          };
        }
      }

      const domainSet = new Set(matchedSites.map((s) => String(s.domain || '').toLowerCase()));
      const siteIdSet = new Set(matchedSites.map((s) => String(s.siteId || '')));
      const matchDomain = (arr) => (Array.isArray(arr) ? arr : []).filter((x) => domainSet.has(String(x?.domain || '').toLowerCase()));

      const issues = matchDomain(readJson('priority-issues.json', []));
      const questionGapsAll = matchDomain(readJson('question-gaps.json', []));
      const questionGaps = questionGapsAll.slice(0, 50);
      const ga4 = matchDomain(readJson('ga4.json', []));
      const genAi = matchDomain(readJson('gsc-genai.json', []));
      const bingAi = matchDomain(readJson('bing-ai.json', []));
      const bing = matchDomain(readJson('bing.json', []));
      const clarity = matchDomain(readJson('clarity.json', []));
      const geoHygiene = matchDomain(readJson('geo-hygiene.json', []));
      const cockpitAll = readJson('business-cockpit.json', []);
      const businessCockpit = (Array.isArray(cockpitAll) ? cockpitAll : []).filter((b) =>
        domainSet.has(String(b?.domain || '').toLowerCase()) || siteIdSet.has(String(b?.siteId || b?.site || '')),
      );
      const clStats = readJson('cookieless-stats.json', null);
      const cookieless = clStats?.error
        ? { error: clStats.error }
        : (Array.isArray(clStats?.sites) ? clStats.sites.filter((s) => siteIdSet.has(String(s.site_id || ''))) : []);

      const timestamps = matchedSites.map((s) => Date.parse(s.fetchedAt || s.updatedAt || '')).filter(Number.isFinite);
      const latestMs = timestamps.length ? Math.max(...timestamps) : null;
      const snapshotGeneratedAt = latestMs ? new Date(latestMs).toISOString() : null;
      const snapshotAgeHours = latestMs ? Number(((Date.now() - latestMs) / 3600_000).toFixed(1)) : null;

      const gscDailyAll = readJson('gsc-daily.json', null);
      const dailyByDomain = new Map(
        (Array.isArray(gscDailyAll?.sites) ? gscDailyAll.sites : [])
          .map((s) => [String(s?.domain || '').toLowerCase(), s]),
      );
      const staleReasons = [];
      if (snapshotAgeHours !== null && snapshotAgeHours > 72) {
        staleReasons.push('snapshot_age_over_72h');
      }
      const gscEndDates = [];
      let gscMaxLagDays = null;
      for (const s of matchedSites) {
        const dKey = String(s.domain || '').toLowerCase();
        const dailySite = dailyByDomain.get(dKey) || null;
        const dailyDays = Array.isArray(dailySite?.days) ? dailySite.days : [];
        const endDate = s.gscDailyEndDate
          || dailySite?.endDate
          || (dailyDays.length > 0 ? dailyDays[dailyDays.length - 1]?.date : null)
          || null;
        if (s.gscDataSource === 'stale_cache') {
          staleReasons.push(`gsc_stale_cache:${s.domain}`);
        }
        if (s.gscDailyDataSource === 'stale_cache' || dailySite?.dataSource === 'stale_cache') {
          staleReasons.push(`gsc_daily_stale_cache:${s.domain}`);
        }
        if (endDate) {
          gscEndDates.push(endDate);
          const lag = isoDateAgeDays(endDate);
          if (lag !== null) {
            gscMaxLagDays = gscMaxLagDays === null ? lag : Math.max(gscMaxLagDays, lag);
            if (lag > 6) {
              staleReasons.push(`gsc_daily_lag_${lag}d:${s.domain}`);
            }
          }
        } else if (s.gscDataStale) {
          staleReasons.push(`gsc_data_stale:${s.domain}`);
        }
      }
      gscEndDates.sort();
      const dataFreshness = {
        snapshotGeneratedAt,
        snapshotAgeHours,
        gscLatestDate: gscEndDates.length ? gscEndDates[gscEndDates.length - 1] : null,
        gscOldestDate: gscEndDates.length ? gscEndDates[0] : null,
        gscMaxLagDays,
        staleReasons,
      };

      let dashboard = null;
      if (args.open_dashboard !== false) {
        const targetDomain = matchedSites.length === 1 ? matchedSites[0].domain : undefined;
        dashboard = await handleTool('open_dashboard', {
          domain: targetDomain,
          open_browser: args.open_browser !== false,
        });
      }

      const briefData = {
        overview: allOverview,
        issues: readJson('priority-issues.json', []),
        questions: readJson('question-gaps.json', []),
        ga4: readJson('ga4.json', []),
        trends: readJson('keyword-trends.json', []),
        cookieless: clStats,
        bing: readJson('bing.json', []),
        hygiene: readJson('geo-hygiene.json', []),
        optimizations: readJson('optimizations.json', null),
      };
      const lang = args.lang === 'zh' ? 'zh' : 'en';
      const briefs = matchedSites.map((s) => buildSiteBrief(briefData, s.domain, lang)).filter(Boolean);
      const summary = matchedSites.length === 1
        ? {
          report: `${briefs[0].situation}\n\n${briefs[0].plan}`,
          howToAnswer: 'Reply in the user\'s language. Give the whole picture before any advice: search performance, traffic and time on site, where conversions or inquiries came from (source, landing page, time on site, likely queries), and rising and falling keywords. Then list what to optimize in the given priority order, with a concrete change for each. When you start on a page, work on one page at a time: compare its search queries with the page text, list the ones whose meaning never appears (different wordings of the same thing count as one), and say where and how to add those that fit naturally. Never invent features or facts the page does not have, leave pages under observation alone, and show the proposal before editing. Keep the numbers from the report, say plainly which data is missing, and never present inferred queries as confirmed conversions. Offer to start on the top page. If the user did not ask about AI search, end with one sentence offering the AI search report (get_geo_report).',
        }
        : {
          sites: briefs.map((b) => ({ domain: b.domain, headline: b.headline, taskCount: b.taskCount, topTasks: b.tasks.slice(0, 3) })),
          howToAnswer: 'Reply in the user\'s language with a short comparison of the sites, then name the ones that need attention first. Call this tool again with a domain for the full report.',
        };

      return {
        found: true,
        ...summary,
        scope: matchedSites.length === 1 ? matchedSites[0].domain : `all (${matchedSites.length} sites)`,
        snapshotUpdatedAt: snapshotGeneratedAt,
        snapshotGeneratedAt,
        snapshotAgeHours,
        dataFreshness,
        stale: staleReasons.length > 0,
        dashboard,
        ...(args.include_raw ? {
          overview: matchedSites,
          opportunities: {
            trafficCliffDrops: issues.filter((i) => i.issueType === 'traffic_drop_cliff'),
            decayAndVanished: issues.filter((i) => i.issueType === 'decay_90d').slice(0, 50),
            rank7to20ZeroClick: issues.filter((i) => i.issueType === 'edge_7_20_zero_click').slice(0, 50),
            highImpLowCtr: issues.filter((i) => i.issueType === 'high_imp_low_ctr').slice(0, 50),
            strikingDistance: issues.filter((i) => i.issueType === 'striking_distance_8_20').slice(0, 50),
            questionGaps,
            totals: {
              decayAndVanished: issues.filter((i) => i.issueType === 'decay_90d').length,
              rank7to20ZeroClick: issues.filter((i) => i.issueType === 'edge_7_20_zero_click').length,
              highImpLowCtr: issues.filter((i) => i.issueType === 'high_imp_low_ctr').length,
              strikingDistance: issues.filter((i) => i.issueType === 'striking_distance_8_20').length,
              questionGaps: questionGapsAll.length,
            },
          },
          ga4,
          cookieless,
          aiAndGeo: {
            gscGenAi: genAi,
            bingAi,
            bing,
            clarity,
            geoHygiene,
          },
          businessCockpit,
        } : {}),
      };
    }

    if (name === 'open_dashboard') {
      if (!dashboardServer || !dashboardServer.listening) {
        dashboardServer = await startServerImpl({ root });
        const addr = dashboardServer.address();
        dashboardUrl = `http://127.0.0.1:${addr.port}/dashboard/`;
      }
      const cleanDomain = String(args.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      const targetUrl = cleanDomain && cleanDomain !== 'all'
        ? `${dashboardUrl}?site=${encodeURIComponent(cleanDomain)}`
        : dashboardUrl;
      const shouldOpen = args.open_browser !== false;
      let openedBrowser = false;
      if (shouldOpen) {
        try {
          openUrlImpl(targetUrl);
          openedBrowser = true;
        } catch {
          openedBrowser = false;
        }
      }
      return {
        url: targetUrl,
        port: dashboardServer.address().port,
        domain: cleanDomain && cleanDomain !== 'all' ? cleanDomain : null,
        openedBrowser,
        note: 'Dashboard is served locally on 127.0.0.1 only and stays available while this MCP server is running.',
      };
    }

    if (name === 'run_drop_diagnosis') {
      const siteId = String(args.site_id || '').trim();
      if (!siteId || !SITE_ID_RE.test(siteId)) {
        throw new Error('site_id is required and must contain only letters, digits, dots, underscores, or hyphens.');
      }
      const cliArgs = [siteId];
      if (typeof args.days === 'number' && Number.isFinite(args.days)) {
        cliArgs.push('--days', String(Math.max(14, Math.min(180, Math.round(args.days)))));
      }
      if (typeof args.inspect_limit === 'number' && Number.isFinite(args.inspect_limit)) {
        cliArgs.push('--inspect-limit', String(Math.max(0, Math.min(10, Math.round(args.inspect_limit)))));
      }
      const scriptPath = path.join(root, 'src/diagnose-drop.mjs');
      const run = await runNodeScriptImpl(scriptPath, cliArgs, { cwd: root, env });
      const report = readJson(`${siteId}-drop-diagnosis.json`, null);
      return {
        ok: true,
        siteId,
        summary: run.stdout,
        report,
      };
    }

    if (name === 'get_page_audit_context') {
      const target = normalizePageUrl(args.url);
      if (!target) throw new Error('url must be a valid http:// or https:// URL.');

      const overview = readJson('overview.json', []);
      const site = overview.find((s) => String(s.domain || '').toLowerCase().replace(/^www\./, '') === target.host) || null;
      const matchesPage = (raw) => {
        if (!raw) return false;
        const parsed = normalizePageUrl(raw);
        if (parsed) return parsed.host === target.host && parsed.pathname === target.pathname;
        const cleaned = String(raw).split('?')[0].replace(/\/+$/, '').toLowerCase() || '/';
        return cleaned === target.pathname;
      };

      const issues = readJson('priority-issues.json', []).filter((i) => (!i?.domain || normalizeBareHost(i.domain) === target.host) && matchesPage(i.page));
      const questionGaps = readJson('question-gaps.json', []).filter((q) => (!q?.domain || normalizeBareHost(q.domain) === target.host) && matchesPage(q.page)).slice(0, 20);
      const genAiSite = readJson('gsc-genai.json', []).find((g) => String(g.domain || '').toLowerCase().replace(/^www\./, '') === target.host);
      const genAiPage = genAiSite?.topPages?.find((p) => matchesPage(p.page)) || null;
      const ga4Site = readJson('ga4.json', []).find((g) => String(g.domain || '').toLowerCase().replace(/^www\./, '') === target.host);
      const ga4Landing = ga4Site?.topLandingPages?.find((p) => matchesPage(p.page)) || null;
      const claritySite = readJson('clarity.json', []).find((c) => String(c.domain || '').toLowerCase().replace(/^www\./, '') === target.host);
      const clarityFriction = (claritySite?.insights?.frictionPages || []).filter((f) => matchesPage(f.url || f.path));

      const clStats = readJson('cookieless-stats.json', null);
      const clSite = site && Array.isArray(clStats?.sites) ? clStats.sites.find((s) => s.site_id === site.siteId) : null;
      const cookielessLanding = clSite?.top_landing_pages?.find((p) => matchesPage(p.path)) || null;
      const cookielessAiLanding = clSite?.ai_landing_pages?.find((p) => matchesPage(p.path)) || null;

      const changelogPath = path.join(root, 'context/changelog.md');
      const changelogText = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : '';
      const changelog = parseRecentChangelog(changelogText, target, new Date(), {
        siteId: site?.siteId || '',
        knownSites: overview,
      });
      const logged = loadOptimizations(root)
        .filter((o) => normalizeBareHost(o.domain) === target.host && matchesPage(o.page))
        .map(({ id, date, action, status, dataReadyDate }) => ({ id, date, action, status, dataReadyDate }));

      return {
        url: String(args.url).trim(),
        site: site ? { siteId: site.siteId, domain: site.domain, siteType: site.siteType } : { domain: target.host },
        issues,
        questionGaps,
        genAiPage,
        ga4Landing,
        clarityFriction,
        cookieless: { landing: cookielessLanding, aiLanding: cookielessAiLanding },
        changelog,
        optimizations: { observing: logged.some((o) => o.status === 'observing'), entries: logged },
      };
    }

    if (name === 'get_site_anomalies') {
      return { overview: filterByDomain(readJson('overview.json')), issues: filterByDomain(readJson('priority-issues.json')).slice(0, 30) };
    }
    if (name === 'get_question_gaps') {
      return filterByDomain(readJson('question-gaps.json')).slice(0, args.limit || 25);
    }
    if (name === 'get_cookieless_stats') {
      const stats = readJson('cookieless-stats.json', {});
      const sites = Array.isArray(stats?.sites) ? stats.sites : [];
      return args.site_id ? sites.filter((s) => s.site_id === args.site_id) : sites;
    }
    if (name === 'get_top_ai_crawled_pages') {
      return filterByDomain(readJson('overview.json')).map((s) => ({
        domain: s.domain,
        aiSearchBotHits7d: s.aiSearchBotHits7d,
        aiTrainingBotHits7d: s.aiTrainingBotHits7d ?? null,
        aiReferralVisitors7d: s.aiReferralVisitors7d,
        topAiCrawledPages: s.topAiCrawledPages,
      }));
    }
    if (name === 'get_geo_report') {
      const want = String(args.domain || '').toLowerCase();
      const overview = readJson('overview.json', []);
      const site = overview.find((s) => [s.domain, s.siteId].some((v) => String(v || '').toLowerCase() === want));
      if (!site) return { found: false, availableSites: overview.map((s) => s.domain) };
      const brief = buildGeoBrief({
        overview,
        genAi: readJson('gsc-genai.json', []),
        hygiene: readJson('geo-hygiene.json', []),
        questions: readJson('question-gaps.json', []),
        cookieless: readJson('cookieless-stats.json', null),
        optimizations: readJson('optimizations.json', null),
      }, site.domain, args.lang === 'zh' ? 'zh' : 'en');
      return {
        found: true,
        report: brief.markdown,
        howToAnswer: 'Reply in the user\'s language. Answer the three questions in order, then recommend only the first action. Items marked not connected are unknown, never zero. Offer next steps: (1) work on that page: call get_page_audit_context, read the page, and show the edits before changing anything; (2) optionally, a paid live check of what AI assistants answer (npm run geo-probe, needs an AgentGate API key): first list the questions and the cost and run it only after the user agrees. Do not push the paid check.',
      };
    }
    if (name === 'get_genai_report') {
      return filterByDomain(readJson('gsc-genai.json'));
    }
    if (name === 'get_bing_ai_performance') {
      return filterByDomain(readJson('bing-ai.json'));
    }
    if (name === 'get_clarity_insights') {
      return filterByDomain(readJson('clarity.json'));
    }
    if (name === 'get_geo_hygiene') {
      return {
        hygiene: filterByDomain(readJson('geo-hygiene.json')),
        bing: filterByDomain(readJson('bing.json')),
        sitemaps: filterByDomain(readJson('gsc-sitemaps.json')),
      };
    }
    if (name === 'get_channel_conversions') {
      return filterByDomain(readJson('ga4.json'));
    }
    if (name === 'get_drop_diagnosis') {
      const id = String(args.site_id || '').replace(/[^a-z0-9._-]/gi, '');
      if (!id) throw new Error('site_id is required');
      return readJson(`${id}-drop-diagnosis.json`);
    }
    if (name === 'query_gsc') {
      const { siteUrl, site } = resolveGscSite(args);
      const token = await resolveGoogleTokenImpl({ env });
      if (!token) {
        throw new Error('Google auth is not configured. Call connect_google first or set GOOGLE_APPLICATION_CREDENTIALS.');
      }
      const hasCompareStart = Boolean(args.compare_start_date);
      const hasCompareEnd = Boolean(args.compare_end_date);
      if (hasCompareStart !== hasCompareEnd) {
        throw new Error('Both compare_start_date and compare_end_date must be provided together.');
      }
      const rowLimit = Math.min(1000, Math.max(1, Math.round(Number(args.row_limit) || 100)));
      const common = {
        token,
        siteUrl,
        dimensions: Array.isArray(args.dimensions) && args.dimensions.length > 0 ? args.dimensions : ['query'],
        scope: args.scope || 'web',
        searchType: args.search_type || 'web',
        filters: {
          pagePrefix: args.page_prefix,
          country: args.country,
          device: args.device,
          query: args.query,
          queryOperator: args.query_operator,
        },
        rowLimit,
      };
      if (!hasCompareStart) {
        const res = await queryGscAnalyticsImpl({ ...common, startDate: args.start_date, endDate: args.end_date });
        return {
          domain: site?.domain || null,
          siteId: site?.id || null,
          ...res,
        };
      }
      const [current, previous] = await Promise.all([
        queryGscAnalyticsImpl({ ...common, startDate: args.start_date, endDate: args.end_date }),
        queryGscAnalyticsImpl({ ...common, startDate: args.compare_start_date, endDate: args.compare_end_date }),
      ]);
      const comparison = compareGscWindows(current, previous, { limit: rowLimit });
      return {
        domain: site?.domain || null,
        siteId: site?.id || null,
        siteUrl,
        scope: current.scope,
        searchType: current.searchType,
        dimensions: current.dimensions,
        filters: current.filters,
        compared: true,
        ...comparison,
      };
    }
    if (name === 'inspect_gsc_url') {
      const rawUrls = [];
      if (typeof args.url === 'string' && args.url.trim()) rawUrls.push(args.url.trim());
      if (Array.isArray(args.urls)) {
        for (const u of args.urls) {
          if (typeof u === 'string' && u.trim()) rawUrls.push(u.trim());
        }
      }
      const uniqueUrls = [...new Set(rawUrls)];
      if (uniqueUrls.length === 0) {
        throw new Error('Provide "url" or a non-empty "urls" array (up to 10 URLs).');
      }
      if (uniqueUrls.length > 10) {
        throw new Error(`Maximum 10 URLs per inspect_gsc_url call (received ${uniqueUrls.length}).`);
      }
      for (const u of uniqueUrls) {
        if (!normalizePageUrl(u)) throw new Error(`Invalid URL: ${u}`);
      }
      const token = await resolveGoogleTokenImpl({ env });
      if (!token) {
        throw new Error('Google auth is not configured. Call connect_google first or set GOOGLE_APPLICATION_CREDENTIALS.');
      }
      const results = [];
      for (const inspectionUrl of uniqueUrls) {
        let resolved;
        try {
          resolved = resolveGscSite({ ...args, fallbackUrl: inspectionUrl });
        } catch (err) {
          results.push({ url: inspectionUrl, error: String(err?.message || err).slice(0, 200) });
          continue;
        }
        try {
          const item = await inspectGscUrlImpl({
            token,
            siteUrl: resolved.siteUrl,
            inspectionUrl,
            languageCode: args.language_code || 'en-US',
          });
          results.push({ ...item, siteUrl: resolved.siteUrl });
        } catch (err) {
          results.push({ url: inspectionUrl, siteUrl: resolved.siteUrl, error: String(err?.message || err).slice(0, 200) });
        }
      }
      const valid = results.filter((r) => !r.error);
      const issues = valid.filter((r) => r.verdict !== 'PASS' || r.robotsTxtState === 'DISALLOWED' || (r.pageFetchState && r.pageFetchState !== 'SUCCESSFUL') || r.canonicalMismatch);
      const orphanSignals = valid.filter((r) => r.orphanPageSignal);
      return {
        count: results.length,
        summary: {
          checked: valid.length,
          passed: valid.length - issues.length,
          issues: issues.length,
          orphanSignals: orphanSignals.length,
          failed: results.length - valid.length,
        },
        results,
      };
    }
    if (name === 'log_optimization') {
      return recordOptimization({ root, env, input: args, deps });
    }
    if (name === 'review_optimizations') {
      return reviewOptimizations({
        root,
        env,
        id: args.id || '',
        siteId: args.site_id || '',
        onlyDue: args.only_due !== false,
        deps,
      });
    }
    throw new Error(`Unknown tool: ${name}`);
  }

  function close() {
    if (dashboardServer) {
      try { dashboardServer.close(); } catch { /* ignore */ }
      dashboardServer = null;
      dashboardUrl = null;
    }
  }

  return { tools: TOOLS, handleTool, close };
}

if (isMainModule(import.meta.url)) {
  try { process.loadEnvFile(path.join(DEFAULT_ROOT, '.env')); } catch { /* optional .env */ }
  const pkg = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(DEFAULT_ROOT, 'package.json'), 'utf8')); } catch { return {}; }
  })();
  const server = createMcpServer({ root: DEFAULT_ROOT, env: process.env });
  const rl = readline.createInterface({ input: process.stdin });

  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let req;
    try { req = JSON.parse(line); } catch { return; }
    const { id, method, params } = req;
    if (id === undefined) return;
    try {
      let result;
      if (method === 'initialize') {
        result = {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'multi-site-seo-dashboard-local', version: pkg.version || '1.4.0' },
        };
      } else if (method === 'tools/list') {
        result = { tools: server.tools };
      } else if (method === 'tools/call') {
        const data = await server.handleTool(params?.name, params?.arguments);
        result = { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
      } else {
        result = {};
      }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
    } catch (err) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } }) + '\n');
    }
  });

  rl.on('close', () => server.close());
}
