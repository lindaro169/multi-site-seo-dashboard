---
name: weekly-patrol
description: Run a weekly multi-site SEO/GEO anomaly patrol from local JSON snapshots.
---
# /weekly-patrol
1. Read `data/latest/overview.json`, `data/latest/priority-issues.json`, `data/latest/digest.md`, and `context/changelog.md`.
2. Rank the top 5 highest-impact issues across all sites (traffic decay >30%, 4xx/5xx spikes, low-CTR top-10 pages, AI crawler drops).
3. Cross-check against `context/changelog.md` to attribute recent changes from 2-4 weeks ago.
