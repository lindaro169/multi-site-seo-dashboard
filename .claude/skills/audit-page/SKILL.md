---
name: audit-page
description: Audit a single page using 90d GSC data, question_queries, and local source code, then propose Title/Meta, H2, FAQ & FAQPage JSON-LD updates.
---
# /audit-page <url>
1. Read `data/latest/priority-issues.json` and `data/latest/question-gaps.json` filtered by the target URL.
2. Inspect the local `.astro` / `.md` source file for that page (H1/H2/H3, existing FAQ, and `FAQPage` JSON-LD).
3. Identify uncovered keywords and `question_gaps` (real GSC questions not yet answered clearly on the page).
4. Draft: 2 SEO Title+Meta options, missing H2/H3 sections, and direct-answer FAQs (first 40-60 words answer directly for Featured Snippets & GEO) + updated `FAQPage` JSON-LD.
5. After edits, append `[YYYY-MM-DD] [<url>] <summary>` to `context/changelog.md` and run `npm run indexnow -- <url>`.
