# Changelog

All notable changes to `multi-site-seo-dashboard` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- The Astro `/s/t` snippet now reads variables from `cloudflare:workers`, so it works on Astro 6+ where `locals.runtime.env` was removed.
- `review_optimizations` now counts other logged optimizations as confounders, and flags several edits to the same page separately. Before, it only read `context/changelog.md`.

### Added
- Ad-hoc read-only GSC MCP tools: `query_gsc` (custom dates, dimensions, filters, `web`/`generativeAi`, and two-window comparison) and `inspect_gsc_url` (single or batch up to 10 URLs with `referringUrls`, `sitemap`, and orphan-page signal).
- Zero-extra-API anonymized query gap (`anonymizedClicks`, `anonymizedImpressions`, and shares) computed from `dailyTotals` vs `query×page` in `overview.json`, shown in site briefs and the dashboard.
- GSC Sitemaps API integration (`fetchGscSitemaps` / `summarizeGscSitemaps` -> `data/latest/gsc-sitemaps.json`) with error, warning, and stale-download alerts.
- Offline recomputation via `npm run fetch -- --from-raw` (rebuilds `data/latest/` from `data/raw/` without online API calls) and 3-retry exponential backoff with `429 Retry-After` support in `fetchJson`.
- AI search status (GEO / AEO) per site: can AI read the site, does it cite it or send visitors, and the top actions. Shown as a dashboard card when one site is selected and returned by the new `get_geo_report` MCP tool. Sources that are not connected are labelled as such, not as zero.
- Data source bar on the dashboard: filter cards by Google Search, GA4, cookieless, Bing, Clarity or AI crawlers. Sources that are not connected open setup steps with a copyable AI prompt (replaces the note under Sites Overview), and sources with errors show how many sites are affected. The choice is kept in `?source=`.
- One-click site brief: pick a site on the dashboard and copy its full situation plus every optimization task, merged by page and sorted by priority, as one AI prompt. Pages changed recently (from `log_optimization`) are listed as "leave alone" instead of tasks.
- GA4 snapshots now include average session duration and `conversions28d` (event, count, source, landing page, time on site). New `keyword-trends.json` holds rising and falling queries and the main queries of converting landing pages.
- Cookieless conversion paths include `seconds_to_event`, the time from arrival to event (needs a collector redeploy).
- Bing Search Performance card: indexed pages, clicks, impressions, crawl errors and inbound links per site.

### Changed
- AI prompts and `get_site_report` now ask the AI to compare each page's queries with its text, say where and how to add missing ones, work on one page at a time, and not invent features.
- `get_page_audit_context` returns logged optimizations for the page and whether it is still under observation.
- Optimization reviews warn when either the before or after period has fewer than 100 impressions (previously both), and the dashboard shows review warnings in the selected language.
- Suspicious traffic alerts are explained in plain English or Chinese instead of raw network names.
- `get_site_report` returns a finished report with a prioritized task list instead of raw rows. Pass `include_raw: true` for the raw rows and `lang: "zh"` for Chinese.
- Keyword Opportunities now groups queries by page: one row and one "Ask AI" button per page, expandable to its queries, plus a button that hands the top 5 pages to AI in one prompt.
- GA4 channel comparison can switch between 7 and 28 days (default 28).
- Without `sites.json`, `npm run fetch` and MCP `refresh_snapshots` now ask you to connect Google instead of producing an `example.com` snapshot.
- The dashboard explains what each unconfigured source adds, with a copyable AI prompt; `doctor` now lists Clarity when it is not configured.

### Added
- **Zero-terminal MCP workflow & friendly AI action prompts** (`src/mcp-server.mjs`, `dashboard/index.html`, `README.md`, `docs/SETUP.md`):
  - Fixed `mcp-server.mjs` path resolution to always anchor to the repository root (`import.meta.url`) instead of `process.cwd()`, preventing empty results when launched by Claude Desktop from `/` or `$HOME`.
  - Added 7 free local MCP workflow tools alongside the 10 existing read-only query tools: `get_site_report` (one-shot GSC + GA4 + cookieless + zero-click/decay/vanished + AI funnel + auto-opens pre-filtered dashboard), `check_setup_status`, `connect_google` (opens browser OAuth & creates `sites.json`), `refresh_snapshots`, `open_dashboard` (serves `127.0.0.1`, supports `?site=<domain>` deep-linking & opens browser), `run_drop_diagnosis`, and `get_page_audit_context`.
  - Updated Top 5 Priority Actions copy buttons on the dashboard to copy plain-language AI prompts (works in Claude Desktop MCP as well as Claude Code / Cursor) instead of raw CLI commands.
- **Data accuracy, vanished/decay keyword detection, unified AI & GEO funnel, and cookieless full-channel breakdown** (`src/lib/google.mjs`, `src/lib/gsc-rules.mjs`, `src/lib/gsc-daily.mjs`, `src/fetch-all.mjs`, `collector/src/index.js`, `collector/src/lib.js`, `dashboard/index.html`):
  - Switched GA4 conversion rate to official `sessionKeyEventRate` (session-weighted across channels and sites) so multi-event sessions never show `>100%` CVR.
  - Aligned site-level GSC 90d totals with daily (`dimensions: ['date']`) aggregates, added calendar-accurate `7d` / `28d` WoW/MoM deltas with missing-day zero-filling, surfaced snapshot freshness and per-source error/stale-cache badges instead of masking errors as `0`.
  - Fixed `decay_90d` to capture vanished queries/pages (present in previous 90d, 0 in current 90d), sorted by lost clicks descending, added dedicated Decay & Vanished table, and wired `detectDropPoint()` cliff alerts into Top 5 Priority Actions (deduplicated per page with honest clipboard copy feedback).
  - Added Unified AI & GEO Funnel card combining Cloudflare AI crawlers (`ai_search`, `ai_training`, `topAiCrawledPages`), GSC Generative AI, optional Bing AI CSV, GA4 AI referrals + per-assistant breakdown, cookieless AI visitors/landing pages, and GEO hygiene.
  - Extended cookieless `/api/stats` and dashboard to report full traffic channels (`sources`: search, direct, social, referral, AI incl. `kimi`, UTM), `top_referrers`, and `top_countries`.
  - Upgraded Sites Overview with sticky Domain column, accessible sortable column headers (`commandfor`/`--sort` with click fallback), and global site filtering on Business Cockpit.
