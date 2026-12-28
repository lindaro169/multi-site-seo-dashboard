import { toPagePath } from './site-brief.mjs';

export const QUESTION_REGEX =
  /^(who|what|where|when|why|how|can|could|does|do|is|are|should|will|which|much|many)\b|\?$/i;

export const COMMERCIAL_COMPARE_REGEX =
  /\b(vs|versus|alternative|alternatives|cost|price|pricing|worth it|pros and cons)\b/i;

export const SITE_TYPES = ['b2b', 'b2c', 'content', 'tool', 'saas', 'general'];

export const HIGH_INTENT_REGEX_BY_TYPE = {
  b2b: /\b(supplier|manufacturer|factory|wholesale|oem|odm|moq|bulk|custom|compatible|replacement|price|quote|certified|ce|ul|iso|\d+(mm|cm|inch|in|kw|btu|ml|oz|kg|lb|gsm|v|w))\b/i,
  b2c: /\b(buy|price|cost|discount|coupon|deal|best|review|reviews|size|shipping|shop|store|online|gift|compare|vs|authentic|warranty)\b/i,
  tool: /\b(free|online|calculator|converter|generator|checker|tester|tool|template|download|formatter|viewer|editor|no signup|api)\b/i,
  saas: /\b(pricing|price|cost|alternative|alternatives|vs|versus|comparison|demo|free trial|enterprise|integration|api|review|best|software|platform)\b/i,
  content: /\b(guide|tutorial|how to|explained|examples|checklist|template|vs|versus|best|top|review|2025|2026|comparison|meaning|difference)\b/i,
  general: /\b(price|pricing|cost|buy|best|review|vs|versus|alternative|free|guide|quote|supplier|tool)\b/i,
};

export function normalizeSiteType(type) {
  const t = String(type || '').trim().toLowerCase();
  return SITE_TYPES.includes(t) ? t : 'general';
}

export function highIntentRegexForType(type) {
  return HIGH_INTENT_REGEX_BY_TYPE[normalizeSiteType(type)] || HIGH_INTENT_REGEX_BY_TYPE.general;
}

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

