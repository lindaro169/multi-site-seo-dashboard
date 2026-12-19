import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeClarityInsights, fetchClarityMultiDim, summarizeClarityHistory } from '../src/lib/clarity.mjs';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

const sampleUrlDevice = [
  {
    metricName: 'Traffic',
    information: [
      { totalSessionCount: '80', distantUserCount: '65', Url: 'https://example.com/pricing', Device: 'Mobile' },
      { totalSessionCount: '60', distantUserCount: '50', Url: 'https://example.com/pricing', Device: 'PC' },
    ],
  },
  {
    metricName: 'ScrollDepth',
    information: [
      { averageScrollDepth: 32.5, Url: 'https://example.com/pricing', Device: 'Mobile' },
      { averageScrollDepth: 74.0, Url: 'https://example.com/pricing', Device: 'PC' },
    ],
  },
  {
    metricName: 'DeadClickCount',
    information: [
      { subTotal: '16', sessionsWithMetricPercentage: 20, Url: 'https://example.com/pricing', Device: 'Mobile' },
    ],
  },
  {
    metricName: 'RageClickCount',
    information: [
      { subTotal: '5', sessionsWithMetricPercentage: 6.25, Url: 'https://example.com/pricing', Device: 'Mobile' },
    ],
  },
  {
    metricName: 'QuickbackClick',
    information: [
      { subTotal: '24', sessionsWithMetricPercentage: 30, Url: 'https://example.com/pricing', Device: 'Mobile' },
    ],
  },
  {
    metricName: 'ScriptErrorCount',
    information: [
      { subTotal: '3', sessionsWithMetricPercentage: 3.75, Url: 'https://example.com/pricing', Device: 'Mobile' },
    ],
  },
];

const sampleChannelSourceDevice = [
  {
    metricName: 'Traffic',
    information: [
      { totalSessionCount: '90', Channel: 'Organic Search', Source: 'google', Device: 'PC' },
      { totalSessionCount: '30', Channel: 'Referral', Source: 'chatgpt.com', Device: 'Mobile' },
    ],
  },
  {
    metricName: 'ScrollDepth',
    information: [
      { averageScrollDepth: 65, Channel: 'Organic Search', Source: 'google', Device: 'PC' },
      { averageScrollDepth: 78, Channel: 'Referral', Source: 'chatgpt.com', Device: 'Mobile' },
    ],
  },
  {
    metricName: 'EngagementTime',
    information: [
      { totalTime: '120', activeTime: '75', Channel: 'Organic Search', Source: 'google', Device: 'PC' },
      { totalTime: '150', activeTime: '110', Channel: 'Referral', Source: 'chatgpt.com', Device: 'Mobile' },
    ],
  },
];

test('Clarity 多维解析：识别死点/怒点/秒退/JS报错、移动端滚动落差与渠道质量', () => {
  const insights = analyzeClarityInsights({
    urlDeviceBlocks: sampleUrlDevice,
    channelSourceDeviceBlocks: sampleChannelSourceDevice,
  });
  assert.equal(insights.summary.sessions3d, 140);
  assert.equal(insights.summary.frictionPagesCount, 1);
  assert.equal(insights.frictionPages[0].path, '/pricing');
  assert.equal(insights.frictionPages[0].device, 'Mobile');
  assert.equal(insights.frictionPages[0].scriptErrors, 3);
  assert.equal(insights.mobileScrollGaps.length, 1);
  assert.equal(insights.mobileScrollGaps[0].gap, 41.5);
  assert.equal(insights.channels.length, 2);
  assert.equal(insights.channels[0].channel, 'Organic Search');
  assert.equal(insights.channels[1].avgScrollDepth, 78);
});

test('Clarity 拉取：每次耗 2 次配额，同日缓存命中 0 次请求，并累积本地多日历史', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-test-'));
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    if (url.includes('dimension1=URL')) return json(sampleUrlDevice);
    return json(sampleChannelSourceDevice);
  };

  const first = await fetchClarityMultiDim({
    siteId: 'site-a', token: 'tok', historyDir: tmpDir, today: '2026-12-18', fetchImpl,
  });
  assert.equal(first.status, 'ok');
  assert.equal(calls, 2);

  // 同一天再次调用直接走缓存，不耗 Clarity 每日 10 次额度
  const second = await fetchClarityMultiDim({
    siteId: 'site-a', token: 'tok', historyDir: tmpDir, today: '2026-12-18', fetchImpl,
  });
  assert.equal(second.status, 'cached');
  assert.equal(calls, 2);

  // 隔天调用再拉一次，历史累计 2 天
  const nextDay = await fetchClarityMultiDim({
    siteId: 'site-a', token: 'tok', historyDir: tmpDir, today: '2026-12-19', fetchImpl,
  });
  assert.equal(nextDay.status, 'ok');
  assert.equal(calls, 4);
  assert.equal(summarizeClarityHistory(tmpDir, 'site-a').length, 2);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Clarity 配额耗尽（429）：优雅降级返回 warning', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-429-'));
  const res = await fetchClarityMultiDim({
    siteId: 'site-b', token: 'tok', historyDir: tmpDir, today: '2026-12-19',
    fetchImpl: async () => json({}, 429),
  });
  assert.equal(res.status, 'quota_429');
  assert.match(res.warning, /10\/day/);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
