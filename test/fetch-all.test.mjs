import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeAnonymizedQueryGap, runFetchAll } from '../src/fetch-all.mjs';

test('computeAnonymizedQueryGap：零额外 API 计算 dailyTotals 与 query×page 的匿名长尾差额', () => {
  const gap = computeAnonymizedQueryGap(
    { daysCount: 90, clicks: 500, impressions: 10000 },
    { totalClicks: 320, totalImpressions: 7200 },
  );
  assert.deepEqual(gap, {
    anonymizedClicks: 180,
    anonymizedImpressions: 2800,
    anonymizedClickShare: 0.36,
    anonymizedImpressionShare: 0.28,
  });

  // query×page 略大于 daily 时截断为 0，不出现负数
  const clamped = computeAnonymizedQueryGap(
    { daysCount: 7, clicks: 10, impressions: 100 },
    { totalClicks: 12, totalImpressions: 120 },
  );
  assert.equal(clamped.anonymizedClicks, 0);
  assert.equal(clamped.anonymizedImpressions, 0);

  // 无 dailyTotals 时返回 null
  const missing = computeAnonymizedQueryGap(null, { totalClicks: 10, totalImpressions: 100 });
  assert.equal(missing.anonymizedClicks, null);
  assert.equal(missing.anonymizedImpressionShare, null);
});

test('fetch-all --from-raw：跳过线上 API 直接用 data/raw/ 重算 data/latest/（含匿名差额与 Sitemaps 告警）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-raw-test-'));
  try {
    fs.mkdirSync(path.join(root, 'data/raw'), { recursive: true });
    fs.mkdirSync(path.join(root, 'data/latest'), { recursive: true });
    fs.writeFileSync(path.join(root, 'sites.json'), JSON.stringify([
      { id: 'alpha', domain: 'alpha.example', type: 'saas', gscSiteUrl: 'sc-domain:alpha.example', ga4PropertyId: '12345' },
    ]));
    // 预先放一份 cached ga4.json，验证 --from-raw 不会覆盖已有外部快照
    fs.writeFileSync(path.join(root, 'data/latest/ga4.json'), JSON.stringify([
      { siteId: 'alpha', domain: 'alpha.example', sessions7d: 88, keyEvents7d: 4, conversionRate7d: 0.045 },
    ]));
    fs.writeFileSync(path.join(root, 'data/raw/alpha-gsc-90d.json'), JSON.stringify([
      { query: 'alpha tool', page: 'https://alpha.example/', clicks: 60, impressions: 1200, ctr: 0.05, position: 6.2 },
    ]));
    fs.writeFileSync(path.join(root, 'data/raw/alpha-gsc-prev90d.json'), JSON.stringify([
      { query: 'alpha tool', page: 'https://alpha.example/', clicks: 40, impressions: 1000, ctr: 0.04, position: 8.1 },
    ]));
    fs.writeFileSync(path.join(root, 'data/raw/alpha-gsc-daily-90d.json'), JSON.stringify([
      { date: '2026-12-20', clicks: 50, impressions: 1000, ctr: 0.05, position: 6.0 },
      { date: '2026-12-21', clicks: 50, impressions: 1000, ctr: 0.05, position: 6.0 },
    ]));
    fs.writeFileSync(path.join(root, 'data/raw/alpha-gsc-sitemaps.json'), JSON.stringify([
      {
        path: 'https://alpha.example/sitemap.xml',
        type: 'sitemap',
        lastDownloaded: '2026-12-20T00:00:00Z',
        errors: 2,
        warnings: 1,
        submitted: 50,
        indexed: 42,
        contents: [{ type: 'web', submitted: 50, indexed: 42 }],
      },
    ]));

    const res = await runFetchAll({ cwd: root, fromRaw: true, today: '2026-12-23', log: () => {} });
    assert.equal(res.overview.length, 1);
    const ov = res.overview[0];
    assert.equal(ov.gscDataSource, 'from_raw');
    assert.equal(ov.gscClicks90d, 100);
    assert.equal(ov.gscImpressions90d, 2000);
    assert.equal(ov.anonymizedClicks, 40);
    assert.equal(ov.anonymizedImpressions, 800);
    assert.equal(ov.anonymizedClickShare, 0.4);
    assert.equal(ov.anonymizedImpressionShare, 0.4);
    assert.equal(ov.gscSitemapCount, 1);
    assert.equal(ov.gscSitemapErrors, 2);
    assert.equal(ov.gscSitemapSubmitted, 50);
    assert.equal(ov.gscSitemapIndexed, 42);

    const savedOverview = JSON.parse(fs.readFileSync(path.join(root, 'data/latest/overview.json'), 'utf8'));
    assert.equal(savedOverview[0].anonymizedClicks, 40);

    const savedIssues = JSON.parse(fs.readFileSync(path.join(root, 'data/latest/priority-issues.json'), 'utf8'));
    assert.ok(savedIssues.some((i) => i.issueType === 'gsc_sitemap_error' && i.errors === 2));

    const savedSitemaps = JSON.parse(fs.readFileSync(path.join(root, 'data/latest/gsc-sitemaps.json'), 'utf8'));
    assert.equal(savedSitemaps.length, 1);
    assert.equal(savedSitemaps[0].totalIndexed, 42);

    // 验证原有 ga4.json 被保留
    const savedGa4 = JSON.parse(fs.readFileSync(path.join(root, 'data/latest/ga4.json'), 'utf8'));
    assert.equal(savedGa4[0].sessions7d, 88);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
