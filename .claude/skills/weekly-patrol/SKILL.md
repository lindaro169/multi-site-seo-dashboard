---
name: weekly-patrol
description: Run a weekly multi-site SEO/GEO anomaly patrol from local JSON snapshots (GSC, GA4, Cloudflare AI crawlers, cookieless analytics).
---
# /weekly-patrol
1. Run `npm run fetch` first if `data/latest/overview.json` is older than 1 day.
2. Read `data/latest/overview.json`, `priority-issues.json`, `digest.md`, `cookieless-stats.json` (if present), `ga4.json` (if present) and `context/changelog.md`.
3. Rank the top 5 highest-impact issues across all sites: traffic decay >30%, 4xx/5xx spikes, low-CTR top-10 pages, AI crawler drops, and any `fakeTrafficAlerts`.
4. If `datacenter_share` is 25% or more, list the networks from the `datacenter_traffic` alert and suggest a Cloudflare WAF rule (challenge or block by ASN) for the worst ones.
5. Compare GSC clicks with cookieless UV and GA4 sessions: a large gap usually means fake traffic (UV high, clicks flat) or broken tracking (GA4 near zero while cookieless UV is normal).
6. Cross-check against `context/changelog.md` to attribute changes made 2-4 weeks ago.
