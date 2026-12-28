---
name: audit-page
description: Audit a single page using 90d GSC (incl. generativeAi), Clarity UX friction, question_queries, site type, and local source code, then propose Title/Meta, H2, FAQ & JSON-LD updates.
---
# /audit-page <url>
1. Read `sites.json` (get `type`: `b2b` / `b2c` / `content` / `tool` / `saas`, default `general`), `data/latest/priority-issues.json`, `data/latest/question-gaps.json`, `data/latest/gsc-genai.json`, `data/latest/clarity.json` (filtered by target URL), and `context/changelog.md`.
2. Check if the URL was edited within the last 14 days in `context/changelog.md` or `data/latest/optimizations.json` (`status: observing`), or flagged as `isCorePage: true`. If edited recently, say it is still under observation (until `dataReadyDate` for logged optimizations) and do not propose another rewrite yet.
3. Inspect the local source file for that page and record current baseline first (approximate word count, Title, Meta, H1/H2/H3, existing FAQ, JSON-LD) so edits do not accidentally strip ranking content or structured data.
4. Compare every GSC query for the page with its text and list the ones whose meaning never appears (different wordings of the same thing count as one). For those that fit naturally, say where to add them and write the sentence; skip unrelated ones. Never invent features, specs or facts the page does not have. Also review `question_gaps`, Google AI (`generativeAi`) low-CTR signals, and Clarity UX friction (`deadClicks`, `rageClicks`, `quickbackSessionPct`, mobile vs desktop `scrollDepth`).
5. Apply site-type-specific layout and content guidance instead of one-size-fits-all:
   - `b2b`: ensure key specs, MOQ, certifications, lead time and RFQ CTA are visible without burying trust signals; put technical/selection FAQs below.
   - `b2c` / `tool` / `saas`: keep above-the-fold focused on the core purchase/use action while preserving detailed explanations, comparisons and FAQs below the fold.
   - `content`: answer the core query immediately above the fold, include clear TOC, dated update info (`dateModified`), structured comparisons and sources.
6. Draft: 2 SEO Title+Meta options, missing H2/H3 sections, and direct-answer FAQs (first 40-60 words answer directly for Featured Snippets & GEO) + updated `FAQPage` JSON-LD.
7. After approved edits, append `[YYYY-MM-DD] [<url>] <summary>` to `context/changelog.md` and run `npm run indexnow -- <url>`.
