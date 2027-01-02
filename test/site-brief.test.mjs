import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildSiteBrief, describeFakeTraffic, toPagePath } from '../src/lib/site-brief.mjs';
import { summarizeKeywordTrends } from '../src/lib/gsc-rules.mjs';

const kw = (page, query, issueType, extra = {}) => ({
  siteId: 'a', domain: 'a.com', page: `https://a.com${page}`, query, issueType, impressions: 100, clicks: 1, position: 9, ...extra,
});
const base = () => ({
  overview: [{
    siteId: 'a', domain: 'a.com', gscStatus: 'api:9_rows', gscDataSource: 'api', gscClicks90d: 1200, gscImpressions90d: 30000, avgPosition: 14.2,
    gscClicks28d: 400, gscClicksDeltaPct28d: 0.25, ga4Status: 'ok', bingStatus: 'not_configured', cfBotsStatus: 'not_configured', clarityStatus: 'not_configured',
  }],
  issues: [], questions: [], bing: [], hygiene: [], optimizations: null, cookieless: null,
  ga4: [{
    domain: 'a.com',
    last28d: {
      sessions: 300, avgSessionSec: 83, engagementRate: 0.5, keyEvents: 4, conversionRate: 0.0133,
      channels: [{ channel: 'organic_search', sessions: 200, avgSessionSec: 120, engagementRate: 0.6, keyEvents: 3 }],
      landingPages: [
        { page: '/blog', sessions: 60, engagementRate: 0.5, keyEvents: 0, avgSessionSec: 40 },
        { page: '(not set)', sessions: 60, engagementRate: 0.5, keyEvents: 0 },
      ],
    },
    conversions28d: [
      { event: 'generate_lead', count: 3, page: '/quote', source: 'google', channel: 'organic_search', avgSessionSec: 185 },
      { event: 'generate_lead', count: 1, page: '/', source: 'chatgpt.com', channel: 'ai', avgSessionSec: null },
    ],
  }],
  trends: [{
    domain: 'a.com', hasPrevious: true, risingCount: 1, fallingCount: 0, falling: [],
    rising: [{ query: 'paper tube', clicks: 9, prevClicks: 2, impressions: 90, prevImpressions: 30, position: 6.1, prevPosition: 11 }],
    pageQueries: { '/quote': [{ query: 'paper tube quote', clicks: 5, impressions: 80, position: 4 }] },
  }],
});

test('整站报告：写出转化来源、停留时长、推断的搜索词和关键词升降', () => {
  const b = buildSiteBrief(base(), 'A.com', 'zh');
  assert.match(b.situation, /generate_lead × 3：来自 google（自然搜索），落地页 \/quote，这类访问平均停留 3 分 5 秒/);
  assert.match(b.situation, /落地页 \/，这类访问平均停留 未知/);
  assert.match(b.situation, /只能当推断：\n {2}- \/quote：“paper tube quote”/);
  assert.match(b.situation, /上升（1 个）\n {2}- “paper tube”：点击 2 → 9/);
  assert.match(b.situation, /- 下降：没有明显变化/);
  assert.match(b.situation, /Bing 未接入或没有数据/);
  assert.equal(b.headline[0], '近 28 天 4 次转化，主要来自自然搜索');
  assert.ok(b.markdown.startsWith(b.situation) && b.markdown.includes(b.plan));
});

test('优化任务：同一页面合并，有转化的页面靠前，近期改过的不再列入', () => {
  const data = base();
  data.issues = [
    kw('/low', 'q1', 'striking_distance_8_20'),
    kw('/quote/', 'q2', 'striking_distance_8_20'),
    ...Array.from({ length: 7 }, (_, i) => kw('/quote', `ctr ${i}`, 'high_imp_low_ctr')),
    kw('/changed', 'q3', 'decay_90d', { prevClicks: 9, prevImpressions: 90 }),
  ];
  data.optimizations = { items: [{ domain: 'a.com', page: 'https://a.com/changed', status: 'observing', date: '2026-12-28', action: '改标题', dataReadyDate: '2027-01-28' }] };
  const b = buildSiteBrief(data, 'a.com', 'zh');
  assert.deepEqual(b.tasks.map((x) => x.page), ['/quote', '/blog', '/low']);
  assert.deepEqual(b.tasks[0].problems, ['striking_distance_8_20', 'high_imp_low_ctr']);
  assert.equal(b.tasks[0].conversions28d, 3);
  assert.match(b.plan, /另有 2 个词/);
  assert.match(b.plan, /\/changed：2026-12-28 改过（改标题），2027-01-28 后再看效果/);
  assert.doesNotMatch(b.plan, /q3/);
});

