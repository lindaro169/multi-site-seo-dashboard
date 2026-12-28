import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  aggregateOptimizationMetrics,
  compareOptimizationMetrics,
  computeOptimizationWindows,
  readOptimizations,
  recordOptimization,
  reviewOptimizations,
} from '../src/lib/optimizations.mjs';

function makeTempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-test-'));
  fs.mkdirSync(path.join(root, 'data/latest'), { recursive: true });
  fs.mkdirSync(path.join(root, 'context'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sites.json'), JSON.stringify([
    { id: 'alpha', domain: 'alpha.example', gscSiteUrl: 'sc-domain:alpha.example' },
    { id: 'beta', domain: 'beta.example', gscSiteUrl: 'sc-domain:beta.example' },
  ], null, 2));
  return root;
}

test('computeOptimizationWindows：改前与改后 28 天窗口互不重叠，并考虑 GSC 3 天延迟', () => {
  // 刚上线今天的修改：基线避开近 3 天不完整数据，状态为 observing
  const wObs = computeOptimizationWindows('2026-12-27', { today: '2026-12-27', windowDays: 28, gscLagDays: 3 });
  assert.deepEqual(wObs.preWindow, ['2026-11-27', '2026-12-24']);
  assert.deepEqual(wObs.postWindow, ['2026-12-28', '2027-01-24']);
  assert.equal(wObs.dataReadyDate, '2027-01-27');
  assert.equal(wObs.readyForReview, false);
  assert.equal(wObs.daysUntilReady, 31);

  // 已满 28 天且过 3 天延迟：状态为 readyForReview，前后窗口不重叠
  const wReady = computeOptimizationWindows('2026-11-20', { today: '2026-12-27', windowDays: 28, gscLagDays: 3 });
  assert.deepEqual(wReady.preWindow, ['2026-10-23', '2026-11-19']);
  assert.deepEqual(wReady.postWindow, ['2026-11-21', '2026-12-18']);
  assert.ok(wReady.preWindow[1] < wReady.postWindow[0]);
  assert.equal(wReady.readyForReview, true);
  assert.equal(wReady.daysUntilReady, 0);
});

test('aggregateOptimizationMetrics 与 compareOptimizationMetrics：精确聚合词页并识别干扰因素', () => {
  const preRows = [
    { page: 'https://www.alpha.example/pricing/', query: 'api pricing', clicks: 6, impressions: 1200, position: 8.2 },
    { page: 'https://alpha.example/pricing', query: 'other term', clicks: 10, impressions: 500, position: 5.0 },
    { page: 'https://alpha.example/blog', query: 'blog post', clicks: 84, impressions: 2000, position: 3.0 },
  ];
  const postRows = [
    { page: 'https://alpha.example/pricing', query: 'API Pricing', clicks: 28, impressions: 1580, position: 6.1 },
    { page: 'https://alpha.example/pricing', query: 'other term', clicks: 12, impressions: 520, position: 4.8 },
    { page: 'https://alpha.example/blog', query: 'blog post', clicks: 120, impressions: 2400, position: 2.8 },
  ];

  const b = aggregateOptimizationMetrics(preRows, { page: 'https://alpha.example/pricing', query: 'api pricing' });
  const p = aggregateOptimizationMetrics(postRows, { page: 'https://alpha.example/pricing', query: 'api pricing' });
  assert.equal(b.clicks, 6);
  assert.equal(b.impressions, 1200);
  assert.equal(b.siteClicks, 100);
  assert.equal(p.clicks, 28);
  assert.equal(p.impressions, 1580);
  assert.equal(p.siteClicks, 160);

  const delta = compareOptimizationMetrics(b, p, {
    otherSiteChanges: [{ date: '2026-12-01', summary: '[alpha.example] Changed header nav' }],
    baselineSource: 'live_api',
  });
  assert.equal(delta.clickDelta, 22);
  assert.equal(delta.impDelta, 380);
  assert.equal(delta.positionGain, 2.1);
  assert.equal(delta.siteClickDeltaPct, 0.6);
  const confTypes = delta.confounders.map((c) => c.type);
  assert.ok(confTypes.includes('site_wide_shift'));
  assert.ok(confTypes.includes('other_site_changes'));
});

