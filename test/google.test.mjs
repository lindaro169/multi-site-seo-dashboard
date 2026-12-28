import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  classifyGa4Channel, fetchGa4Summary, fetchGscGenerativeAi, fetchGscRows,
  fetchJson, GSC_GENAI_MIN_DATE, gscWindows, signJwt,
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

test('请求失败：5xx 重试一次；4xx 直接报错且带 Google 的说明', async () => {
  let calls = 0;
  const flaky = async () => (++calls === 1 ? json({}, 503) : json({ ok: 1 }));
  assert.deepEqual(await fetchJson('https://x', {}, { fetchImpl: flaky }), { ok: 1 });
  assert.equal(calls, 2);
  const denied = async () => json({ error: { message: 'User does not have sufficient permission' } }, 403);
  await assert.rejects(fetchJson('https://x', {}, { fetchImpl: denied }), /HTTP 403: User does not have sufficient permission/);
});
