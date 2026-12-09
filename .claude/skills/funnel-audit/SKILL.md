---
name: funnel-audit
description: Diagnose landing-page to inquiry/checkout drop-offs using GA4, cookieless analytics, Clarity and the optional read-only business cockpit.
---
# /funnel-audit
1. Read `data/latest/ga4.json` (sessions, engagement rate and key events per landing page), `cookieless-stats.json` (top landing pages), `overview.json`, `business-cockpit.json` and `context/changelog.md`.
2. Find landing pages with many sessions but low engagement rate or zero key events, and pages that get traffic in cookieless stats but are missing from GA4 (tracking gaps).
3. For each, inspect the page source and propose concrete fixes (headline, CTA position, form length, load issues). Log approved changes into `context/changelog.md`.
