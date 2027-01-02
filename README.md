# multi-site-seo-dashboard

[![CI](https://github.com/lindaro169/multi-site-seo-dashboard/actions/workflows/ci.yml/badge.svg)](https://github.com/lindaro169/multi-site-seo-dashboard/actions/workflows/ci.yml)

**English** | [简体中文](README.zh-CN.md)

Local-first multi-site SEO & GEO workbench for people who run several small sites (`b2b`, `b2c`, `content`, `tool`, `saas`) and work with AI coding agents (Claude Code, Codex, Antigravity, WorkBuddy, Cursor, Windsurf).

Everything runs on your machine and writes plain JSON/JSONL/Markdown snapshots. There is no hosted dashboard and no account. The optional cookieless analytics collector runs in your own Cloudflare account on the free plan.

## Use it in your AI assistant

Works with Claude Code, Codex, Antigravity, WorkBuddy, Cursor, Claude Desktop and other clients that support local (`stdio`) MCP servers. You need [Node.js](https://nodejs.org) 20.12 or later; there is nothing to `npm install`.

### 1. Install

**Let the AI do it** (clients that can run commands, such as Claude Code, Codex and Antigravity). Send this:

> Install https://github.com/lindaro169/multi-site-seo-dashboard for me: check my Node.js version, clone it, and add `src/mcp-server.mjs` to your MCP servers.

**Or do it yourself:**

```bash
git clone https://github.com/lindaro169/multi-site-seo-dashboard.git
```

Then register the server, replacing `/ABS/PATH/TO` with the folder you cloned into. On Windows write the path with forward slashes (`C:/Users/you/multi-site-seo-dashboard/src/mcp-server.mjs`). `~` below means your home folder (`%USERPROFILE%` on Windows). The `claude`, `codex` and `agy` commands need that client's command-line tool; without it, edit the config file instead.

| Client | How to add it |
|---|---|
| Claude Code | `claude mcp add --scope user seo-dashboard -- node /ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs` |
| Codex | `codex mcp add seo-dashboard -- node /ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs`, or add the TOML below to `~/.codex/config.toml` |
| Antigravity | `agy mcp add seo-dashboard node /ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs`, or add the JSON below to `~/.gemini/config/mcp_config.json` |
| WorkBuddy | Add the JSON below to `~/.workbuddy/mcp.json`, or use its custom connector / MCP settings screen (menu names differ between versions) |
| Claude Desktop, Cursor, others | Add the JSON below to the client's MCP config file (`claude_desktop_config.json`, `~/.cursor/mcp.json`, …) |

```json
{
  "mcpServers": {
    "seo-dashboard": {
      "command": "node",
      "args": ["/ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs"]
    }
  }
}
```

Codex uses TOML instead:

```toml
[mcp_servers.seo-dashboard]
command = "node"
args = ["/ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs"]
```

If the file already lists other servers, add only the `seo-dashboard` entry inside `mcpServers`. Restart the client afterwards. If it reports that `node` cannot be found, use the full path printed by `which node` (Windows: `where node`) as `command`.

### 2. Connect your data

> Check my SEO dashboard setup, connect my Google Search Console and GA4, fetch data, and open the dashboard.

A Google sign-in page opens in your browser. Access is read-only; keep **both** permission boxes ticked. Your sites are picked up from Search Console and written to `sites.json`.

### 3. Ask in plain language

| You say | MCP tool used |
|---|---|
| "How is `example.com` doing, and what should I optimize?" | `get_site_report`: search, traffic and time on site, where inquiries come from, keywords up and down, then a prioritized task list (also opens the dashboard for that site) |
| "Refresh my SEO data." | `refresh_snapshots` |
| "Why did my traffic drop last week?" | `run_drop_diagnosis` |
| "Audit `https://example.com/pricing`." | `get_page_audit_context` |
| "Record the change we just made to that page." | `log_optimization` |
| "Did my earlier changes work?" | `review_optimizations` (compares 28 days before and after) |

## What it does

| Area | What you get | Data source |
|---|---|---|
| Search Console | 90-day vs previous 90-day comparison per page × query: rank 7–20 near-zero-click pages, rank 8–20 seeds, high-impression low-CTR pages, decaying pages, site-type high-intent terms, question queries for FAQ/Schema, plus **Generative AI (`scope: "generativeAi"`)** page-level clicks, impressions, CTR and AI impression share | Google Search Console API (Google sign-in or service account) or a manual export |
| GA4 | 7-day sessions, active users, engagement rate, key events, top 10 landing pages, and **channel conversion rates (`organic_search` vs `ai` vs `social` vs `direct`)** | Google Analytics Data API (same Google sign-in or service account) |
| Behaviour & UX | **Multi-dimensional Microsoft Clarity insights** (`URL × Device` friction: dead/rage/quickback clicks, script errors, mobile vs desktop scroll gaps; plus `Channel × Source × Device` quality) with **same-day quota cache** (2 calls/site/day) and local daily history rollup beyond the 3-day API cap | Microsoft Clarity Data Export API (one token per project) |
| Bing & Indexing | Bing Webmaster indexed pages, 14-day index drop alert (≥20%), 7d/30d clicks/impressions, plus IndexNow single-URL or **sitemap batch push** with push history | Bing Webmaster API (free key) + IndexNow |
| GEO Hygiene & Trends | Zero-config local HTTP audit (`robots.txt` AI bots, `/llms.txt`, `Organization` + `sameAs` JSON-LD, sitemap vs GSC vs Bing index coverage) and zero-DB daily JSONL history trends (`data/history/*.jsonl`) | Direct HTTP checks + local JSONL |
| AI Crawlers | 7-day successful (2xx) hits from AI search, AI training, search engine and SEO bots; top pages fetched by AI search bots; 4xx/5xx count. Bots are matched by User-Agent, which can be spoofed | Cloudflare GraphQL Analytics (read-only token) |
| Cookieless Analytics | PV/UV, visitors referred by AI assistants, **AI landing pages**, top landing pages, countries, datacenter traffic share, fake traffic alerts | Your own collector Worker + D1 (see below) |
| Competitor & AI Visibility (paid, optional) | Competitor ranking keyword gaps, unbiased clean-context multi-engine AI visibility probes (`npm run geo-probe`) with competitor cited URL rankings, backlink gaps, live SERP & benchmarks | [AgentGate (agentgate.top)](https://agentgate.top) — pay-as-you-go, $0/month |

Each source is optional. Anything not configured shows as `N/A`.

## Command-line quick start

Prefer the terminal? Requires Node.js 20.12 or later (tested in CI on Linux, Windows, and macOS with Node 20.12, 22, and 24).

```bash
git clone https://github.com/lindaro169/multi-site-seo-dashboard.git && cd multi-site-seo-dashboard
cp .env.example .env               # Windows PowerShell: Copy-Item .env.example .env
npm run login                      # sign in with Google (read-only); creates sites.json from your Search Console sites
npm run doctor                     # validate local config (add -- --live to test read-only API connectivity)
npm run fetch                      # writes data/latest/*.json and data/history/*.jsonl
npm run serve                      # open the URL it prints (port 4321, or the next free one)
```

`npm run fetch` needs a `sites.json` (created by `npm run login`); every data source is optional, so add them one by one. For a staged **first-run checklist and troubleshooting guide**, see [docs/SETUP.md](docs/SETUP.md).

### Search Console (incl. Generative AI) and GA4 (recommended)

**Option A — Sign in with Google (no Google Cloud setup):**

```bash
npm run login     # opens your browser; grants read-only access to Search Console and GA4
npm run logout    # revokes the authorization and deletes the local token
```

- The token is stored only on your computer (`~/.seo-dashboard/google-oauth.json`, readable only by you). No server of ours sees your data. Set `GOOGLE_OAUTH_TOKEN_FILE` to move it.
- Keep both permission boxes ticked on Google's consent screen; an unticked one makes that data source show N/A.
- If `sites.json` does not exist, `npm run login` creates it from your Search Console sites and matches GA4 properties by web-stream domain. An existing `sites.json` is never changed; sites it does not list are printed instead. You can add `type` (`b2b`, `b2c`, `content`, `tool`, or `saas`) and other optional fields yourself.
- A signed-in session takes priority over a service account.
- Running your own copy of this project? Create a **Desktop app** OAuth client in Google Cloud and set `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`.

**Option B — Service account (unattended runs, no browser):**

1. In Google Cloud, create a project, enable **Google Search Console API** and **Google Analytics Data API**, create a service account and download its JSON key into this folder as `service-account.json` (it is git-ignored). Set `GOOGLE_APPLICATION_CREDENTIALS=./service-account.json` in `.env`.
2. Search Console → Settings → Users and permissions → add the service account email (Restricted is enough).
3. GA4 → Admin → Property access management → add the service account email as Viewer.
4. `cp sites.example.json sites.json`, then set `gscSiteUrl` (`sc-domain:example.com` or `https://www.example.com/`), `ga4PropertyId` (numbers only), and optionally `type`.

Notes:
- GSC Generative AI performance is queried automatically via `"type": "web"` + `"scope": "generativeAi"` (Google provides page/date/country/device data from `2026-05-18` onward; query & position are not exposed by Google for this scope).
- Optional extra GSC search types: add `"gscSearchTypes": ["web", "webMultimodal", "news"]` per site in `sites.json` to also pull Google Lens / multimodal or Google News performance (defaults to `["web"]` only).
- Automated traffic-drop diagnosis: run `npm run diagnose-drop -- <siteId>` to pinpoint the exact cliff date, list top losing pages/queries, run live Google URL Inspection API checks on the worst losers, and correlate with `context/changelog.md` & `gsc-genai.json`.
- Without signing in or a service account, export Search Console data (dimensions query + page) to `data/raw/<siteId>-gsc-90d.json` and `data/raw/<siteId>-gsc-prev90d.json` as an array of `{ query, page, clicks, impressions, ctr, position }`.

### Microsoft Clarity (per-site token)

Microsoft Clarity issues Data Export API tokens per project (`Settings → Data Export → Generate new API token`, 10 requests/project/day, max 3 days per call).

1. Put each site's token in `.env` (e.g. `CLARITY_TOKEN_SITE_1=...`) and reference the env var name via `clarityTokenEnv` in `sites.json`.
2. `npm run fetch` uses only **2 requests per site** (`URL × Device` and `Channel × Source × Device`), caches today's response under `data/history/clarity/` so repeated runs cost 0 quota (pass `--force-clarity` to refresh), and builds a multi-day history rollup locally.

### Bing Webmaster & Sitemap IndexNow

- Set `BING_WEBMASTER_API_KEY` in `.env` (or per-site `bingApiKeyEnv` and optional `bingSiteUrl` in `sites.json`) to track Bing indexed page count, 14-day drop alerts, and 7d/30d Bing clicks/impressions.
- Create a key for a site: `npm run indexnow-key -- --site main-site` writes a random `indexNowKey` into `sites.json` (an existing key is never overwritten) and creates `data/indexnow/<id>/<key>.txt`. Upload that file to the site root so `https://example.com/<key>.txt` returns the key. Every site gets its own key.
- Before pushing, the tool checks that the key file is reachable and stops if not (`--skip-check` to bypass).
- Push specific URLs: `npm run indexnow -- https://example.com/page-a`
- Batch push unpushed URLs from sitemap (500/batch, history saved in `data/history/indexnow-<siteId>.json`):
  ```bash
  npm run indexnow -- --site main-site --from-sitemap
  ```

### Optional: Bing AI Performance (manual CSV import)

Bing Webmaster Tools → **AI Performance** shows how often Copilot, Bing AI summaries and partner AI answers cite your pages. Microsoft offers no API for this report, so this is **not automatic**: it is an optional deep-dive (e.g. once a month) for people willing to export by hand. If you never add the files, nothing related to it appears on the dashboard. The automatic AI signals are GSC `generativeAi`, AI referral visitors from the cookieless collector, Cloudflare AI crawler hits and `geo-probe`.

To use it:

1. In Bing Webmaster Tools open AI Performance, pick a date range (30 days or more is recommended so the 7-day comparison works) and export each view as **CSV**: the overview trend, **Grounding queries** and **Pages**.
2. Save them to `data/raw/` with names starting with `<siteId>-bing-ai`, e.g. `main-site-bing-ai-overview.csv`, `main-site-bing-ai-queries.csv`, `main-site-bing-ai-pages.csv`.
3. Run `npm run fetch`. Results go to `data/latest/bing-ai.json`, the dashboard, the digest and the `get_bing_ai_performance` MCP tool.

Notes:
- File type is detected from the columns (`Date`/`Citations`/`Cited Pages`, `Grounding Query`/`Intent`/`Topic`/`Citations`/`Citation Share`, `Page`/`Citations`), so file names after the prefix and column order do not matter. English and Chinese headers, comma/tab separators, `M/D/YYYY` dates and UTF-16 text from Excel are all accepted.
- `.xlsx` is not parsed; export CSV instead (the overview cell shows `xlsx_not_supported_export_csv`).
- An export older than 14 days is flagged as stale. Citations are not clicks, and Bing samples this data.

### AI Crawler Monitor

Create a Cloudflare API token with **Zone → Analytics → Read**, put it in `CLOUDFLARE_API_TOKEN`, and set each site's `cfZoneId` in `sites.json`.

## Cookieless Analytics (optional)

A small Cloudflare Worker + D1 database that you deploy once and share across all your sites.

- No cookies, no stored IP addresses, no full user agents, no query strings, no cross-site tracking.
- Visitors are counted with a daily salted hash of IP + user agent + site; the hash changes every day and cannot be reversed without your secret.
- Visits from ChatGPT, Perplexity, Claude, Gemini, Copilot, DeepSeek and Grok are detected from the referrer **or** `utm_source`, and broken down by both assistant (`ai_sources`) and landing page (`ai_landing_pages`).
- Fake traffic alerts: high share of visits from cloud/datacenter networks (detected via Cloudflare ASN), Linux + Chrome + 1920×1080 headless fingerprint, spikes on `/privacy` or `/terms`, and suspicious referrers. iCloud Private Relay and Cloudflare WARP are excluded.
- Single-page apps (React, Next.js, Vue): in-site `history.pushState` / back-forward navigation is recorded as a new page view automatically.
- Conversion events: call `seoProbe('form_submit')` from a form-success or inquiry-button callback. Names allow letters, digits, `_` and `-` (max 40 characters); anything else is dropped. `/api/stats` returns per-site `events` (count and visitors) and `conversion_paths`: the pages that visitor saw earlier the same day, plus the landing source. The visitor hash changes daily, so a path never spans days.
- Known bots are not counted. Data older than 90 days is deleted daily.

Free plan budget: D1 allows 100,000 rows written per day (~50,000 page views/day across all sites; each conversion event is one more row). Workers allows 100,000 requests per day per account.

### Deploy the collector

```bash
cd collector
npx wrangler d1 create seo-dashboard-analytics           # copy database_id into collector/wrangler.jsonc
npx wrangler d1 migrations apply seo-dashboard-analytics --remote   # run again after every update (0003 adds the conversion events table)
openssl rand -hex 32 | npx wrangler secret put INGEST_SECRET
openssl rand -hex 32 | npx wrangler secret put HASH_SECRET
npx wrangler secret put STATS_TOKEN                # choose a long random value and keep it for .env
npx wrangler deploy
```

Then set `ANALYTICS_STATS_URL` (the Worker URL) and `ANALYTICS_STATS_TOKEN` in `.env`.

### Add tracking to each site (works on Cloudflare, Vercel, Shopify, WordPress & static sites)

The collector Worker can live in **any Cloudflare account** (even a separate free Cloudflare account from where your sites are hosted — just connect over HTTPS using `COLLECTOR_URL` + `COLLECTOR_INGEST_SECRET`).

**Option A — First-party `/s/t` proxy (recommended for Cloudflare / Vercel / Next.js, resists ad blockers):**
1. Copy the `/s/t` forwarder into your site:
   - Cloudflare Pages: `snippets/pages-functions/functions/s/t.js` → `functions/s/t.js`
   - Astro 5+ on Cloudflare Workers: `snippets/astro-workers/src/pages/s/t.ts` → `src/pages/s/t.ts`
   - Next.js App Router (Vercel / Node): `snippets/vercel-nextjs/app/s/t/route.ts` → `app/s/t/route.ts`
   - Generic Vercel Serverless: `snippets/vercel-api/api/s/t.js` → `api/s/t.js`
2. Set the site's variables: `SITE_ID` (same as `id` in `sites.json`), `SITE_DOMAIN` (e.g. `example.com`), `COLLECTOR_URL` (the Worker URL), and `COLLECTOR_INGEST_SECRET` (same value as the collector's `INGEST_SECRET`). If the site and collector share the same Cloudflare account, you can optionally use a Service Binding named `COLLECTOR`.
3. Paste `snippets/tracker.html` before `</body>` in your shared layout and change `example.com` to your domain.

**Option B — Direct browser collection `POST /collect` (for Shopify, WordPress, Webflow, static HTML or any non-Cloudflare host):**
1. On the collector Worker, set `ALLOWED_ORIGINS` (e.g. `npx wrangler secret put ALLOWED_ORIGINS` or `vars` in `collector/wrangler.jsonc`) with `"your-site-id=https://example.com,site-2=https://shop.example.org"`. Direct mode stays disabled (HTTP 403) unless `ALLOWED_ORIGINS` is explicitly configured.
2. Paste `snippets/tracker-direct.html` before `</body>` and set `DOMAIN` and `COLLECTOR_ENDPOINT` (`https://<your-collector>/collect`). Because requests hit Cloudflare directly, even Shopify/WordPress/static sites automatically get free country + ASN datacenter fake-traffic detection.

Visit any page with `?internal=1` once to stop counting your own visits (`?internal=0` to undo).

## Agent Skills

The skills live in `.claude/skills/` and read the local snapshots.

| Command | Purpose | Cost |
|---|---|---|
| `/weekly-patrol` | Top 5 issues across all sites (GSC, generativeAi, GA4 CVR, Clarity UX, Bing index, GEO hygiene, fake traffic), cross-checked with `changelog.md` (14-day observation awareness) | free |
| `/audit-page <url>` | Site-type-aware (`b2b`/`b2c`/`content`/`tool`/`saas`) Title/Meta, H2, UX friction & FAQ + FAQPage JSON-LD updates | free |
| `/index-push <urls>` | Single-URL or `--site <id> --from-sitemap` IndexNow push + Google inspect links | free |
| `/geo-check` | GEO hygiene, GSC `generativeAi`, AI crawlers, AI landing pages, optional `geo-probe` | free (probe optional) |
| `/funnel-audit` | GA4 channel CVR + Clarity `URL × Device` UX friction + Clarity channel behavior + cookieless tracking gaps | free |
| `/keyword-expand <siteId> [competitors]` | Long-tail expansion from rank 8–20 seeds; optional competitor gap via AgentGate | free, or ~$0.05/competitor |

## MCP tools

Available MCP tools (22 total, all free & local):
- **Workflow, Reports & Tracking (9):** `get_site_report`, `check_setup_status`, `connect_google`, `refresh_snapshots`, `open_dashboard`, `run_drop_diagnosis`, `get_page_audit_context`, `log_optimization`, `review_optimizations`
- **AI search report:** `get_geo_report` answers whether AI can read a site, whether it cites it or sends visitors, and what to change first. The same report is a card on the dashboard when one site is selected.
- **Live GSC Read-only Queries (2):** `query_gsc` (ad-hoc date range, dimensions, filters, `web`/`generativeAi`, optional two-window comparison) and `inspect_gsc_url` (single or batch up to 10 URLs with `referringUrls`, `sitemap`, and orphan-page signal)
- **Read-only Snapshot Queries (10):** `get_site_anomalies`, `get_question_gaps`, `get_cookieless_stats`, `get_top_ai_crawled_pages`, `get_genai_report`, `get_bing_ai_performance`, `get_clarity_insights`, `get_geo_hygiene`, `get_channel_conversions`, `get_drop_diagnosis`

## Commands

| Command | What it does |
|---|---|
| `npm run doctor` | Check Node version, `.env`, `sites.json`, OAuth/service account scopes, and optional integrations offline (`-- --live` adds safe read-only API checks; `-- --json` outputs JSON) |
| `npm run fetch` | Pull all configured sources, run GEO hygiene checks, append daily JSONL history, and rebuild `data/latest/` (`--from-raw`, `--force-clarity`, `--skip-hygiene`) |
| `npm run serve` | Serve the dashboard at `http://127.0.0.1:4321/dashboard/`, or the next free port (this computer only; only the dashboard and `data/latest/` are exposed) |
| `npm run indexnow-key -- --site <id>` | Generate a per-site IndexNow key and the `<key>.txt` file to upload |
| `npm run indexnow -- <urls>` | Push URLs to IndexNow (or `--site <id> --from-sitemap [--all]`) |
| `npm run competitor-gap -- <siteId> <domain> [...]` | Competitor keyword gap (needs `AGENTGATE_KEY`) |
| `npm run geo-probe -- <siteId> --prompts "q1,q2"` (or `--use-gsc-queries` [`--dry-run`]) | Unbiased multi-engine AI visibility probe & competitor cited URL report (needs `AGENTGATE_KEY`). Sends only the prompts you type; `--use-gsc-queries` is the explicit opt-in to send questions picked from your Search Console data |
| `npm run diagnose-drop -- <siteId>` | Automated traffic-drop diagnosis: cliff date, top losing pages/queries, Google URL Inspection index checks & root-cause correlation |
| `npm run mcp` | Start the local MCP server |
| `npm test` | Run the automated test suite |

## External SEO, Keyword & GEO Data via [agentgate.top](https://agentgate.top) (Optional)

This dashboard is 100% free and local-first for your own sites. When you need **external competitor or unbiased multi-engine AI visibility data** without paying $99–$299/month for SaaS SEO suites, you can call **[agentgate.top](https://agentgate.top)** pay-as-you-go with a single API key (no monthly fee, $10 min top-up, balance never expires, no charge on empty results):

| Use case | AgentGate Endpoint (`https://api.agentgate.top`) | Typical cost |
|---|---|---|
| Competitor keyword / backlink export (`npm run competitor-gap`) | `POST /v1/seo/bulk-data` | $0.03 + $0.0002 / row (~$0.05 for 100 keywords) |
| Unbiased AI recommendation visibility (`npm run geo-probe`) | `POST /v1/seo/ai-visibility` + `GET /v1/jobs/{id}` | $0.004 / answered prompt (unanswered refunded) |
| Competitor backlink intersection (link gap) | `POST /v1/seo/page-intersection` | $0.03 + $0.0002 / row |
| Live Google top-10 SERP & People Also Ask | `POST /v1/seo/serp` | $0.005 / call |
| Competitor Google Ads creatives | `POST /v1/seo/google-ads` | $0.003 / call |
| Industry benchmark vs up to 20 organic peers | `POST /v1/seo/industry-benchmark` | $0.10 / call |

Get an API key at **[https://agentgate.top](https://agentgate.top)** (full catalog: `GET https://api.agentgate.top/v1/catalog`), then set `AGENTGATE_KEY` in `.env`.

## License

MIT
