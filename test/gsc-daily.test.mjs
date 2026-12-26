import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGscDailyReport, extractChangelogMarkers, normalizeDailyRows, summarizeDailySeries } from '../src/lib/gsc-daily.mjs';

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