export function classifyOpportunities(currentRows, previousRows = [], brandTerms = [], { siteType = 'general' } = {}) {
  const normalizedType = normalizeSiteType(siteType);
  const highIntentRe = highIntentRegexForType(normalizedType);

  const prevMap = new Map();
  for (const r of previousRows) {
    prevMap.set(`${r.page || ''}||${(r.query || '').toLowerCase()}`, r);
  }
  const seenPrevKeys = new Set();

  const buckets = {
    striking_distance_8_20: [],
    edge_7_20_zero_click: [],
    high_imp_low_ctr: [],
    decay_90d: [],
    micro_volume_high_intent: [],
  };

  let totalClicks = 0;
  let totalImpressions = 0;
  let weightedPosSum = 0;
  let brandClicks = 0;
  let brandImpressions = 0;
  const pageStats = new Map();

  for (const r of currentRows) {
    const q = (r.query || '').trim();
    const imp = r.impressions || 0;
    const clicks = r.clicks || 0;
    const ctr = r.ctr || 0;
    const pos = r.position || 99;
    const page = r.page || '';

    totalClicks += clicks;
    totalImpressions += imp;
    weightedPosSum += pos * imp;
    if (page && imp > 0) {
      const ps = pageStats.get(page) || { page, clicks: 0, impressions: 0 };
      ps.clicks += clicks;
      ps.impressions += imp;
      pageStats.set(page, ps);
    }

    if (!q) continue;
    const pairKey = `${page}||${q.toLowerCase()}`;
    seenPrevKeys.add(pairKey);

    if (isBrandQuery(q, brandTerms)) {
      brandClicks += clicks;
      brandImpressions += imp;
      continue;
    }

    const prev = prevMap.get(pairKey);
    const prevClicks = prev ? (prev.clicks || 0) : null;
    const prevImpressions = prev ? (prev.impressions || 0) : null;
    const prevPosition = prev && typeof prev.position === 'number' ? Number(prev.position.toFixed(2)) : null;
    const impDelta = prev ? imp - prevImpressions : null;
    const clickDelta = prev ? clicks - prevClicks : null;
    const positionDelta = prevPosition !== null ? Number((pos - prevPosition).toFixed(2)) : null;

    const item = {
      query: q,
      page,
      impressions: imp,
      clicks,
      ctr: Number(ctr.toFixed(4)),
      position: Number(pos.toFixed(2)),
      prevClicks,
      prevImpressions,
      prevPosition,
      impDelta,
      clickDelta,
      positionDelta,
      vanished: false,
      isHighIntentSpec: highIntentRe.test(q),
    };

    if (pos >= 8 && pos <= 20 && imp >= 5) buckets.striking_distance_8_20.push(item);
    if (pos >= 7 && pos <= 20 && imp >= 100 && (clicks <= 1 || ctr < 0.01)) {
      buckets.edge_7_20_zero_click.push(item);
    }
    if (pos <= 10 && imp >= 50 && ctr < 0.025) buckets.high_imp_low_ctr.push(item);
    if (prev && (prevClicks >= 5 || prevImpressions >= 50)) {
      const clickDrop = prevClicks > 0 ? (prevClicks - clicks) / prevClicks : 0;
      const impDrop = prevImpressions > 0 ? (prevImpressions - imp) / prevImpressions : 0;
      if (clickDrop >= 0.3 || impDrop >= 0.35) buckets.decay_90d.push(item);
    }
    if (imp >= 3 && imp <= 100 && item.isHighIntentSpec) buckets.micro_volume_high_intent.push(item);
  }

  // 补扫上一周期有流量、本周期完全消失（0 曝光/未出现）的高价值词和页
  for (const [pairKey, prev] of prevMap.entries()) {
    if (seenPrevKeys.has(pairKey)) continue;
    const q = (prev.query || '').trim();
    if (!q || isBrandQuery(q, brandTerms)) continue;
    const prevClicks = prev.clicks || 0;
    const prevImpressions = prev.impressions || 0;
    if (prevClicks < 3 && prevImpressions < 50) continue;
    const prevPosition = typeof prev.position === 'number' ? Number(prev.position.toFixed(2)) : null;
    buckets.decay_90d.push({
      query: q,
      page: prev.page || '',
      impressions: 0,
      clicks: 0,
      ctr: 0,
      position: null,
      prevClicks,
      prevImpressions,
      prevPosition,
      impDelta: -prevImpressions,
      clickDelta: -prevClicks,
      positionDelta: null,
      vanished: true,
      isHighIntentSpec: highIntentRe.test(q),
    });
  }

  for (const k of Object.keys(buckets)) {
    if (k === 'decay_90d') {
      // 衰减/消失词按损失点击数（负值越大越前）优先排序，其次按损失曝光数
      buckets[k].sort((a, b) =>
        (a.clickDelta ?? 0) - (b.clickDelta ?? 0)
        || (a.impDelta ?? 0) - (b.impDelta ?? 0)
        || (b.prevImpressions || 0) - (a.prevImpressions || 0)
      );
    } else {
      buckets[k].sort((a, b) => b.impressions - a.impressions);
    }
  }

  const corePages = [...pageStats.values()]
    .filter((p) => p.clicks >= 20 || (totalClicks > 0 && p.clicks / totalClicks >= 0.1))
    .sort((a, b) => b.clicks - a.clicks)
    .slice(0, 20);

  const summary = {
    siteType: normalizedType,
    totalClicks,
    totalImpressions,
    avgPosition: totalImpressions > 0 ? Number((weightedPosSum / totalImpressions).toFixed(2)) : null,
    indexedPagesWithImpressions: pageStats.size,
    brandClicks,
    brandImpressions,
    nonBrandClicks: totalClicks - brandClicks,
    nonBrandImpressions: totalImpressions - brandImpressions,
    brandImpressionShare: totalImpressions > 0 ? Number((brandImpressions / totalImpressions).toFixed(4)) : 0,
    corePages,
  };

  return {
    summary,
    buckets,
    top20Seeds8to20: buckets.striking_distance_8_20.slice(0, 20),
    questionQueries: extractQuestionQueries(currentRows),
  };
}

/**
 * 按搜索词汇总两个周期，找出上升、下降的词；另给出指定页面（通常是有转化的落地页）的主要搜索词。
 */
