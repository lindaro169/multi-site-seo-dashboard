import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  classifyGa4Channel, compareGscWindows, fetchGa4Summary, fetchGscGenerativeAi, fetchGscRows,
  fetchGscSitemaps, fetchJson, GSC_GENAI_MIN_DATE, gscWindows, inspectGscUrl,
  parseRetryAfterMs, queryGscAnalytics, signJwt, summarizeGscSitemaps,
} from '../src/lib/google.mjs';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

test('服务账号 JWT：RS256 签名能用公钥验证，scope 含 GSC 和 GA4 只读', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const jwt = signJwt({ client_email: 'sa@p.iam.gserviceaccount.com', private_key: pem }, 1_000);
  const [h, c, s] = jwt.split('.');
  assert.equal(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, 'base64url')), true);
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.equal(claims.iss, 'sa@p.iam.gserviceaccount.com');
  assert.equal(claims.exp, 4_600);
  assert.match(claims.scope, /webmasters\.readonly/);
  assert.match(claims.scope, /analytics\.readonly/);
});

test('GSC 时间窗口：各 90 天、首尾相接、结束日往前推 3 天', () => {
  const w = gscWindows(new Date('2026-12-10T00:00:00Z'));
  assert.deepEqual(w.current, ['2026-09-09', '2026-12-07']);
  assert.deepEqual(w.previous, ['2026-06-11', '2026-09-08']);
});

test('GSC：按 query × page 拉取，满 25000 行自动翻页，字段整理成规则引擎要的格式', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    assert.match(url, /webmasters\/v3\/sites\/sc-domain%3Aexample\.com\/searchAnalytics\/query$/);
    const body = JSON.parse(init.body);
    bodies.push(body);
    const n = body.startRow === 0 ? 25000 : 2;
    return json({ rows: Array.from({ length: n }, () => ({ keys: ['how to x', 'https://example.com/a'], clicks: 1, impressions: 10, ctr: 0.1, position: 9.5 })) });
  };
  const rows = await fetchGscRows({ token: 't', siteUrl: 'sc-domain:example.com', startDate: 'a', endDate: 'b', fetchImpl });
  assert.equal(rows.length, 25002);
  assert.deepEqual(bodies.map((b) => b.startRow), [0, 25000]);
  assert.deepEqual(bodies[0].dimensions, ['query', 'page']);
  assert.deepEqual(rows[0], { query: 'how to x', page: 'https://example.com/a', clicks: 1, impressions: 10, ctr: 0.1, position: 9.5 });
});

test('GSC generativeAi：保留 type=web 与 scope=generativeAi，仅请求 page/date 维度且自动截断最早日期', async () => {
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    assert.equal(body.type, 'web');
    assert.equal(body.scope, 'generativeAi');
    assert.equal(body.startDate, GSC_GENAI_MIN_DATE);
    if (body.dimensions[0] === 'page') {
      return json({
        rows: [
          { keys: ['https://example.com/guide'], clicks: 12, impressions: 400, ctr: 0.03 },
          { keys: ['https://example.com/pricing'], clicks: 3, impressions: 200, ctr: 0.015 },
        ],
      });
    }
    return json({
      rows: [
        { keys: ['2026-11-01'], clicks: 7, impressions: 300, ctr: 0.0233 },
        { keys: ['2026-11-02'], clicks: 8, impressions: 300, ctr: 0.0267 },
      ],
    });
  };
  const r = await fetchGscGenerativeAi({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    startDate: '2026-04-01',
    endDate: '2026-11-30',
    fetchImpl,
  });
  assert.equal(r.available, true);
  assert.equal(r.startDate, '2026-05-18');
  assert.deepEqual(r.totals, { clicks: 15, impressions: 600, ctr: 0.025 });
  assert.equal(r.pages.length, 2);
  assert.equal(r.byDate.length, 2);
  assert.deepEqual(bodies.map((b) => b.dimensions[0]).sort(), ['date', 'page']);
});

test('GSC generativeAi：结束日早于 2026-05-18 时直接返回不可用且不发请求', async () => {
  let called = 0;
  const r = await fetchGscGenerativeAi({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    startDate: '2026-01-01',
    endDate: '2026-05-17',
    fetchImpl: async () => { called++; return json({}); },
  });
  assert.equal(called, 0);
  assert.equal(r.available, false);
});

