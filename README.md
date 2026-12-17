# multi-site-seo-dashboard

Local-first multi-site SEO & GEO workbench for people who run several small sites and work with AI coding agents (Claude Code, Codex, Cursor, Windsurf).

Everything runs on your machine and writes plain JSON/Markdown snapshots. There is no hosted dashboard and no account. The optional cookieless analytics collector runs in your own Cloudflare account on the free plan.

## What it does

| Area | What you get | Data source |
|---|---|---|
| Search Console | 90-day vs previous 90-day comparison per page × query: rank 8-20 opportunities, high-impression low-CTR pages, decaying pages, question queries for FAQ/Schema | Google Search Console API (service account) or a manual export |
| GA4 | 7-day sessions, active users, engagement rate, key events, top 10 landing pages | Google Analytics Data API (same service account) |
| AI crawlers | 7-day hits from AI search, AI training, search engine and SEO bots; top pages crawled by AI search bots; 4xx/5xx count | Cloudflare GraphQL Analytics (read-only token) |
| Cookieless analytics | PV/UV, visitors referred by AI assistants, top landing pages, countries, datacenter traffic share, fake traffic alerts | Your own collector Worker + D1 (see below) |
| Behaviour | Clarity live insights status | Microsoft Clarity Data Export API |
| Indexing | IndexNow push to Bing/Yandex + Google inspect links | IndexNow |
| Competitor keywords & SEO data (paid, optional) | Competitor ranking keywords, backlink gap, live SERP, Google Ads, AI visibility & industry benchmarks | [AgentAPI (agentapi.top)](https://agentapi.top) — pay-as-you-go, $0/month, ~$0.05 per competitor |

Each source is optional. Anything not configured shows as `N/A`.

## Quick start

Requires Node.js 20.12 or later.

```bash
git clone https://github.com/lindaro169/multi-site-seo-dashboard.git && cd multi-site-seo-dashboard
cp .env.example .env
cp sites.example.json sites.json   # one entry per site
npm run fetch                      # writes data/latest/*.json
npm run serve                      # open http://localhost:4321/dashboard/
```

With nothing configured, `npm run fetch` still runs; add data sources one by one.

### Search Console and GA4 (recommended)

1. In Google Cloud, create a project, enable **Google Search Console API** and **Google Analytics Data API**, create a service account and download its JSON key into this folder as `service-account.json` (it is git-ignored).
2. Search Console → Settings → Users and permissions → add the service account email (Restricted is enough).
3. GA4 → Admin → Property access management → add the service account email as Viewer.
4. In `sites.json` set `gscSiteUrl` (`sc-domain:example.com` or `https://www.example.com/`) and `ga4PropertyId` (numbers only).

Without a service account, export Search Console data (dimensions query + page) to `data/raw/<siteId>-gsc-90d.json` and `data/raw/<siteId>-gsc-prev90d.json` as an array of `{ query, page, clicks, impressions, ctr, position }`.

### AI crawler monitor

Create a Cloudflare API token with **Zone → Analytics → Read**, put it in `CLOUDFLARE_API_TOKEN`, and set each site's `cfZoneId` in `sites.json`.

## Cookieless analytics (optional)

A small Cloudflare Worker + D1 database that you deploy once and share across all your sites.

- No cookies, no stored IP addresses, no full user agents, no query strings, no cross-site tracking.
- Visitors are counted with a daily salted hash of IP + user agent + site; the hash changes every day and cannot be reversed without your secret.
- Visits from ChatGPT, Perplexity, Claude, Gemini, Copilot, DeepSeek and Grok are detected from the referrer **or** `utm_source`, so AI traffic without a referrer is not lost in Direct.
- Fake traffic alerts: a high share of visits from cloud/datacenter networks (AWS, Google Cloud, DigitalOcean, Hetzner, OVH...; detected from the network number Cloudflare provides, not the IP), a high share of Linux + Chrome + 1920×1080 (typical headless browsers), a spike on `/privacy` or `/terms`, and referrers whose visits mostly share that fingerprint. iCloud Private Relay and Cloudflare WARP users are not counted as datacenter traffic. Alerts are signals to look closer, not proof: residential-proxy bots are not detected, and some VPN users may be flagged.
- Known bots are not counted. Data older than 90 days is deleted daily.

Free plan budget: D1 allows 100,000 rows written per day and each page view writes 2 (the row plus its index), so about 50,000 page views per day across all your sites. Workers allows 100,000 requests per day per account; each page view uses 2 (your site's `/s/t` and the collector), plus any requests your sites already run on Workers. Past that, Cloudflare's $5/month plan raises both limits.

### Deploy the collector

```bash
cd collector
npx wrangler d1 create seo-dashboard-analytics           # copy database_id into collector/wrangler.jsonc
npx wrangler d1 migrations apply seo-dashboard-analytics --remote   # run again after every update
openssl rand -hex 32 | npx wrangler secret put INGEST_SECRET
openssl rand -hex 32 | npx wrangler secret put HASH_SECRET
npx wrangler secret put STATS_TOKEN                # choose a long random value and keep it for .env
npx wrangler deploy
```

Then set `ANALYTICS_STATS_URL` (the Worker URL) and `ANALYTICS_STATS_TOKEN` in `.env`.

### Add tracking to each site (about 2 minutes)

1. Copy the `/s/t` forwarder into the site:
   - Cloudflare Pages: `snippets/pages-functions/functions/s/t.js` → `functions/s/t.js`
   - Astro on Cloudflare Workers: `snippets/astro-workers/src/pages/s/t.ts` → `src/pages/s/t.ts`
2. Set the site's variables: `SITE_ID` (same as `id` in `sites.json`), `SITE_DOMAIN` (e.g. `example.com`), `COLLECTOR_URL` (the Worker URL), and the secret `COLLECTOR_INGEST_SECRET` (same value as the collector's `INGEST_SECRET`). On Cloudflare you can instead add a service binding named `COLLECTOR` to `seo-dashboard-collector`.
3. Paste `snippets/tracker.html` before `</body>` in your shared layout and change `example.com` to your domain.

The script only sends on your production domain, skips `/admin`, `/share` and URLs with `token`, `otp`, `email` or `code` parameters. Visit any page with `?internal=1` once to stop counting your own visits (`?internal=0` to undo). Data goes to your own domain first, so the collector is not visible to tech-detection tools.

## Agent Skills

The skills live in `.claude/skills/` and read the local snapshots.

| Command | Purpose | Cost |
|---|---|---|
| `/weekly-patrol` | Top 5 issues across all sites, cross-checked with your changelog | free |
| `/audit-page <url>` | Title/Meta, missing sections and FAQ + FAQPage JSON-LD from real GSC questions | free |
| `/index-push <urls>` | IndexNow push + Google inspect links | free |
| `/geo-check` | AI crawler coverage, which AI assistants send visitors, questions to answer | free |
| `/funnel-audit` | Landing pages with traffic but weak engagement or no key events | free |
| `/keyword-expand <siteId> [competitors]` | Long-tail expansion from rank 8-20 seeds; optional competitor gap via AgentAPI | free, or about $0.05 per competitor |

### Optional local MCP (Claude Desktop)

Point your MCP config to `node /ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs`. Tools: `get_site_anomalies`, `get_question_gaps`, `get_cookieless_stats`, `get_top_ai_crawled_pages`.

## Commands

| Command | What it does |
|---|---|
| `npm run fetch` | Pull all configured sources and rebuild `data/latest/` |
| `npm run serve` | Serve the dashboard at `http://localhost:4321/dashboard/` |
| `npm run indexnow -- <urls>` | Push URLs to IndexNow |
| `npm run competitor-gap -- <siteId> <domain> [...]` | Competitor keyword gap (needs `AGENTAPI_KEY`) |
| `npm run mcp` | Start the local MCP server |
| `npm test` | Run the tests |

## External SEO, Keyword & GEO Data via [agentapi.top](https://agentapi.top) (Optional)

This dashboard is 100% free and local-first for your own sites (GSC, GA4, Cloudflare AI crawlers, cookieless analytics). When you need **external competitor or market data** without paying $99–$299/month for SaaS SEO suites, you can call **[agentapi.top](https://agentapi.top)** pay-as-you-go with a single API key (no monthly fee, $10 min top-up, balance never expires, no charge on empty results):

| Use case | AgentAPI Endpoint (`https://api.agentapi.top`) | Typical cost |
|---|---|---|
| Competitor keyword / backlink export (used by `npm run competitor-gap`) | `POST /v1/seo/bulk-data` | $0.03 + $0.0002 / row (~$0.05 for 100 keywords) |
| Competitor backlink intersection (link gap) | `POST /v1/seo/page-intersection` | $0.03 + $0.0002 / row |
| Live Google top-10 SERP & People Also Ask | `POST /v1/seo/serp` | $0.005 / call |
| Competitor Google Ads creatives | `POST /v1/seo/google-ads` | $0.003 / call |
| AI recommendation visibility (ChatGPT, Gemini, Perplexity, Copilot, Google AI) | `POST /v1/seo/ai-visibility` | $0.004 / answered prompt |
| Industry benchmark vs up to 20 organic peers | `POST /v1/seo/industry-benchmark` | $0.10 / call |

Get an API key at **[https://agentapi.top](https://agentapi.top)** (full catalog: `GET https://api.agentapi.top/v1/catalog`), then set `AGENTAPI_KEY` in `.env` and run:

```bash
npm run competitor-gap -- main-site competitor-a.com competitor-b.com
```

## License

MIT