test('同页重复的词只写一次，同类建议只写一次；整体在涨时局部回落不排第一', () => {
  const data = base();
  data.issues = [
    { domain: 'a.com', issueType: 'traffic_drop_cliff', dropDate: '2026-11-27', preAvgClicks: 2.7, postAvgClicks: 2.2 },
    kw('/x', 'dup', 'edge_7_20_zero_click'), kw('/x', 'dup', 'high_imp_low_ctr'), kw('/y', 'other', 'high_imp_low_ctr'),
  ];
  const b = buildSiteBrief(data, 'a.com', 'zh');
  assert.equal(b.plan.match(/“dup”/g).length, 1);
  assert.match(b.plan, /点击率低（词同上）/);
  assert.equal(b.plan.match(/重写 Title 和描述/g).length, 1);
  assert.equal(b.tasks[0].page, '/x');
  data.overview[0].gscClicksDeltaPct28d = -0.3;
  assert.deepEqual(buildSiteBrief(data, 'a.com', 'zh').tasks[0].problems, ['traffic_drop_cliff']);
});

test('没有转化：有流量才提示检查关键事件；拉取失败时不当成没有转化', () => {
  const data = base();
  data.ga4[0].conversions28d = [];
  assert.equal(buildSiteBrief(data, 'a.com', 'zh').tasks[0].problems[0], 'no_conversions');
  data.ga4[0].last28d.sessions = 5;
  assert.equal(buildSiteBrief(data, 'a.com', 'zh').taskCount, 0);
  data.ga4[0].last28d.sessions = 0;
  const empty = buildSiteBrief(data, 'a.com', 'zh');
  assert.deepEqual(empty.tasks[0].problems, ['ga4_empty']);
  assert.doesNotMatch(empty.headline.join(), /次转化/);
  data.ga4[0].last28d.sessions = 5;
  data.ga4[0].conversions28d = null;
  const b = buildSiteBrief(data, 'a.com', 'zh');
  assert.match(b.situation, /还没有转化明细/);
  assert.equal(b.taskCount, 0);
});

test('旧快照或只有总览时不报错；没有这个站返回 null；英文版不混入中文', () => {
  const only = { overview: base().overview };
  assert.match(buildSiteBrief(only, 'a.com', 'zh').situation, /还没有升降数据/);
  assert.equal(buildSiteBrief(only, 'b.com', 'zh'), null);
  const data = base();
  data.issues = [kw('/x', 'q', 'edge_7_20_zero_click'), kw('/y', 'q', 'decay_90d', { prevClicks: 5, prevImpressions: 50, vanished: true })];
  assert.doesNotMatch(buildSiteBrief(data, 'a.com', 'en').markdown, /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/);
});

test('site-brief.mjs 会被浏览器直接加载，不能 import 其他文件', () => {
  assert.doesNotMatch(fs.readFileSync(new URL('../src/lib/site-brief.mjs', import.meta.url), 'utf8'), /^import /m);
  assert.equal(toPagePath('https://a.com/x/?a=1#b'), '/x');
  assert.equal(toPagePath('https://a.com/'), '/');
});