test('recordOptimization & reviewOptimizations：写入 JSONL、同步快照并在到期后用独立 28 天窗口复查（隔离跨站改版）', async () => {
  const root = makeTempRepo();
  const calls = [];
  const fakeDeps = {
    resolveGoogleToken: async () => 'fake-token',
    fetchGscRows: async ({ siteUrl, startDate, endDate }) => {
      calls.push({ siteUrl, startDate, endDate });
      if (endDate <= '2026-11-19') {
        return [
          { page: 'https://alpha.example/pricing', query: 'api pricing', clicks: 6, impressions: 1200, position: 8.2 },
          { page: 'https://alpha.example/home', query: 'brand', clicks: 40, impressions: 400, position: 1.5 },
        ];
      }
      return [
        { page: 'https://alpha.example/pricing', query: 'api pricing', clicks: 28, impressions: 1580, position: 6.1 },
        { page: 'https://alpha.example/home', query: 'brand', clicks: 42, impressions: 410, position: 1.4 },
      ];
    },
  };

  try {
    fs.writeFileSync(
      path.join(root, 'context/changelog.md'),
      [
        '- [2026-12-01] [alpha.example] Added FAQ section on /blog',
        '- [2026-12-02] [beta.example] Rebuilt beta homepage',
      ].join('\n') + '\n',
    );

    const rec = await recordOptimization({
      root,
      today: '2026-11-20',
      deps: fakeDeps,
      input: {
        url: 'https://alpha.example/pricing',
        query: 'api pricing',
        action: 'Added plan comparison table and updated Title',
        change_type: 'title_content',
        date: '2026-11-20',
      },
    });
    assert.equal(rec.ok, true);
    assert.equal(rec.entry.status, 'observing');
    assert.equal(rec.entry.baselineSource, 'live_api');
    assert.equal(rec.entry.baseline.clicks, 6);
    assert.equal(calls.length, 1);

    // 2026-12-01 尚未满 28 天，复查应跳过
    const tooEarly = await reviewOptimizations({ root, today: '2026-12-01', deps: fakeDeps });
    assert.equal(tooEarly.reviewedCount, 0);
    assert.equal(tooEarly.skipped[0].reason, 'still_observing');

    // 2026-12-27 已满 28 天且过 3 天滞后，自动拉取独立 postWindow 完成复查
    const rev = await reviewOptimizations({ root, today: '2026-12-27', deps: fakeDeps });
    assert.equal(rev.reviewedCount, 1);
    assert.ok(rev.results[0].delta && calls[0].endDate < calls[1].startDate, 'preWindow and postWindow must not overlap');
    assert.equal(rev.results[0].delta.clickDelta, 22);
    assert.equal(rev.results[0].delta.positionGain, 2.1);
    // 干扰因素只应命中 alpha.example，不含 beta.example
    const otherChanges = rev.results[0].delta.confounders.find((c) => c.type === 'other_site_changes');
    assert.ok(otherChanges);
    assert.equal(otherChanges.entries.length, 1);
    assert.doesNotMatch(JSON.stringify(otherChanges), /beta\.example/);

    // 校验 JSONL 与只读快照均已落盘且状态为 reviewed
    const persisted = readOptimizations(path.join(root, 'context/optimizations.jsonl'));
    assert.equal(persisted.length, 1);
    assert.ok(persisted[0].review?.reviewedAt);
    const snap = JSON.parse(fs.readFileSync(path.join(root, 'data/latest/optimizations.json'), 'utf8'));
    assert.equal(snap.reviewed, 1);
    assert.equal(snap.items[0].status, 'reviewed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('compareOptimizationMetrics：改前或改后任意一边曝光不到 100 就提醒样本太少', () => {
  const types = (before, after) => compareOptimizationMetrics({ clicks: 1, impressions: before }, { clicks: 1, impressions: after }).confounders.map((c) => c.type);
  assert.deepEqual(types(30, 500), ['low_sample']);
  assert.deepEqual(types(500, 30), ['low_sample']);
  assert.deepEqual(types(100, 100), []);
});

test('reviewOptimizations：同页、同站的其他优化记录都算干扰，和 changelog 重复的只算一次', async () => {
  const root = makeTempRepo();
  const deps = {
    resolveGoogleToken: async () => 'fake-token',
    fetchGscRows: async () => [{ page: 'https://alpha.example/pricing', query: 'q', clicks: 5, impressions: 500, position: 6 }],
  };
  const log = (url, action, date) => recordOptimization({ root, today: '2026-11-20', deps, input: { url, action, date } });
  try {
    const target = await log('https://alpha.example/pricing', 'New title', '2026-11-20');
    await log('https://www.alpha.example/pricing/', 'New H1', '2026-11-20');
    await log('https://alpha.example/blog', 'Added FAQ', '2026-11-21');
    await log('https://alpha.example/old', 'Too early', '2026-09-01');
    await log('https://beta.example/x', 'Beta change', '2026-11-20');
    fs.writeFileSync(path.join(root, 'context/changelog.md'), [
      '- [2026-11-21] [alpha.example] Added FAQ',
      '- [2026-11-22] [alpha.example] New footer',
    ].join('\n') + '\n');
    const rev = await reviewOptimizations({ root, id: target.entry.id, today: '2026-12-27', deps });
    const by = Object.fromEntries(rev.results[0].delta.confounders.map((c) => [c.type, c]));
    assert.deepEqual(by.same_page_changes.entries.map((e) => e.summary), ['New H1']);
    assert.equal(by.other_site_changes.count, 2);
    assert.ok(by.other_site_changes.entries.some((e) => e.summary === 'Added FAQ'));
    assert.ok(by.other_site_changes.entries.some((e) => e.summary.includes('New footer')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