test('GA4：汇总指标、前 10 着陆页以及按渠道拆分的转化率（含 AI 识别）', async () => {
  assert.equal(classifyGa4Channel('chatgpt.com', 'Referral'), 'ai');
  assert.equal(classifyGa4Channel('google', 'Organic Search'), 'organic_search');
  assert.equal(classifyGa4Channel('t.co', 'Organic Social'), 'social');

  const fetchImpl = async (url, init) => {
    assert.match(url, /analyticsdata\.googleapis\.com\/v1beta\/properties\/123:runReport$/);
    const body = JSON.parse(init.body);
    if (!body.dimensions) {
      assert.deepEqual(body.metrics.map((m) => m.name), ['sessions', 'activeUsers', 'engagementRate', 'keyEvents', 'sessionKeyEventRate', 'averageSessionDuration']);
      return json({ rows: [{ metricValues: [{ value: '120' }, { value: '90' }, { value: '0.61234' }, { value: '12' }, { value: '0.1' }, { value: '83.4' }] }] });
    }
    const dims = body.dimensions.map((d) => d.name).join(',');
    if (dims === 'eventName,landingPage,sessionSource,sessionDefaultChannelGroup') {
      assert.equal(body.metricFilter.filter.fieldName, 'keyEvents');
      return json({ rows: [{ dimensionValues: [{ value: 'generate_lead' }, { value: '/pricing' }, { value: 'google' }, { value: 'Organic Search' }], metricValues: [{ value: '3' }] }] });
    }
    if (dims === 'landingPage,sessionSource,sessionDefaultChannelGroup') {
      return json({ rows: [{ dimensionValues: [{ value: '/pricing' }, { value: 'google' }, { value: 'Organic Search' }], metricValues: [{ value: '3' }, { value: '142.6' }] }] });
    }
    if (body.dimensions[0].name === 'landingPage') {
      assert.deepEqual(body.metrics.map((m) => m.name), ['sessions', 'engagementRate', 'keyEvents', 'sessionKeyEventRate', 'averageSessionDuration']);
      return json({ rows: [{ dimensionValues: [{ value: '/pricing' }], metricValues: [{ value: '40' }, { value: '0.5' }, { value: '4' }, { value: '0.1' }] }] });
    }
    assert.deepEqual(body.metrics.map((m) => m.name), ['sessions', 'engagementRate', 'keyEvents', 'sessionKeyEventRate', 'averageSessionDuration']);
    return json({
      rows: [
        { dimensionValues: [{ value: 'google' }, { value: 'Organic Search' }], metricValues: [{ value: '60' }, { value: '0.7' }, { value: '6' }, { value: '0.1' }] },
        { dimensionValues: [{ value: 'chatgpt.com' }, { value: 'Referral' }], metricValues: [{ value: '20' }, { value: '0.8' }, { value: '5' }, { value: '0.25' }] },
        { dimensionValues: [{ value: 'x.com' }, { value: 'Organic Social' }], metricValues: [{ value: '40' }, { value: '0.3' }, { value: '1' }, { value: '0.025' }] },
      ],
    });
  };
  const r = await fetchGa4Summary({ token: 't', propertyId: '123', fetchImpl });
  assert.equal(r.sessions7d, 120);
  assert.equal(r.conversionRate7d, 0.1);
  assert.deepEqual(r.topLandingPages, [{ page: '/pricing', sessions: 40, engagementRate: 0.5, keyEvents: 4, conversionRate: 0.1, avgSessionSec: null }]);
  assert.equal(r.avgSessionSec7d, 83);
  assert.equal(r.last28d.landingPages[0].page, '/pricing');
  assert.deepEqual(r.conversions28d, [{ event: 'generate_lead', count: 3, page: '/pricing', source: 'google', channel: 'organic_search', avgSessionSec: 143 }]);
  const ai = r.channels.find((c) => c.channel === 'ai');
  const seo = r.channels.find((c) => c.channel === 'organic_search');
  assert.equal(ai.conversionRate, 0.25);
  assert.equal(seo.conversionRate, 0.1);
  assert.equal(r.last28d.sessions, 120);
  assert.equal(r.last28d.channels.length, r.channels.length);
});

