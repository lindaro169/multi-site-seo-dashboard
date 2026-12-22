import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyBot, fetchCloudflareBots } from '../src/lib/cloudflare-bots.mjs';

const reply = (body) => async () => ({ ok: true, json: async () => body });

test('cloudflare：用户触发的 AI 抓取算 AI 搜索', () => {
  for (const ua of ['Claude-User/1.0', 'Perplexity-User/1.0', 'ChatGPT-User/1.0', 'Claude-SearchBot/1.0']) {
    assert.equal(classifyBot(ua), 'ai_search', ua);
  }
  assert.equal(classifyBot('ClaudeBot/1.0'), 'ai_training');
});

test('cloudflare：爬虫、错误数、AI 页面分别聚合，互不截断', async () => {
  let sent;
  const zone = {
    agents: [
      { count: 9000, dimensions: { userAgent: 'Mozilla/5.0 Chrome' } },
      { count: 7, dimensions: { userAgent: 'Claude-User/1.0' } },
      { count: 3, dimensions: { userAgent: 'GPTBot/1.1' } },
    ],
    errors: [{ count: 500, dimensions: { edgeResponseStatus: 404 } }, { count: 20, dimensions: { edgeResponseStatus: 530 } }],
    aiPages: [{ count: 5, dimensions: { clientRequestPath: '/docs' } }],
  };
  const fetchImpl = async (url, init) => {
    sent = JSON.parse(init.body);
    return reply({ data: { viewer: { zones: [zone] } } })();
  };
  const r = await fetchCloudflareBots({ token: 't', zoneId: 'z', fetchImpl });
  assert.deepEqual(r.totals, { ai_search: 7, ai_training: 3, search: 0, seo_and_ad: 0 });
  assert.equal(r.errors4xx5xx, 520);
  assert.deepEqual(r.topAiCrawledPages, [{ path: '/docs', hits: 5 }]);
  assert.match(sent.query, /edgeResponseStatus_geq: 400/);
  // 扫描器会冒充 AI 爬虫：爬虫次数和页面只算成功返回的请求
  assert.equal(sent.query.match(/edgeResponseStatus_lt: 300/g).length, 2);
  assert.match(sent.query, /userAgent_like: "%Claude-User%"/);
});

test('cloudflare：GraphQL 报错或查不到站点时抛错，不当成 0', async () => {
  const run = (body) => fetchCloudflareBots({ token: 't', zoneId: 'z', fetchImpl: reply(body) });
  await assert.rejects(run({ data: null, errors: [{ message: 'not authorized' }] }), /not authorized/);
  await assert.rejects(run({ data: { viewer: { zones: [] } } }), /zone not found/);
});
