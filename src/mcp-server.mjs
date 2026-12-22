import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const DATA_DIR = path.resolve('data/latest');
const readJson = (name) => {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8')); } catch { return []; }
};

const TOOLS = [
  {
    name: 'get_site_anomalies',
    description: 'Return overview and priority SEO/GEO anomalies (7-20 near-zero click, low CTR, 90d decay, Bing index drops, Bing AI citation drops, Clarity UX friction, fake traffic) from local snapshots.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' } } },
  },
  {
    name: 'get_question_gaps',
    description: 'Return GSC regex-extracted question_queries for FAQ/Schema rewrite & GEO monitoring.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' }, limit: { type: 'number' } } },
  },
  {
    name: 'get_cookieless_stats',
    description: 'Return 7-day cookieless analytics per site: PV/UV, AI referral visitors by assistant, AI landing pages, top landing pages, countries, fake traffic alerts, conversion events (`events`) and the same-day page path of recent conversions (`conversion_paths`).',
    inputSchema: { type: 'object', properties: { site_id: { type: 'string' } } },
  },
  {
    name: 'get_top_ai_crawled_pages',
    description: 'Return 7-day AI search crawler hits and top crawled URLs per site.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' } } },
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
    description: 'Return GA4 7-day channel conversion rates (SEO vs AI vs Social vs Direct) and top landing pages.',
    inputSchema: { type: 'object', properties: { domain: { type: 'string' } } },
  },
  {
    name: 'get_drop_diagnosis',
    description: 'Return the latest automated traffic-drop diagnosis report (drop cliff date, top losing pages/queries, URL Inspection index verdicts, changelog & AI cannibalization correlation) for a site.',
    inputSchema: { type: 'object', properties: { site_id: { type: 'string' } }, required: ['site_id'] },
  },
];

function handleTool(name, args = {}) {
  const domain = args.domain?.toLowerCase();
  const filterByDomain = (arr) => (domain ? (Array.isArray(arr) ? arr : []).filter((x) => (x.domain || '').toLowerCase() === domain) : arr);
  if (name === 'get_site_anomalies') {
    return { overview: filterByDomain(readJson('overview.json')), issues: filterByDomain(readJson('priority-issues.json')).slice(0, 30) };
  }
  if (name === 'get_question_gaps') {
    return filterByDomain(readJson('question-gaps.json')).slice(0, args.limit || 25);
  }
  if (name === 'get_cookieless_stats') {
    const stats = readJson('cookieless-stats.json');
    const sites = Array.isArray(stats?.sites) ? stats.sites : [];
    return args.site_id ? sites.filter((s) => s.site_id === args.site_id) : sites;
  }
  if (name === 'get_top_ai_crawled_pages') {
    return filterByDomain(readJson('overview.json')).map((s) => ({
      domain: s.domain,
      aiSearchBotHits7d: s.aiSearchBotHits7d,
      aiReferralVisitors7d: s.aiReferralVisitors7d,
      topAiCrawledPages: s.topAiCrawledPages,
    }));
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
  throw new Error(`Unknown tool: ${name}`);
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  const { id, method, params } = req;
  if (id === undefined) return;
  try {
    let result;
    if (method === 'initialize') {
      result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'multi-site-seo-dashboard-local', version: '1.3.0' } };
    } else if (method === 'tools/list') {
      result = { tools: TOOLS };
    } else if (method === 'tools/call') {
      const data = handleTool(params?.name, params?.arguments);
      result = { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    } else {
      result = {};
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  } catch (err) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: err.message } }) + '\n');
  }
});
