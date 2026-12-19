import test from 'node:test';
import assert from 'node:assert/strict';
import {
  correlateDropCauses, detectDropPoint, findRecentChangelogEntries, rankLosers,
} from '../src/diagnose-drop.mjs';
import { fetchGscDaily, fetchGscRows, inspectGscUrl } from '../src/lib/google.mjs';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

test('detectDropPoint：从每日点击序列中准确找到断崖下跌拐点日', () => {
  const daily = [];
  for (let i = 0; i < 30; i++) {
    const d = new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10);
    // 11 月 16 日（index=15）开始从每天 100 点击掉到 30 点击
    daily.push({ date: d, clicks: i < 15 ? 100 : 30, impressions: i < 15 ? 2000 : 800 });
  }
  const info = detectDropPoint(daily);
  assert.equal(info.detected, true);
  assert.equal(info.dropDate, '2026-11-16');
  assert.equal(info.preAvgClicks, 100);
  assert.equal(info.postAvgClicks, 30);
  assert.equal(info.clickDropPct, 0.7);
});

test('rankLosers：按点击跌幅排序并算出平均排名变化', () => {
  const pre = [
    { page: 'https://example.com/a', query: 'q1', clicks: 80, impressions: 1000, position: 4 },
    { page: 'https://example.com/b', query: 'q2', clicks: 20, impressions: 400, position: 8 },
  ];
  const post = [
    { page: 'https://example.com/a', query: 'q1', clicks: 10, impressions: 300, position: 15 },
    { page: 'https://example.com/b', query: 'q2', clicks: 25, impressions: 450, position: 7 },
  ];
  const losingPages = rankLosers(pre, post, { keyField: 'page' });
  assert.equal(losingPages.length, 1);
  assert.equal(losingPages[0].page, 'https://example.com/a');
  assert.equal(losingPages[0].clickDelta, -70);
  assert.equal(losingPages[0].posDelta, 11);
});

test('correlateDropCauses：综合 URL Inspection 异常、14 天内 changelog 改版与 AI 截流归因', () => {
  const changelog = `
# Site Optimization Changelog
- [2026-11-10] [https://example.com/a] trimmed product description
- [2026-09-01] [https://example.com/old] unrelated older edit
`;
  const recent = findRecentChangelogEntries(changelog, '2026-11-16');
  assert.equal(recent.length, 1);
  assert.equal(recent[0].date, '2026-11-10');

  const res = correlateDropCauses({
    dropInfo: { dropDate: '2026-11-16', clickDropPct: 0.6, impDropPct: 0.05 },
    topLosingPages: [{ page: 'https://example.com/a', posDelta: 10 }],
    inspections: [
      { url: 'https://example.com/a', verdict: 'NEUTRAL', coverageState: 'Excluded by noindex tag', robotsTxtState: 'ALLOWED', pageFetchState: 'SUCCESSFUL', canonicalMismatch: false },
    ],
    changelogEntries: recent,
    genAiSite: { highImpLowCtrPages: [{ page: 'https://example.com/a', aiImpressions: 500, aiClicks: 2, aiCtr: 0.004 }] },
  });
  const types = res.likelyCauses.map((c) => c.type);
  assert.ok(types.includes('indexing_or_technical'));
  assert.ok(types.includes('recent_site_change'));
  assert.ok(types.includes('ctr_or_ai_cannibalization'));
  assert.ok(res.nextSteps.length >= 2);
});

test('GSC URL Inspection API、每日趋势与扩展 searchType（webMultimodal）', async () => {
  const inspectRes = await inspectGscUrl({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    inspectionUrl: 'https://example.com/a',
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect');
      assert.deepEqual(JSON.parse(init.body), {
        inspectionUrl: 'https://example.com/a',
        siteUrl: 'sc-domain:example.com',
        languageCode: 'en-US',
      });
      return json({
        inspectionResult: {
          indexStatusResult: {
            verdict: 'PASS',
            coverageState: 'Submitted and indexed',
            robotsTxtState: 'ALLOWED',
            indexingState: 'INDEXING_ALLOWED',
            pageFetchState: 'SUCCESSFUL',
            googleCanonical: 'https://example.com/b',
            userCanonical: 'https://example.com/a',
          },
        },
      });
    },
  });
  assert.equal(inspectRes.verdict, 'PASS');
  assert.equal(inspectRes.canonicalMismatch, true);

  let seenBody;
  const rows = await fetchGscRows({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    startDate: '2026-10-01',
    endDate: '2026-12-01',
    searchType: 'webMultimodal',
    fetchImpl: async (_u, init) => {
      seenBody = JSON.parse(init.body);
      return json({ rows: [{ keys: ['dog collar', 'https://example.com/p'], clicks: 3, impressions: 80, ctr: 0.0375 }] });
    },
  });
  assert.equal(seenBody.type, 'webMultimodal');
  assert.equal(rows[0].position, null);

  const daily = await fetchGscDaily({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    startDate: '2026-11-01',
    endDate: '2026-11-02',
    fetchImpl: async () => json({ rows: [{ keys: ['2026-11-02'], clicks: 5, impressions: 50, ctr: 0.1, position: 7.2 }, { keys: ['2026-11-01'], clicks: 9, impressions: 90, ctr: 0.1, position: 6.1 }] }),
  });
  assert.deepEqual(daily.map((d) => d.date), ['2026-11-01', '2026-11-02']);
});