test('GA4：单会话多次关键事件时使用官方 sessionKeyEventRate，不算出 >100% 转化率', async () => {
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.dimensions) {
      return json({ rows: [{ metricValues: [{ value: '10' }, { value: '8' }, { value: '0.7' }, { value: '14' }, { value: '0.6' }] }] });
    }
    if (body.dimensions[0].name === 'landingPage') {
      return json({ rows: [{ dimensionValues: [{ value: '/quote' }], metricValues: [{ value: '10' }, { value: '0.7' }, { value: '14' }, { value: '0.6' }] }] });
    }
    return json({
      rows: [
        { dimensionValues: [{ value: 'chatgpt.com' }, { value: 'Referral' }], metricValues: [{ value: '6' }, { value: '0.8' }, { value: '10' }, { value: '0.5' }] },
        { dimensionValues: [{ value: 'perplexity.ai' }, { value: 'Referral' }], metricValues: [{ value: '4' }, { value: '0.6' }, { value: '4' }, { value: '0.75' }] },
      ],
    });
  };
  const r = await fetchGa4Summary({ token: 't', propertyId: '999', fetchImpl });
  assert.equal(r.sessions7d, 10);
  assert.equal(r.keyEvents7d, 14);
  assert.equal(r.conversionRate7d, 0.6);
  assert.equal(r.topLandingPages[0].conversionRate, 0.6);
  // 加权：(6*0.5 + 4*0.75) / 10 = 0.6
  assert.equal(r.channels[0].channel, 'ai');
  assert.equal(r.channels[0].conversionRate, 0.6);
});

test('请求失败：5xx 默认 3 次指数退避重试；429 尊重 Retry-After 头；4xx 直接报错', async () => {
  const delays = [];
  const sleep = async (ms) => { delays.push(ms); };

  // 1. 5xx 连续失败 3 次，第 4 次成功，退避延迟应为 1000 / 2000 / 4000
  let calls = 0;
  const flaky5xx = async () => (++calls <= 3 ? json({}, 503) : json({ ok: 1 }));
  assert.deepEqual(await fetchJson('https://x', {}, { fetchImpl: flaky5xx, sleep }), { ok: 1 });
  assert.equal(calls, 4);
  assert.deepEqual(delays, [1000, 2000, 4000]);

  // 2. 429 尊重 Retry-After（秒数与 HTTP-date）
  const delays429 = [];
  let calls429 = 0;
  const futureDate = new Date(Date.now() + 5000).toUTCString();
  const flaky429 = async () => {
    calls429++;
    if (calls429 === 1) {
      return new Response(JSON.stringify({}), { status: 429, headers: { 'Retry-After': '3' } });
    }
    if (calls429 === 2) {
      return new Response(JSON.stringify({}), { status: 429, headers: { 'Retry-After': futureDate } });
    }
    return json({ ok: 429 });
  };
  assert.deepEqual(
    await fetchJson('https://x', {}, { fetchImpl: flaky429, sleep: async (ms) => { delays429.push(ms); } }),
    { ok: 429 },
  );
  assert.equal(calls429, 3);
  assert.equal(delays429[0], 3000);
  assert.ok(delays429[1] >= 1000 && delays429[1] <= 6000);

  // 3. parseRetryAfterMs 边界情况
  assert.equal(parseRetryAfterMs('12'), 12000);
  assert.equal(parseRetryAfterMs('Thu, 01 Jan 2026 00:00:10 GMT', Date.parse('2026-01-01T00:00:00Z')), 10000);
  assert.equal(parseRetryAfterMs('invalid'), null);

  // 4. 4xx 直接报错不重试
  let deniedCalls = 0;
  const denied = async () => {
    deniedCalls++;
    return json({ error: { message: 'User does not have sufficient permission' } }, 403);
  };
  await assert.rejects(fetchJson('https://x', {}, { fetchImpl: denied, sleep }), /HTTP 403: User does not have sufficient permission/);
  assert.equal(deniedCalls, 1);
});

