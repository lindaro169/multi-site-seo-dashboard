import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchBingStats, parseBingDate, summarizeBingStats } from '../src/lib/bing.mjs';
import {
  checkGeoHygiene, extractSitemapLocs, inspectHomepageJsonLd, parseRobotsForAiBots,
} from '../src/lib/geo-hygiene.mjs';
import { batchUrls, filterNewUrls, pushIndexNowBatches } from '../src/indexnow.mjs';
import { readSiteHistory, recordSiteSnapshot, summarizeHistoryTrend } from '../src/lib/history.mjs';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const text = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });

test('Bing：解析 /Date()/ 格式并检测 14 天收录下跌 >=20% 告警', async () => {
  assert.equal(parseBingDate('/Date(1766102400000-0800)/'), '2025-12-19');
  const crawlRows = [];
  for (let i = 0; i < 16; i++) {
    const ms = Date.UTC(2026, 11, 1 + i);
    crawlRows.push({ Date: `/Date(${ms})/`, InIndex: i < 10 ? 200 : 120, InLinks: 50, CrawledPages: 30, Code4xx: 1, Code5xx: 0 });
  }
  const trafficRows = [
    { Date: `/Date(${Date.UTC(2026, 11, 15)})/`, Clicks: 12, Impressions: 400 },
    { Date: `/Date(${Date.UTC(2026, 11, 16)})/`, Clicks: 18, Impressions: 500 },
  ];
  const s = summarizeBingStats({ crawlRows, trafficRows });
  assert.equal(s.inIndex, 120);
  assert.equal(s.inIndexDelta14d, -80);
  assert.equal(s.indexDropAlert, true);
  assert.equal(s.clicks7d, 30);
  assert.equal(s.impressions7d, 900);

  const fetched = await fetchBingStats({
    siteUrl: 'https://example.com/',
    apiKey: 'k',
    fetchImpl: async (url) => (url.includes('GetCrawlStats') ? json({ d: crawlRows }) : json({ d: trafficRows })),
  });
  assert.equal(fetched.inIndex, 120);
});

test('GEO 基建体检：robots.txt、/llms.txt、Organization+sameAs JSON-LD、sitemapindex', async () => {
  const robots = parseRobotsForAiBots(`
User-agent: *
Allow: /
User-agent: GPTBot
Disallow: /
  `);
  assert.equal(robots.allAllowed, false);
  assert.deepEqual(robots.blockedAiBots, ['GPTBot']);

  const schema = inspectHomepageJsonLd(`
    <html><head>
      <script type="application/ld+json">
        {"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Acme","sameAs":["https://x.com/acme","https://linkedin.com/company/acme"]}]}
      </script>
    </head></html>
  `);
  assert.equal(schema.hasOrganization, true);
  assert.equal(schema.sameAsCount, 2);

  assert.equal(extractSitemapLocs('<sitemapindex><sitemap><loc>https://example.com/s1.xml</loc></sitemap></sitemapindex>').isIndex, true);

  const hygiene = await checkGeoHygiene({
    domain: 'example.com',
    fetchImpl: async (url) => {
      if (url.endsWith('/robots.txt')) return text('User-agent: *\nAllow: /');
      if (url.endsWith('/llms.txt')) return text('# Example\nPricing and product facts for AI crawlers.');
      if (url.endsWith('/sitemap.xml')) return text('<urlset><url><loc>https://example.com/a</loc></url><url><loc>https://example.com/b</loc></url></urlset>');
      return text('<script type="application/ld+json">{"@type":"Organization","sameAs":["https://x.com/example"]}</script>');
    },
  });
  assert.equal(hygiene.score, 4);
  assert.equal(hygiene.checks.sitemapUrlCount, 2);
});

test('IndexNow 批量分片与去重推送', async () => {
  assert.equal(batchUrls(['a', 'b', 'c'], 2).length, 2);
  assert.deepEqual(filterNewUrls(['https://a/1', 'https://a/2', 'https://a/1'], { 'https://a/1': '2026-12-01' }), ['https://a/2']);
  assert.deepEqual(filterNewUrls(['https://a/1', 'https://a/2'], { 'https://a/1': '2026-12-01' }, true), ['https://a/1', 'https://a/2']);

  const payloads = [];
  const res = await pushIndexNowBatches({
    host: 'example.com',
    key: 'abc',
    urls: ['https://example.com/1', 'https://example.com/2', 'https://example.com/3'],
    batchSize: 2,
    fetchImpl: async (_url, init) => { payloads.push(JSON.parse(init.body)); return new Response('', { status: 200 }); },
  });
  assert.equal(res.length, 2);
  assert.equal(payloads[0].urlList.length, 2);
  assert.equal(payloads[1].urlList.length, 1);
});

test('历史快照 JSONL：同日幂等覆盖与趋势差值计算', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-test-'));
  recordSiteSnapshot(tmpDir, 's1', { date: '2026-12-01', avgPosition: 45, gscPagesWithImpressions: 100, bingInIndex: 69 });
  recordSiteSnapshot(tmpDir, 's1', { date: '2026-12-15', avgPosition: 33, gscPagesWithImpressions: 180, bingInIndex: 252 });
  recordSiteSnapshot(tmpDir, 's1', { date: '2026-12-15', avgPosition: 31, gscPagesWithImpressions: 190, bingInIndex: 255 });

  const rows = readSiteHistory(tmpDir, 's1');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].avgPosition, 31);

  const trend = summarizeHistoryTrend('s1', 'example.com', rows);
  assert.equal(trend.deltaVsPrev.avgPosition, -14);
  assert.equal(trend.deltaVsPrev.bingInIndex, 186);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
