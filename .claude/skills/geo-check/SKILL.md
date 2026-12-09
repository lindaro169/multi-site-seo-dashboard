---
name: geo-check
description: Audit AI search visibility: AI crawler activity (OAI-SearchBot, PerplexityBot, Claude-SearchBot), real visitors referred by AI assistants, and high-value question queries.
---
# /geo-check
1. Read `data/latest/overview.json` (`aiSearchBotHits7d`, `topAiCrawledPages`, `aiReferralVisitors7d`), `cookieless-stats.json` (`ai_sources` per site) and `question-gaps.json`.
2. Flag high-value money pages with zero `ai_search` crawler hits in 7 days.
3. Report which AI assistants actually send visitors (ChatGPT, Perplexity, Claude, Gemini, Copilot...) and which landing pages they land on.
4. Sync high-intent `question_queries` into `data/geo-questions.json` as the list of questions to answer directly on the page (first 40-60 words give the answer).
