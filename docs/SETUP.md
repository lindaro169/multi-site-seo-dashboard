# First-Run Setup Checklist & Troubleshooting

You do **not** need to configure every data source on day one. Every integration is optional — anything not configured shows as `N/A` without breaking `npm run fetch` or the dashboard.

Follow the stages below in order and run `npm run doctor` after each stage.

---

## Stage 0 — Minimum working dashboard (5 minutes, zero API keys)

Gets you **Search Console (90d + Generative AI)**, **GA4 channel conversions**, **GEO hygiene**, and the **local dashboard**.

> **Using Claude Desktop / Cursor / Claude Code via MCP?** After cloning the repo, you can skip the CLI commands below: register `node /ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs` in your MCP config, then tell your AI: *"Check my setup, connect Google Search Console & GA4, fetch data, and open the dashboard."* The AI will call `check_setup_status`, `connect_google`, `refresh_snapshots`, and `open_dashboard` for you automatically.

- [ ] **1. Check Node.js >= 20.12.0**
  ```bash
  node -v
  ```
- [ ] **2. Clone and create `.env`**
  - macOS / Linux:
    ```bash
    git clone https://github.com/lindaro169/multi-site-seo-dashboard.git
    cd multi-site-seo-dashboard
    cp .env.example .env
    ```
  - Windows (PowerShell):
    ```powershell
    git clone https://github.com/lindaro169/multi-site-seo-dashboard.git
    cd multi-site-seo-dashboard
    Copy-Item .env.example .env
    ```
- [ ] **3. Sign in with Google (read-only)**
  ```bash
  npm run login
  ```
  - Keep **both** checkboxes ticked (Search Console read-only + Google Analytics read-only).
  - If `sites.json` does not exist, `npm run login` creates it automatically from your Search Console sites and matches GA4 properties by domain.
  - Optional: edit `sites.json` to add `"type"` (`b2b` | `b2c` | `content` | `tool` | `saas`) and `"brandTerms"`.
- [ ] **4. Run the self-check**
  ```bash
  npm run doctor
  npm run doctor -- --live
  ```
  Confirm there are zero `[FAIL]` items.
- [ ] **5. Fetch your first snapshot & open the dashboard**
  ```bash
  npm run fetch
  npm run serve
  ```
  Open the `http://127.0.0.1:<port>/dashboard/` URL printed in the terminal.

---

## Stage 1 — Optional free sources (add one by one)

### Cloudflare AI Crawler Monitor
- [ ] In Cloudflare Dashboard → **My Profile → API Tokens → Create Token** → grant **Zone → Analytics → Read** (for the zones you want to monitor).
- [ ] Put the token in `.env` as `CLOUDFLARE_API_TOKEN=...`.
- [ ] For each site, copy the 32-character **Zone ID** (Cloudflare site Overview → right sidebar → API section) into `cfZoneId` in `sites.json`.
- [ ] Verify with `npm run doctor -- --live`.

### Bing Webmaster & IndexNow
- [ ] In Bing Webmaster Tools → **Settings → API access → API Key**, copy your key into `BING_WEBMASTER_API_KEY` in `.env` (or per-site `bingApiKeyEnv` in `sites.json`).
- [ ] Verify your site domain in Bing Webmaster Tools; if Bing uses `https://www.example.com/` instead of `https://example.com/`, set `bingSiteUrl` in `sites.json`.
- [ ] For IndexNow pushing:
  ```bash
  npm run indexnow-key -- --site <siteId>
  ```
  Upload `data/indexnow/<siteId>/<key>.txt` to your site web root so `https://<domain>/<key>.txt` returns the exact key string.
- [ ] Verify with `npm run doctor -- --live`.

### Microsoft Clarity (per-site token)
- [ ] In Microsoft Clarity → select project → **Settings → Data Export → Generate new API token**.
- [ ] Put each project's token in `.env` (e.g. `CLARITY_TOKEN_SITE_1=...`) and set `"clarityTokenEnv": "CLARITY_TOKEN_SITE_1"` in `sites.json`.
- [ ] Verify with `npm run doctor` (note: `--live` intentionally skips Clarity so none of your 10 requests/day quota is spent).

---

## Stage 2 — Optional Cookieless Analytics Collector (Cloudflare Worker + D1)

Skip this stage until you want cookieless PV/UV, AI assistant referral tracking, fake-traffic alerts, and `seoProbe()` conversion paths.

- [ ] **1. Create the D1 database and update `collector/wrangler.jsonc`**
  ```bash
  cd collector
  npx wrangler d1 create seo-dashboard-analytics
  ```
  Copy the returned `database_id` into `collector/wrangler.jsonc` (replace `REPLACE_WITH_YOUR_D1_DATABASE_ID`).
- [ ] **2. Apply all D1 migrations (`0001`–`0003`)**
  ```bash
  npx wrangler d1 migrations apply seo-dashboard-analytics --remote
  ```
- [ ] **3. Set Worker secrets & deploy**
  ```bash
  # macOS / Linux (for Windows PowerShell, generate 64 hex chars with [System.Convert]::ToHexString(...) or node -e)
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  npx wrangler secret put INGEST_SECRET
  npx wrangler secret put HASH_SECRET
  npx wrangler secret put STATS_TOKEN
  npx wrangler deploy
  ```
- [ ] **4. Connect the dashboard**
  In root `.env`, set:
  - `ANALYTICS_STATS_URL=https://<your-worker>.workers.dev`
  - `ANALYTICS_STATS_TOKEN=<exact value of STATS_TOKEN>`
  Verify with `npm run doctor -- --live`.
