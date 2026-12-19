---
name: index-push
description: Submit new, updated, or sitemap URLs to Bing/Yandex via IndexNow and print Google Search Console inspect links.
---
# /index-push <url1> [url2 ...] | --site <siteId> --from-sitemap [--all]
- Single or multiple URLs: run `npm run indexnow -- <url1> <url2> ...` (needs `indexNowKey` in `sites.json` or `INDEXNOW_KEY` in `.env`). Pushes to Bing & Yandex and prints Google Search Console URL Inspection links.
- Batch push from sitemap (useful when Bing index count lags behind sitemap count): run `npm run indexnow -- --site <siteId> --from-sitemap` (pushes only unpushed URLs in batches of 500 and tracks history in `data/history/indexnow-<siteId>.json`; pass `--all` to force re-push).
