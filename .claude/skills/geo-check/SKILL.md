---
name: geo-check
description: Audit AI search visibility across GSC generativeAi, AI crawler activity, GEO infrastructure hygiene, real visitors referred by AI assistants, and optional clean-context AI visibility probes.
---
# /geo-check
1. Read `data/latest/overview.json`, `gsc-genai.json`, `geo-hygiene.json`, `bing.json`, `bing-ai.json`, `cookieless-stats.json` (`ai_sources` and `ai_landing_pages`), and `question-gaps.json`.
2. Report GEO infrastructure hygiene issues first: blocked AI crawlers in `robots.txt`, missing `/llms.txt`, missing `Organization` + `sameAs` JSON-LD, or Bing index drops (`bingIndexDropAlert`).
3. Summarize Google Generative AI (`scope=generativeAi`) performance: site AI impression share, top AI-cited pages, and `highImpLowCtrPages`.
   Then summarize Bing AI Performance (Copilot / Bing AI answers) from `bing-ai.json`: total citations and 7-day change, top grounding queries vs top cited pages, intent/topic mix, `lowShareQueries` (competitors win most citations — strengthen those answers), `concentrationRisk`, and `questionQueries`. Compare Bing's cited pages with GSC's top AI pages: pages cited by one engine but not the other are the first cross-engine opportunities. Note that citations are not clicks.
4. Flag high-value money pages with zero `ai_search` crawler hits in 7 days, and list which AI assistants actually send visitors and which `ai_landing_pages` they land on.
5. Sync high-intent `question_queries` into `data/geo-questions.json` as questions to answer directly on the page (first 40-60 words give the answer).
6. Optional paid clean-context probe (requires `AGENTGATE_KEY`, $0.004/answered prompt): preview with `npm run geo-probe -- <siteId> --use-gsc-queries --dry-run` (or pass your own `--prompts "q1,q2"`), confirm the prompts, cost and that the questions will be sent to AgentGate with the user, then run the same command without `--dry-run` to measure unbiased brand/domain citation rates and extract competitor `topCitedUrls`.