- [ ] **5. Install the tracking snippet on each site**
  - **First-party proxy `/s/t` (Cloudflare Pages / Astro Workers / Vercel / Next.js):** copy the matching handler from `snippets/`, configure `SITE_ID`, `SITE_DOMAIN`, `COLLECTOR_URL`, `COLLECTOR_INGEST_SECRET`, and paste `snippets/tracker.html` before `</body>`.
  - **Direct browser `POST /collect` (Shopify / WordPress / Webflow / static HTML):** set `ALLOWED_ORIGINS` on the collector Worker (e.g. `"main-site=https://example.com"`), then paste `snippets/tracker-direct.html` before `</body>`.

---

## Stage 3 — Optional paid external probes (AgentGate)

Only needed for `npm run competitor-gap` and `npm run geo-probe`:

- [ ] Get an API key at [agentgate.top](https://agentgate.top) and set `AGENTGATE_KEY=...` in `.env`.
- [ ] Preview prompts before spending anything:
  ```bash
  npm run geo-probe -- <siteId> --prompts "best <your product> for <use case>" --dry-run
  ```

---

## Common Errors & Troubleshooting

| Symptom / Error | Likely Cause | Fix |
|---|---|---|
| `TypeError: process.loadEnvFile is not a function` | Node.js is older than `20.12.0` | Upgrade to Node `20.12+`, `22 LTS`, or `24 LTS`, then re-run `npm run doctor`. |
| Google shows *"Google hasn't verified this app"* during `npm run login` | OAuth app is pending Google verification (or you use your own unverified OAuth client) | On the consent screen click **Advanced → Go to agentgate (unsafe)** if you trust this repo, or create your own Desktop OAuth client in Google Cloud and set `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET`. |
| Browser does not open automatically on `npm run login` (Windows / WSL / SSH) | Headless shell or restricted launcher | Copy the full `https://accounts.google.com/o/oauth2/v2/auth?...` URL printed in the terminal and open it in your browser manually. |
| `Google did not return a refresh token` | App was previously authorized without revoking | Open https://myaccount.google.com/permissions, remove the app, then run `npm run login` again. |
| `Google authorization is missing, expired or revoked` / `invalid_grant` | Token revoked, password changed, or test-mode 7-day expiry | Run `npm run login` again. |
| GSC works but GA4 shows `N/A` (or vice versa) | One of the two permission checkboxes was unticked, or `ga4PropertyId` is blank/wrong | Run `npm run doctor` to see which scope or field is missing; re-run `npm run login` with both boxes checked. |
| GA4 returns `HTTP 400` or `HTTP 403` | `ga4PropertyId` was set to `G-XXXXXXXX` (Measurement ID) or `properties/123456`, or account lacks Viewer access | In GA4 go to **Admin → Property details** and copy the **numeric Property ID only** (e.g. `123456789`). `npm run doctor` catches `G-` and `properties/` mistakes automatically. |
| GSC returns `HTTP 403` or 0 rows | `gscSiteUrl` does not match the exact property type in Search Console (`sc-domain:example.com` vs `https://www.example.com/`) | Match the exact property string shown by `npm run login` or Search Console. Remember GSC has a ~3-day data delay. |
| `gscGenAiStatus` shows `before_2026-05-18` or empty | Google's `scope: "generativeAi"` starts at `2026-05-18` or the site has no AI Overview impressions yet | Normal for earlier date ranges or sites without AI impressions. |
| `Cloudflare zone not found: check cfZoneId and the token permissions` | Wrong Zone ID (e.g. used Account ID) or token lacks `Zone → Analytics → Read` | Copy the 32-char Zone ID from the site Overview sidebar and verify the token scope includes that zone. |
| `Clarity 10/day quota reached` (`quota_429`) | Clarity Data Export API allows 10 calls/project/day | Avoid passing `--force-clarity` repeatedly; normal `npm run fetch` caches today's response under `data/history/clarity/` and uses 0 quota on repeat runs. Quota resets daily. |
| `Bing HTTP 403` / `InvalidApiKey` | Site not verified under that Bing account, or `bingSiteUrl` trailing slash / `www.` mismatch | Check the exact site URL in Bing Webmaster Tools and set `bingSiteUrl` in `sites.json`. |
| `IndexNow key file is not reachable` | `<key>.txt` not uploaded to site root, or CDN returns HTML/404/whitespace mismatch | Confirm `curl https://<domain>/<key>.txt` returns the exact key text with HTTP 200 (or pass `--skip-check` only if you know why). |
| Collector `/api/stats` returns `HTTP 401` or `500` | `ANALYTICS_STATS_TOKEN` ≠ Worker `STATS_TOKEN`, or D1 migration `0003_custom_events.sql` was not applied | Re-run `npx wrangler d1 migrations apply seo-dashboard-analytics --remote` and ensure `.env`'s `ANALYTICS_STATS_TOKEN` matches `wrangler secret put STATS_TOKEN`. |
| Collector `POST /collect` returns `HTTP 403` | Direct mode is disabled by default until `ALLOWED_ORIGINS` is set | Set `ALLOWED_ORIGINS` (e.g. `"main-site=https://example.com"`) on the collector Worker and redeploy. |
| Own visits are not showing up in cookieless stats | Preview/localhost domains are ignored by design, or `?internal=1` was set earlier | Test on the production domain, and visit `?internal=0` to re-enable counting for your browser if needed. |
| `npm run serve` says port is in use or `localhost` fails | Port 4321 occupied or `localhost` resolves to IPv6 `::1` | `npm run serve` automatically tries `4321`–`4330`; always open the `http://127.0.0.1:<port>/dashboard/` URL it prints. |
| Windows PowerShell drops flags after `--` | PowerShell parses `--` differently in older versions | Quote flag values or call Node directly, e.g. `node src/doctor.mjs --live` or `npm run geo-probe -- main-site --prompts "q1,q2" --dry-run`. |
