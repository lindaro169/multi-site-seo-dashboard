import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeGenerativeAi, classifyOpportunities, highIntentRegexForType, normalizeSiteType,
} from '../src/lib/gsc-rules.mjs';

test('siteType 归一化与分站型高意图词匹配', () => {
  assert.equal(normalizeSiteType('B2B'), 'b2b');
  assert.equal(normalizeSiteType('unknown'), 'general');
  assert.equal(highIntentRegexForType('b2b').test('custom silicone moq 500'), true);
  assert.equal(highIntentRegexForType('tool').test('free json formatter online'), true);
  assert.equal(highIntentRegexForType('b2b').test('free json formatter online'), false);
  assert.equal(highIntentRegexForType('content').test('nextjs vs astro comparison 2026'), true);
});

test('classifyOpportunities：识别 7-20 高展零点击、Core 页、加权均排名与品牌词占比', () => {
  const current = [
    { query: 'mybrand login', page: 'https://example.com/', clicks: 50, impressions: 100, ctr: 0.5, position: 1 },
    { query: 'free csv converter online', page: 'https://example.com/csv', clicks: 0, impressions: 240, ctr: 0, position: 11.4 },
    { query: 'how to convert csv to json', page: 'https://example.com/csv', clicks: 2, impressions: 40, ctr: 0.05, position: 14 },
  ];
  const res = classifyOpportunities(current, [], ['mybrand'], { siteType: 'tool' });
  assert.equal(res.summary.siteType, 'tool');
  assert.equal(res.summary.indexedPagesWithImpressions, 2);
  assert.equal(res.summary.brandImpressions, 100);
  assert.equal(res.summary.corePages[0].page, 'https://example.com/');
  assert.equal(res.buckets.edge_7_20_zero_click.length, 1);
  assert.equal(res.buckets.edge_7_20_zero_click[0].query, 'free csv converter online');
  assert.equal(res.buckets.edge_7_20_zero_click[0].isHighIntentSpec, true);
  assert.equal(res.questionQueries.length, 1);
});

test('analyzeGenerativeAi：计算页面级 AI 展示占比、高展低点异常与环比差值', () => {
  const analysis = analyzeGenerativeAi({
    current: {
      available: true,
      startDate: '2026-09-01',
      endDate: '2026-11-30',
      totals: { clicks: 10, impressions: 500, ctr: 0.02 },
      pages: [
        { page: 'https://example.com/a', clicks: 1, impressions: 300, ctr: 0.0033 },
        { page: 'https://example.com/b', clicks: 9, impressions: 200, ctr: 0.045 },
      ],
      byDate: [],
    },
    previous: { available: true, totals: { clicks: 6, impressions: 300, ctr: 0.02 } },
    overallRows: [
      { query: 'q1', page: 'https://example.com/a', clicks: 20, impressions: 1000, ctr: 0.02, position: 8 },
      { query: 'q2', page: 'https://example.com/b', clicks: 30, impressions: 1000, ctr: 0.03, position: 6 },
    ],
  });
  assert.equal(analysis.available, true);
  assert.equal(analysis.aiImpressionShare, 0.25);
  assert.equal(analysis.aiClickShare, 0.2);
  assert.equal(analysis.impDelta, 200);
  assert.equal(analysis.clickDelta, 4);
  assert.equal(analysis.highImpLowCtrPages.length, 1);
  assert.equal(analysis.highImpLowCtrPages[0].page, 'https://example.com/a');
});
