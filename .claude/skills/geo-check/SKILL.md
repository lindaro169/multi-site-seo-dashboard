---
name: geo-check
description: Audit AI search crawler activity (OAI-SearchBot, PerplexityBot, Claude-SearchBot) and sync high-value question_queries into GEO monitoring.
---
# /geo-check
1. Read `data/latest/overview.json` (`aiSearchBotHits7d`, `topAiCrawledPages`) and `data/latest/question-gaps.json`.
2. Flag high-value money pages with zero `ai_search` hits in 7 days and sync high-intent `question_queries` to `data/geo-questions.json`.