test('关键词升降：跨页面合并，排除品牌词；没有上一周期时不判断', () => {
  const row = (query, clicks, impressions, position, page = 'https://a.com/p') => ({ query, clicks, impressions, position, page });
  const cur = [row('up', 5, 50, 5), row('up', 1, 50, 7, 'https://a.com/other'), row('fresh', 0, 40, 9), row('same', 1, 30, 5), row('acme', 9, 90, 1)];
  const prev = [row('up', 1, 60, 8), row('same', 1, 30, 5), row('gone', 3, 30, 6), row('acme', 1, 9, 1)];
  const r = summarizeKeywordTrends(cur, prev, ['acme'], { pages: ['/p/'] });
  assert.deepEqual(r.rising.map((x) => [x.query, x.clicks, x.position, x.isNew]), [['up', 6, 6, false], ['fresh', 0, 9, true]]);
  assert.deepEqual(r.falling.map((x) => [x.query, x.vanished]), [['gone', true]]);
  assert.equal(r.pageQueries['/p'][0].query, 'acme');
  assert.deepEqual(summarizeKeywordTrends(cur, []).rising, []);
});

test('免 Cookie：跨几小时的触发时间按小时写；可疑流量写成中文说明', () => {
  const data = base();
  data.cookieless = { days: 7, sites: [{
    site_id: 'a', pv: 50, uv: 20, ai_visitors: 0, sources: [{ source: 'search', visitors: 4 }], events: [{ name: 'rfq_submit', count: 1, visitors: 1 }],
    conversion_paths: [{ event: 'rfq_submit', landing_source: 'search', pages: ['/p', '/contact'], seconds_to_event: 32184 }],
  }] };
  const alert = { type: 'datacenter_traffic', share: 0.288, message: '29% of views come from cloud' };
  data.issues = [{ domain: 'a.com', issueType: 'fake_traffic:datacenter_traffic', ...alert }];
  const b = buildSiteBrief(data, 'a.com', 'zh');
  assert.match(b.situation, /rfq_submit：来自 自然搜索，路径 \/p → \/contact，当天首次进站后 8 小时 56 分触发/);
  assert.match(b.plan, /29% 的浏览来自云服务器机房/);
  assert.equal(describeFakeTraffic({ type: 'new_type', message: 'raw' }, 'zh'), 'raw');
});

test('一键复制的要求：对照正文找漏掉的词、一次一页、不编造功能、样本少不下结论', () => {
  const zh = buildSiteBrief(base(), 'a.com', 'zh').markdown;
  for (const re of [/一次只做一页/, /一次都没提到/, /不用重复加/, /没有的功能/, /不到 100 次/, /先给我看/]) assert.match(zh, re);
  const en = buildSiteBrief(base(), 'a.com', 'en').markdown;
  for (const re of [/one page at a time/, /never appears/, /Do not invent features/, /fewer than 100 impressions/, /Show me first/]) assert.match(en, re);
});

test('整站报告：展示匿名长尾词差额与 GSC Sitemaps 巡检告警（中英文均正常）', () => {
  const data = base();
  data.overview[0].anonymizedClicks = 360;
  data.overview[0].anonymizedImpressions = 9000;
  data.overview[0].anonymizedClickShare = 0.3;
  data.overview[0].anonymizedImpressionShare = 0.3;
  data.overview[0].gscSitemapCount = 1;
  data.overview[0].gscSitemapSubmitted = 120;
  data.overview[0].gscSitemapIndexed = 100;
  data.overview[0].gscSitemapErrors = 2;
  data.issues = [{ domain: 'a.com', issueType: 'gsc_sitemap_error', message: 'GSC Sitemaps reported 2 error(s)' }];

  const zh = buildSiteBrief(data, 'a.com', 'zh');
  assert.match(zh.situation, /匿名长尾词差额（近 90 天）：点击 360（占 30\.0%），曝光 9,000（占 30\.0%）/);
  assert.match(zh.situation, /GSC Sitemap：已提交 1 个，网址 120，已收录 100，2 个错误/);
  assert.equal(zh.tasks[0].problems[0], 'gsc_sitemap_error');

  const en = buildSiteBrief(data, 'a.com', 'en');
  assert.match(en.situation, /Anonymized query gap \(last 90 days\): 360 clicks \(30\.0%\), 9,000 impressions \(30\.0%\)/);
  assert.match(en.situation, /GSC sitemaps: 1 submitted, 120 URLs, 100 indexed, 2 error\(s\)/);
  assert.doesNotMatch(en.markdown, /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/);
});