test('queryGscAnalytics & compareGscWindows：自定义维度、过滤、generativeAi 与双窗口对比', async () => {
  const seenBodies = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    seenBodies.push(body);
    if (body.startDate === '2026-11-15') {
      return json({
        rows: [
          { keys: ['seo audit', 'https://example.com/blog/seo', 'usa', 'MOBILE'], clicks: 40, impressions: 1000, ctr: 0.04, position: 5.2 },
        ],
      });
    }
    return json({
      rows: [
        { keys: ['seo audit', 'https://example.com/blog/seo', 'usa', 'MOBILE'], clicks: 25, impressions: 800, ctr: 0.03125, position: 8.4 },
      ],
    });
  };

  const cur = await queryGscAnalytics({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    startDate: '2026-11-15',
    endDate: '2026-11-28',
    dimensions: ['query', 'page', 'country', 'device'],
    filters: { pagePrefix: '/blog/', country: 'USA', device: 'mobile', query: 'seo' },
    fetchImpl,
  });
  assert.equal(cur.available, true);
  assert.equal(cur.rowCount, 1);
  assert.equal(cur.rows[0].query, 'seo audit');
  assert.equal(cur.rows[0].country, 'usa');
  assert.equal(cur.rows[0].device, 'MOBILE');
  assert.equal(seenBodies[0].dimensionFilterGroups[0].filters.length, 4);
  assert.equal(seenBodies[0].dimensionFilterGroups[0].filters[0].operator, 'includingRegex');

  const prev = await queryGscAnalytics({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    startDate: '2026-11-01',
    endDate: '2026-11-14',
    dimensions: ['query', 'page', 'country', 'device'],
    filters: { pagePrefix: '/blog/', country: 'USA', device: 'mobile', query: 'seo' },
    fetchImpl,
  });
  const diff = compareGscWindows(cur, prev);
  assert.equal(diff.totals.clickDelta, 15);
  assert.equal(diff.totals.clickDeltaPct, 0.6);
  assert.equal(diff.rows[0].posDelta, -3.2);

  // generativeAi 不支持 query 维度
  await assert.rejects(
    queryGscAnalytics({
      token: 't',
      siteUrl: 'sc-domain:example.com',
      startDate: '2026-11-01',
      endDate: '2026-11-14',
      dimensions: ['query'],
      scope: 'generativeAi',
      fetchImpl,
    }),
    /does not support the "query" dimension/,
  );

  // generativeAi 支持 page 维度且 position 置 null
  const genRes = await queryGscAnalytics({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    startDate: '2026-04-01',
    endDate: '2026-11-14',
    dimensions: ['page'],
    scope: 'generativeAi',
    fetchImpl: async (_u, init) => {
      const b = JSON.parse(init.body);
      assert.equal(b.scope, 'generativeAi');
      assert.equal(b.startDate, GSC_GENAI_MIN_DATE);
      return json({ rows: [{ keys: ['https://example.com/guide'], clicks: 5, impressions: 100, ctr: 0.05 }] });
    },
  });
  assert.equal(genRes.rows[0].position, null);
  assert.equal(genRes.totals.impressions, 100);
});

test('inspectGscUrl：提取 referringUrls 与 sitemap 并标记孤岛页信号', async () => {
  const orphan = await inspectGscUrl({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    inspectionUrl: 'https://example.com/orphan',
    fetchImpl: async () => json({
      inspectionResult: {
        indexStatusResult: {
          verdict: 'PASS',
          coverageState: 'Submitted and indexed',
          referringUrls: ['https://example.com/sitemap.xml'],
          sitemap: ['https://example.com/sitemap.xml'],
        },
      },
    }),
  });
  assert.deepEqual(orphan.referringUrls, ['https://example.com/sitemap.xml']);
  assert.deepEqual(orphan.sitemap, ['https://example.com/sitemap.xml']);
  assert.equal(orphan.referringUrlCount, 1);
  assert.equal(orphan.orphanPageSignal, true);

  const wellLinked = await inspectGscUrl({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    inspectionUrl: 'https://example.com/hub',
    fetchImpl: async () => json({
      inspectionResult: {
        indexStatusResult: {
          verdict: 'PASS',
          referringUrls: ['https://example.com/', 'https://example.com/blog'],
          sitemap: ['https://example.com/sitemap.xml'],
        },
      },
    }),
  });
  assert.equal(wellLinked.referringUrlCount, 2);
  assert.equal(wellLinked.orphanPageSignal, false);
});

test('fetchGscSitemaps & summarizeGscSitemaps：解析 errors/warnings/submitted/indexed 并产出巡检提醒', async () => {
  const list = await fetchGscSitemaps({
    token: 't',
    siteUrl: 'sc-domain:example.com',
    fetchImpl: async (url) => {
      assert.match(url, /webmasters\/v3\/sites\/sc-domain%3Aexample\.com\/sitemaps$/);
      return json({
        sitemap: [
          {
            path: 'https://example.com/sitemap.xml',
            type: 'sitemap',
            lastDownloaded: '2026-10-01T00:00:00Z',
            errors: '2',
            warnings: '1',
            contents: [{ type: 'web', submitted: '120', indexed: '95' }],
          },
        ],
      });
    },
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].errors, 2);
  assert.equal(list[0].warnings, 1);
  assert.equal(list[0].submitted, 120);
  assert.equal(list[0].indexed, 95);

  const summary = summarizeGscSitemaps(list, { nowMs: Date.parse('2026-12-01T00:00:00Z') });
  assert.equal(summary.totalErrors, 2);
  assert.equal(summary.totalSubmitted, 120);
  assert.equal(summary.totalIndexed, 95);
  assert.deepEqual(summary.alerts.map((a) => a.type), ['gsc_sitemap_error', 'gsc_sitemap_stale']);
});