- **Interactive GSC Performance 90-day trend chart & dashboard UX overhaul** (`src/lib/gsc-daily.mjs`, `dashboard/index.html`):
  - `npm run fetch` now pulls daily GSC Clicks / Impressions / CTR / Avg Position via `fetchGscDaily()` into `data/latest/gsc-daily.json` with `context/changelog.md` edit markers.
  - Zero-dependency SVG performance chart (`7d` / `28d` / `90d`, toggleable Clicks / Impressions / CTR / inverted Avg Position, hover crosshair tooltip).
  - Global site filter bar, 4-card KPI summary, Top 5 Priority Actions with one-click command copy, automatic hiding of unconfigured `N/A` overview columns, site-grouped tables across all multi-row cards, explicit `English | 中文` toggle, and localized channel badges with attribution tooltips.
- **`npm run doctor` self-check CLI** (`src/doctor.mjs`, `src/lib/doctor.mjs`): offline config & format validation (Node >= 20.12, `.env`, `sites.json`, Google OAuth/service account scopes, GA4 `G-` / `properties/` mistake detection, Cloudflare/Bing/Clarity/IndexNow/Collector pairing) plus optional `--live` read-only API connectivity probes (skips Clarity quota & paid AgentGate endpoints) and `--json` output.
- **First-run checklist & troubleshooting guide** ([`docs/SETUP.md`](docs/SETUP.md)): staged onboarding (5-minute core setup → optional free sources → cookieless collector → optional paid probes) and common error resolution table.
- **GitHub Actions CI & Release workflows**:
  - `.github/workflows/ci.yml`: automated test matrix across **Ubuntu, Windows, and macOS** on **Node.js 20.12, 22, and 24**, including `npm test` and `npm run doctor -- --json` smoke checks.
  - `.github/workflows/release.yml`: tag-triggered (`v*.*.*`) verification and GitHub Release creation with release notes extracted from `CHANGELOG.md`.

### Fixed
- **Windows & Node 20.12 compatibility**:
  - Switched `npm test` from shell glob `node --test test/*.test.mjs` to `node --test` so it runs cleanly under Windows `cmd.exe` and PowerShell as well as POSIX shells.
  - Replaced `cmd /c start` browser launch on Windows with PowerShell `Start-Process` reading the OAuth URL from an environment variable, avoiding `&` and `%` escaping corruption on long Google OAuth URLs.
  - Fixed Windows path handling in `isMainModule()` across all CLI entrypoints and `fileURLToPath()` in `test/geo-probe.test.mjs`.
  - Handled Windows CRLF line endings in `test/no-secrets.test.mjs` and skipped POSIX-only `chmod 0600/0700` mode-bit assertions on Windows.

## [1.4.0] - 2026-12-22

### Added
- **Zero-config Google sign-in** (`npm run login` / `npm run logout`): built-in Desktop OAuth 2.0 + PKCE loopback flow with automatic `sites.json` generation from Search Console & GA4 web streams (#6, #9).
- **Automated traffic-drop diagnosis** (`npm run diagnose-drop`): cliff-date detection, top losing pages/queries, live Google URL Inspection API checks, and correlation with `context/changelog.md` & GSC Generative AI (#2).
- **GSC Generative AI (`scope: "generativeAi"`), GA4 channel conversion rates, Microsoft Clarity multi-dim UX with daily quota cache, Bing Webmaster & optional Bing AI Performance CSV import, GEO hygiene audit, and daily JSONL history trends** (#1, #3).
- **Cookieless Analytics Collector (`collector/`)**: Cloudflare Worker + D1 with SPA route tracking, `seoProbe()` conversion events & same-day conversion paths, direct `POST /collect` mode for Shopify/WordPress/static sites, Vercel/Next.js/Astro/Pages `/s/t` proxy snippets, and datacenter fake-traffic alerts (#2, #5).
- **Per-site IndexNow key management** (`npm run indexnow-key`) with reachability pre-check before pushing (#8).
- **AgentGate pay-as-you-go external probes** (`npm run competitor-gap`, `npm run geo-probe`) with explicit opt-in (`--prompts` or `--use-gsc-queries`) (#1, #4, #7).
- **Hardened local dashboard server** (`npm run serve`): loopback-only (`127.0.0.1`), strict allowlist (`dashboard/` and `data/latest/`), Host header check, and automatic port fallback `4321`–`4330` (#11, #12).
- **Secret-leakage guardrail test** (`test/no-secrets.test.mjs`) scanning all git-tracked files (#10).

### Fixed
- **Cloudflare AI crawler aggregation**: separate queries for bots, 4xx/5xx errors, and AI-crawled pages; count only 2xx hits; include user-triggered AI crawlers (`ChatGPT-User`, `Perplexity-User`, `Claude-User`); propagate GraphQL/zone errors instead of returning 0 (#13).
