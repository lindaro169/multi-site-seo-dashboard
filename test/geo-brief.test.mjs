import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGeoBrief } from '../src/lib/geo-brief.mjs';

const data = {
  overview: [{ siteId: 'demo', domain: 'demo.com', aiSearchBotHits7d: null, bingAiCitations: null }],
  hygiene: [{ domain: 'demo.com', checks: { aiBotsAllowed: true, blockedAiBots: [], llmsTxtOk: false, hasOrganizationSchema: true, sameAsCount: 0, sitemapOk: true } }],
  genAi: [{ domain: 'demo.com', available: true, startDate: '2026-09-28', endDate: '2026-12-26', totals: { impressions: 6000, clicks: 38 }, highImpLowCtrPages: [{ page: 'https://demo.com/tool', aiImpressions: 5000, aiClicks: 25 }] }],
  questions: [
    { domain: 'demo.com', page: 'https://demo.com/tool', query: 'how thick is 800 gsm', impressions: 14 },
    { domain: 'demo.com', page: 'https://demo.com/guide', query: 'what is gsm', impressions: 9 },
  ],
  cookieless: null,
};

test('未接入的数据源写成未接入，不写成 0', () => {
  const brief = buildGeoBrief(data, 'demo.com', 'zh');
  assert.match(brief.markdown, /AI 爬虫记录：未接入/);
  assert.match(brief.markdown, /Bing AI 引用：未接入/);
  assert.match(brief.markdown, /AI 来访统计：未接入/);
  assert.doesNotMatch(brief.markdown, /访客 0/);
});

test('同一页面只建议一次，基础信息缺项排在页面之后', () => {
  const { actions } = buildGeoBrief(data, 'demo.com', 'en');
  assert.deepEqual(actions.map((a) => a.page), ['/tool', '/guide', null]);
  assert.match(actions[0].prompt, /Do not invent/);
});

test('拦了 AI 爬虫时排第一；观察期页面跳过；未知站点返回 null', () => {
  const brief = buildGeoBrief({
    ...data,
    hygiene: [{ domain: 'demo.com', checks: { aiBotsAllowed: false, blockedAiBots: ['GPTBot'], llmsTxtOk: true } }],
    optimizations: { items: [{ domain: 'demo.com', page: 'https://demo.com/tool', status: 'observing' }] },
  }, 'demo.com', 'en');
  assert.match(brief.actions[0].how, /GPTBot/);
  assert.ok(!brief.actions.some((a) => a.page === '/tool'));
  assert.equal(buildGeoBrief(data, 'other.com'), null);
});