export function summarizeKeywordTrends(currentRows, previousRows = [], brandTerms = [], { pages = [], limit = 20 } = {}) {
  const byQuery = (rows) => {
    const map = new Map();
    for (const r of rows) {
      const query = (r.query || '').trim();
      if (!query || isBrandQuery(query, brandTerms)) continue;
      const key = query.toLowerCase();
      const acc = map.get(key) || { query, clicks: 0, impressions: 0, posSum: 0, page: '', pageImp: -1 };
      const imp = r.impressions || 0;
      acc.clicks += r.clicks || 0;
      acc.impressions += imp;
      acc.posSum += (r.position || 0) * imp;
      if (imp > acc.pageImp) Object.assign(acc, { page: r.page || '', pageImp: imp });
      map.set(key, acc);
    }
    return map;
  };
  const avgPos = (x) => (x && x.impressions > 0 ? Number((x.posSum / x.impressions).toFixed(1)) : null);
  const cur = byQuery(currentRows);
  const prev = byQuery(previousRows);
  const rising = [];
  const falling = [];
  // 没有上一周期数据时无从比较，不能把所有词都算成新词
  for (const key of previousRows.length ? new Set([...cur.keys(), ...prev.keys()]) : []) {
    const c = cur.get(key);
    const p = prev.get(key);
    const item = {
      query: (c || p).query,
      page: (c || p).page,
      clicks: c?.clicks || 0,
      prevClicks: p?.clicks || 0,
      impressions: c?.impressions || 0,
      prevImpressions: p?.impressions || 0,
      position: avgPos(c),
      prevPosition: avgPos(p),
    };
    const clickDelta = item.clicks - item.prevClicks;
    const impDelta = item.impressions - item.prevImpressions;
    const posGain = c && p ? item.prevPosition - item.position : 0;
    const isUp = clickDelta > 0 || (clickDelta === 0 && ((impDelta >= 20 && item.impressions >= item.prevImpressions * 1.3) || (posGain >= 2 && item.impressions >= 20)));
    const isDown = clickDelta < 0 || (clickDelta === 0 && ((impDelta <= -20 && item.impressions <= item.prevImpressions * 0.7) || (posGain <= -2 && item.prevImpressions >= 20)));
    if (isUp && !isDown) rising.push({ ...item, isNew: !p });
    else if (isDown && !isUp) falling.push({ ...item, vanished: !c });
  }
  const gain = (x) => (x.clicks - x.prevClicks) * 1000 + (x.impressions - x.prevImpressions);
  rising.sort((a, b) => gain(b) - gain(a));
  falling.sort((a, b) => gain(a) - gain(b));

  const pageQueries = {};
  for (const path of new Set(pages.map(toPagePath))) {
    const rows = currentRows
      .filter((r) => r.query && toPagePath(r.page) === path)
      .sort((a, b) => (b.clicks || 0) - (a.clicks || 0) || (b.impressions || 0) - (a.impressions || 0))
      .slice(0, 5)
      .map((r) => ({ query: r.query, clicks: r.clicks || 0, impressions: r.impressions || 0, position: Number((r.position || 0).toFixed(1)) }));
    if (rows.length) pageQueries[path] = rows;
  }
  return {
    hasPrevious: previousRows.length > 0,
    risingCount: rising.length,
    fallingCount: falling.length,
    rising: rising.slice(0, limit),
    falling: falling.slice(0, limit),
    pageQueries,
  };
}

/**
 * 结合 GSC 常规数据与 scope=generativeAi 数据，算出站点及页面级的 AI 曝光占比、AI 点击占比与高展低点异常。
 */
export function analyzeGenerativeAi({ current = null, previous = null, overallRows = [] } = {}) {
  if (!current || !current.available) {
    return {
      available: false,
      reason: current?.reason || 'not_configured',
      totals: { clicks: 0, impressions: 0, ctr: 0 },
      overallTotals: { clicks: 0, impressions: 0 },
      aiImpressionShare: null,
      aiClickShare: null,
      impDelta: null,
      clickDelta: null,
      topPages: [],
      highImpLowCtrPages: [],
      byDate: [],
    };
  }

  const overallByPage = new Map();
  let overallClicks = 0;
  let overallImpressions = 0;
  for (const r of overallRows) {
    const page = r.page || '';
    const clicks = r.clicks || 0;
    const imp = r.impressions || 0;
    overallClicks += clicks;
    overallImpressions += imp;
    if (!page) continue;
    const prev = overallByPage.get(page) || { clicks: 0, impressions: 0 };
    prev.clicks += clicks;
    prev.impressions += imp;
    overallByPage.set(page, prev);
  }

  const pages = (current.pages || []).map((p) => {
    const ov = overallByPage.get(p.page) || { clicks: 0, impressions: 0 };
    return {
      page: p.page,
      aiClicks: p.clicks,
      aiImpressions: p.impressions,
      aiCtr: p.ctr,
      overallClicks: ov.clicks,
      overallImpressions: ov.impressions,
      aiImpressionShare: ov.impressions > 0 ? Number(Math.min(1, p.impressions / ov.impressions).toFixed(4)) : null,
      aiClickShare: ov.clicks > 0 ? Number(Math.min(1, p.clicks / ov.clicks).toFixed(4)) : null,
    };
  }).sort((a, b) => b.aiImpressions - a.aiImpressions);

  const highImpLowCtrPages = pages.filter((p) => p.aiImpressions >= 50 && p.aiCtr < 0.02);

  const aiClicks = current.totals?.clicks || 0;
  const aiImpressions = current.totals?.impressions || 0;
  const prevAvailable = Boolean(previous && previous.available);

  return {
    available: true,
    startDate: current.startDate,
    endDate: current.endDate,
    totals: { clicks: aiClicks, impressions: aiImpressions, ctr: current.totals?.ctr || 0 },
    overallTotals: { clicks: overallClicks, impressions: overallImpressions },
    aiImpressionShare: overallImpressions > 0 ? Number(Math.min(1, aiImpressions / overallImpressions).toFixed(4)) : null,
    aiClickShare: overallClicks > 0 ? Number(Math.min(1, aiClicks / overallClicks).toFixed(4)) : null,
    impDelta: prevAvailable ? aiImpressions - (previous.totals?.impressions || 0) : null,
    clickDelta: prevAvailable ? aiClicks - (previous.totals?.clicks || 0) : null,
    topPages: pages.slice(0, 30),
    highImpLowCtrPages: highImpLowCtrPages.slice(0, 20),
    byDate: current.byDate || [],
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
