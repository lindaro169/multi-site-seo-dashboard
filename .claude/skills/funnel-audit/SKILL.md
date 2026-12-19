---
name: funnel-audit
description: Diagnose landing-page and channel conversion drop-offs using GA4 channel CVR, Clarity multi-dim UX friction (URL x Device and Channel x Source x Device), cookieless analytics, and the optional business cockpit.
---
# /funnel-audit
1. Read `data/latest/ga4.json` (channel CVR + top landing pages), `clarity.json` (`frictionPages`, `mobileScrollGaps`, `channels`), `cookieless-stats.json` (`top_landing_pages`, `ai_landing_pages`), `overview.json`, `business-cockpit.json` and `context/changelog.md`.
2. Compare channel CVR in GA4 (`organic_search` vs `ai` vs `social` vs `direct`) alongside Clarity channel behavior (`avgScrollDepth`, `avgActiveTimeSec`, `avgQuickbackPct`) to highlight high-converting channels and low-quality traffic sources.
3. Find landing pages with many sessions but weak engagement/key events, pages with Clarity UX friction (`deadClicks`, `rageClicks`, `quickbackSessionPct`, `scriptErrors`, mobile scroll drop-off), and pages present in cookieless stats but missing from GA4 (tracking gaps).
4. Respect each site's `type` (`b2b` / `b2c` / `content` / `tool` / `saas`) when inspecting page source and proposing fixes (headline, CTA, specs/trust signals, mobile layout, broken interactive elements). Log approved changes into `context/changelog.md`.
