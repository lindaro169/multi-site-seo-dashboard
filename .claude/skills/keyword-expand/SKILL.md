---
name: keyword-expand
description: 5-dimension long-tail keyword expansion with GSC 8-20 seed fission, micro_volume_high_intent preservation, and strict product vs question split.
---
# /keyword-expand
1. Read `context/product-context.md` and `data/latest/<site>-product-keywords.json` + `<site>-question-keywords.json`.
2. Pick at most **Top 20** GSC rank `8-20` seed keywords per run and expand along 5 dimensions: parameter matrix (generate -> validate -> split), 8-20 seed fission, regional/unit/`[model] compatible` aliases, competitor diff (AgentAPI `/v1/seo/bulk-data` + `/v1/scrape/web`), and buyer phrasing (Gmail/PAA/Reddit).
3. Preserve low-volume B2B spec terms (`micro_volume_high_intent: true`), deduplicate incrementally, and write strictly to separate `product-keywords.json` and `question-keywords.json`.
