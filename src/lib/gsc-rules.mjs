export const QUESTION_REGEX =
  /^(who|what|where|when|why|how|can|could|does|do|is|are|should|will|which|much|many)\b|\?$/i;

export const COMMERCIAL_COMPARE_REGEX =
  /\b(vs|versus|alternative|alternatives|cost|price|pricing|worth it|pros and cons)\b/i;

export const HIGH_INTENT_SPEC_REGEX =
  /\b(supplier|manufacturer|factory|wholesale|oem|odm|moq|bulk|custom|compatible|replacement|price|quote|certified|ce|ul|iso|\d+(mm|cm|inch|in|kw|btu|ml|oz|kg|lb|gsm|v|w))\b/i;

export function isBrandQuery(query, brandTerms = []) {
  const q = String(query || '').toLowerCase();
  return brandTerms.some((t) => t && q.includes(t.toLowerCase()));
}

export function extractQuestionQueries(rows, { minImpressions = 5 } = {}) {
  const byQuery = new Map();
  for (const r of rows) {
    const q = (r.query || '').trim();
    if (!q || (r.impressions || 0) < minImpressions) continue;
    const isQuestion = QUESTION_REGEX.test(q);
    const isCompare = COMMERCIAL_COMPARE_REGEX.test(q);
    if (!isQuestion && !isCompare) continue;

    const key = q.toLowerCase();
    const prev = byQuery.get(key);
    if (!prev || r.impressions > prev.impressions) {
      byQuery.set(key, {
        query: q,
        page: r.page || '',
        type: isQuestion ? 'question' : 'comparison',
        impressions: r.impressions || 0,
        clicks: r.clicks || 0,
        ctr: Number((r.ctr || 0).toFixed(4)),
        position: Number((r.position || 0).toFixed(2)),
      });
    }
  }
  return [...byQuery.values()].sort((a, b) => b.impressions - a.impressions);
}

export function classifyOpportunities(currentRows, previousRows = [], brandTerms = []) {
  const prevMap = new Map();
  for (const r of previousRows) {
    prevMap.set(`${r.page || ''}||${(r.query || '').toLowerCase()}`, r);
  }

  const buckets = {
    striking_distance_8_20: [],
    high_imp_low_ctr: [],
    decay_90d: [],
    micro_volume_high_intent: [],
  };

  for (const r of currentRows) {
    const q = (r.query || '').trim();
    if (!q || isBrandQuery(q, brandTerms)) continue;
    const imp = r.impressions || 0;
    const clicks = r.clicks || 0;
    const ctr = r.ctr || 0;
    const pos = r.position || 99;
    const prev = prevMap.get(`${r.page || ''}||${q.toLowerCase()}`);
    const impDelta = prev ? imp - (prev.impressions || 0) : null;
    const clickDelta = prev ? clicks - (prev.clicks || 0) : null;

    const item = {
      query: q,
      page: r.page || '',
      impressions: imp,
      clicks,
      ctr: Number(ctr.toFixed(4)),
      position: Number(pos.toFixed(2)),
      impDelta,
      clickDelta,
      isHighIntentSpec: HIGH_INTENT_SPEC_REGEX.test(q),
    };

    if (pos >= 8 && pos <= 20 && imp >= 5) buckets.striking_distance_8_20.push(item);
    if (pos <= 10 && imp >= 50 && ctr < 0.025) buckets.high_imp_low_ctr.push(item);
    if (prev && (prev.clicks >= 5 || prev.impressions >= 50)) {
      const clickDrop = prev.clicks > 0 ? (prev.clicks - clicks) / prev.clicks : 0;
      const impDrop = prev.impressions > 0 ? (prev.impressions - imp) / prev.impressions : 0;
      if (clickDrop >= 0.3 || impDrop >= 0.35) buckets.decay_90d.push(item);
    }
    if (imp >= 3 && imp <= 100 && item.isHighIntentSpec) buckets.micro_volume_high_intent.push(item);
  }

  for (const k of Object.keys(buckets)) {
    buckets[k].sort((a, b) => b.impressions - a.impressions);
  }

  return {
    buckets,
    top20Seeds8to20: buckets.striking_distance_8_20.slice(0, 20),
    questionQueries: extractQuestionQueries(currentRows),
  };
}

export function mergeSnowballKeywords(existing = [], incoming = [], category = 'product') {
  const map = new Map();
  for (const item of existing) {
    if (item?.query) map.set(item.query.toLowerCase(), item);
  }
  const now = new Date().toISOString().slice(0, 10);
  let added = 0;
  for (const item of incoming) {
    const key = (item?.query || '').trim().toLowerCase();
    if (!key) continue;
    if (!map.has(key)) {
      map.set(key, { ...item, category, firstSeen: now, lastSeen: now });
      added++;
    } else {
      const old = map.get(key);
      map.set(key, { ...old, ...item, firstSeen: old.firstSeen || now, lastSeen: now });
    }
  }
  return { items: [...map.values()], added };
}
