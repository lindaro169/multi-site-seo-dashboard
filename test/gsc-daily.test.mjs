import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGscDailyReport, extractChangelogMarkers, normalizeDailyRows,
  sliceCalendarWindow, summarizeDailySeries, summarizePeriodComparison,
} from '../src/lib/gsc-daily.mjs';

test('normalizeDailyRows：按日期升序去重并清洗异常行', () => {
  const rows = normalizeDailyRows([
    { date: '2026-12-03', clicks: 5, impressions: 100, ctr: 0.05, position: 12.345 },
    { date: 'bad-date', clicks: 99, impressions: 99 },
    { date: '2026-12-01', clicks: 2, impressions: 50, position: 18 },
    { date: '2026-12-03', clicks: 6, impressions: 120, position: 10.5 },
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].date, '2026-12-01');
  assert.equal(rows[0].ctr, 0.04);
  assert.equal(rows[1].date, '2026-12-03');
  assert.equal(rows[1].clicks, 6);
  assert.equal(rows[1].position, 10.5);
});

test('buildGscDailyReport：多站按日聚合加权均排名并提取区间内 changelog 标记', () => {
  const report = buildGscDailyReport({
    sitesData: [
      {
        siteId: 'a',
        domain: 'a.example',
        days: [
          { date: '2026-12-01', clicks: 10, impressions: 100, position: 10 },
          { date: '2026-12-02', clicks: 20, impressions: 200, position: 8 },
        ],
      },
      {
        siteId: 'b',
        domain: 'b.example',
        days: [
          { date: '2026-12-02', clicks: 5, impressions: 50, position: 20 },
          { date: '2026-12-03', clicks: 8, impressions: 80, position: 15 },
        ],
      },
    ],
    changelogText: [
      '- [2026-11-15] Too early',
      '- [2026-12-02] Updated H1 and FAQ schema on a.example',
      '- [2026-12-10] Too late',
    ].join('\n'),
  });

  assert.equal(report.startDate, '2026-12-01');
  assert.equal(report.endDate, '2026-12-03');
  assert.equal(report.aggregateDays.length, 3);
  // 2026-12-02: clicks=25, imp=250, weighted pos = (8*200 + 20*50)/250 = 10.4
  assert.equal(report.aggregateDays[1].clicks, 25);
  assert.equal(report.aggregateDays[1].impressions, 250);
  assert.equal(report.aggregateDays[1].position, 10.4);
  assert.equal(report.totals.clicks, 43);
  assert.equal(report.totals.impressions, 430);
  assert.deepEqual(report.changelog, [
    { date: '2026-12-02', summary: 'Updated H1 and FAQ schema on a.example' },
  ]);
});

test('summarizeDailySeries 与 extractChangelogMarkers：空输入安全返回', () => {
  assert.deepEqual(summarizeDailySeries([]), {
    daysCount: 0, clicks: 0, impressions: 0, ctr: 0, avgPosition: null,
  });
  assert.deepEqual(extractChangelogMarkers('', '2026-12-01', '2026-12-10'), []);
});

test('sliceCalendarWindow：按自然日截取 7 天并补齐缺口日，避免跨出 13 个自然日', () => {
  const sparse = [
    { date: '2026-12-01', clicks: 2, impressions: 20, position: 12 },
    { date: '2026-12-05', clicks: 3, impressions: 30, position: 10 },
    { date: '2026-12-08', clicks: 4, impressions: 40, position: 9 },
    { date: '2026-12-10', clicks: 5, impressions: 50, position: 8 },
    { date: '2026-12-13', clicks: 6, impressions: 60, position: 7 },
  ];
  const win7 = sliceCalendarWindow(sparse, 7);
  assert.equal(win7.length, 7);
  assert.equal(win7[0].date, '2026-12-07');
  assert.equal(win7[6].date, '2026-12-13');
  assert.equal(win7[0].missing, true);
  assert.equal(win7[0].clicks, 0);
  assert.equal(win7[1].date, '2026-12-08');
  assert.equal(win7[1].clicks, 4);
});

test('summarizePeriodComparison：按自然日精确计算 7d 环比，跨度不足时不输出虚假涨跌幅', () => {
  const days14 = [];
  for (let i = 1; i <= 14; i++) {
    const dt = `2026-12-${String(i).padStart(2, '0')}`;
    // 前 7 天每天 10 点击，后 7 天每天 15 点击（+50%）
    days14.push({ date: dt, clicks: i <= 7 ? 10 : 15, impressions: i <= 7 ? 100 : 120, position: 10 });
  }
  const cmp7 = summarizePeriodComparison(days14, 7);
  assert.equal(cmp7.available, true);
  assert.equal(cmp7.clicks, 105);
  assert.equal(cmp7.prevClicks, 70);
  assert.equal(cmp7.clickDelta, 35);
  assert.equal(cmp7.clickDeltaPct, 0.5);

  const cmp28 = summarizePeriodComparison(days14, 28);
  assert.equal(cmp28.available, false);
  assert.equal(cmp28.clickDeltaPct, null);
});

test('buildGscDailyReport：各站点独立隔离 changelog 并记录实际数据起止日', () => {
  const report = buildGscDailyReport({
    sitesData: [
      {
        siteId: 'alpha',
        domain: 'alpha.example',
        dataSource: 'api',
        days: [
          { date: '2026-12-01', clicks: 10, impressions: 100, position: 8 },
          { date: '2026-12-05', clicks: 12, impressions: 120, position: 7.5 },
        ],
      },
      {
        siteId: 'beta',
        domain: 'beta.example',
        dataSource: 'stale_cache',
        days: [
          { date: '2026-12-01', clicks: 5, impressions: 50, position: 15 },
          { date: '2026-12-03', clicks: 6, impressions: 60, position: 14 },
        ],
      },
    ],
    changelogText: [
      '- [2026-12-02] [https://alpha.example/pricing] Alpha pricing update',
      '- [2026-12-02] [https://beta.example/pricing] Beta pricing update',
      '- [2026-12-03] [all] Global analytics deploy',
      '- [2026-12-03] Unscoped generic note',
    ].join('\n'),
  });

  const alpha = report.sites.find((s) => s.siteId === 'alpha');
  const beta = report.sites.find((s) => s.siteId === 'beta');
  assert.equal(alpha.startDate, '2026-12-01');
  assert.equal(alpha.endDate, '2026-12-05');
  assert.equal(beta.endDate, '2026-12-03');
  assert.equal(beta.dataSource, 'stale_cache');
  // alpha 只含自己的改版和 [all]，不含 beta 与未标站点的条目
  assert.equal(alpha.changelog.length, 2);
  assert.ok(alpha.changelog.every((c) => !c.summary.includes('beta.example')));
  // beta 只含自己的改版和 [all]，不含 alpha
  assert.equal(beta.changelog.length, 2);
  assert.ok(beta.changelog.every((c) => !c.summary.includes('alpha.example')));
  // 全站汇总视图保留全部 4 条
  assert.equal(report.changelog.length, 4);
});
