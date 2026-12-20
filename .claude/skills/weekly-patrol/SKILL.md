---
name: weekly-patrol
description: Run a weekly multi-site SEO/GEO anomaly patrol from local JSON snapshots (GSC incl. generativeAi, GA4 channel CVR, Clarity UX, Bing index, GEO hygiene, Cloudflare AI crawlers, cookieless analytics).
---
# /weekly-patrol
1. Run `npm run fetch` first if `data/latest/overview.json` is older than 1 day.
2. Read `data/latest/overview.json`, `priority-issues.json`, `digest.md`, `ga4.json`, `gsc-genai.json`, `clarity.json`, `bing.json`, `bing-ai.json`, `geo-hygiene.json`, `history-trends.json`, `cookieless-stats.json` (if present) and `context/changelog.md`.
3. Rank the top 5 highest-impact issues across all sites:
   - Rank 7–20 high-impression near-zero-click pages (`edge_7_20_zero_click`),
   - Traffic decay >30% (`decay_90d`) or Bing index drop ≥20% (`bing_index_drop`) — for any site with severe traffic decay, run `npm run diagnose-drop -- <siteId>` to pinpoint the exact cliff date, top losing pages/queries, and live Google URL Inspection index verdicts,
   - 4xx/5xx spikes, GEO hygiene failures (`robots.txt` blocking AI bots, missing `/llms.txt` or `Organization+sameAs`),
   - Clarity UX friction pages (`rageClicks`, `deadClicks`, high `quickbackSessionPct`, `scriptErrors`, mobile scroll gaps),
   - High-AI-impression low-CTR pages (`genai_high_imp_low_ctr`) and any `fakeTrafficAlerts`,
   - Bing AI citation drops ≥30% week over week (`bing_ai_citation_drop`) and grounding queries where the site gets <20% of citations (`bing_ai_low_citation_share`). This is an optional manual import: skip it silently when `bing-ai.json` is empty, and only when a site's entry is `stale` (export older than 14 days) mention once that it can be re-exported into `data/raw/<siteId>-bing-ai*.csv`.
4. If `datacenter_share` is 25% or more, list the networks from the `datacenter_traffic` alert and suggest a Cloudflare WAF rule (challenge or block by ASN) for the worst ones.
5. Compare GA4 channel conversion rates (`channels`: `organic_search` vs `ai` vs `social` vs `direct`) and cross-check GSC clicks against cookieless UV and GA4 sessions to spot fake traffic or broken tracking.
6. Cross-check against `context/changelog.md`: mark pages changed within the last 14 days as "observing" (avoid immediate repeat edits) and evaluate before/after impact for changes made 2–4 weeks ago using `history-trends.json`.
