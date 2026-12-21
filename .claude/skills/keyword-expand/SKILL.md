---
name: keyword-expand
description: Expand long-tail keywords for one site from its GSC rank 8-20 seeds, competitor keyword gaps (AgentGate) and real buyer phrasing, then save product and question keywords separately.
---
# /keyword-expand <siteId> [competitor domains...]

Goal: find long-tail keywords this site can realistically win, to plan new pages and FAQ sections.

1. Read `context/product-context.md` (what the site sells, specs, MOQ, markets) and `data/latest/<siteId>-product-keywords.json` + `<siteId>-question-keywords.json`. If `product-context.md` is missing, ask the user for it before expanding.
2. Seeds: take at most the **Top 20** entries with `position` 8-20 from `data/latest/<siteId>-product-keywords.json`.
3. Competitor gap (optional, costs money): if the user named competitor domains and `AGENTGATE_KEY` is set in `.env`, tell the user the cost (about $0.05 per competitor, up to 5) and on confirmation run
   `npm run competitor-gap -- <siteId> <competitor1.com> [competitor2.com ...]`.
   Read `data/latest/<siteId>-competitor-gap.json`: keywords competitors rank for and this site has zero GSC impressions for. Items ranked by several competitors come first.
4. Expand along 5 dimensions, using only facts from `product-context.md`:
   - parameter matrix: material/process × size/spec × use case × certification/MOQ
   - seed fission: modifiers around each 8-20 seed
   - aliases: regional names, units (mm/inch), `[model] compatible`
   - competitor gap: relevant items from step 3, dropping off-topic ones
   - buyer phrasing: only real wording the user pasted (inquiry emails, Google "People also ask", community posts). Do not invent quotes.
5. Mark low-volume B2B spec terms with `micro_volume_high_intent: true` and keep them. Deduplicate against existing files.
6. Write product keywords to `<siteId>-product-keywords.json` and question keywords (who/what/how/why/can/is..., or vs/price/alternative) to `<siteId>-question-keywords.json`, with `source` set to `seed`, `matrix`, `alias`, `competitor_gap` or `buyer_phrasing`.
7. Report: how many new keywords per source, the 10 most promising, and which existing page or new page each should target.
