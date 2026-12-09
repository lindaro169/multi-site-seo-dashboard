---
name: index-push
description: Submit new or updated URLs to Bing/Yandex via IndexNow and print Google Search Console inspect links.
---
# /index-push <url1> [url2 ...]
Run `npm run indexnow -- <url1> <url2> ...` (needs `indexNowKey` for the site in `sites.json`). It pushes to Bing & Yandex and prints a Google Search Console URL Inspection link for each URL; Google has no push API for normal pages, so request indexing there manually.
