import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fetchGa4Summary, fetchGscRows, fetchJson, gscWindows, signJwt } from '../src/lib/google.mjs';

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

test('GA4：汇总指标和前 10 着陆页', async () => {
  const fetchImpl = async (url, init) => {
    assert.match(url, /analyticsdata\.googleapis\.com\/v1beta\/properties\/123:runReport$/);
    const body = JSON.parse(init.body);
    if (!body.dimensions) {
      assert.deepEqual(body.metrics.map((m) => m.name), ['sessions', 'activeUsers', 'engagementRate', 'keyEvents']);
      return json({ rows: [{ metricValues: [{ value: '120' }, { value: '90' }, { value: '0.61234' }, { value: '7' }] }] });
    }
    return json({ rows: [{ dimensionValues: [{ value: '/pricing' }], metricValues: [{ value: '40' }, { value: '0.5' }, { value: '3' }] }] });
  };
  const r = await fetchGa4Summary({ token: 't', propertyId: '123', fetchImpl });
  assert.deepEqual(r, {
    sessions7d: 120, activeUsers7d: 90, engagementRate7d: 0.612, keyEvents7d: 7,
    topLandingPages: [{ page: '/pricing', sessions: 40, engagementRate: 0.5, keyEvents: 3 }],
  });
});

test('请求失败：5xx 重试一次；4xx 直接报错且带 Google 的说明', async () => {
  let calls = 0;
  const flaky = async () => (++calls === 1 ? json({}, 503) : json({ ok: 1 }));
  assert.deepEqual(await fetchJson('https://x', {}, { fetchImpl: flaky }), { ok: 1 });
  assert.equal(calls, 2);
  const denied = async () => json({ error: { message: 'User does not have sufficient permission' } }, 403);
  await assert.rejects(fetchJson('https://x', {}, { fetchImpl: denied }), /HTTP 403: User does not have sufficient permission/);
});
