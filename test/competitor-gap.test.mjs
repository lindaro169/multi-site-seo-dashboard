import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchCompetitorKeywords, keywordGap, normalizeRankedKeyword } from '../src/competitor-gap.mjs';

// AgentGate /v1/seo/bulk-data 返回条目的结构（只保留用到的字段）
const item = (keyword, volume, rank, url) => ({
  keyword_data: { keyword, keyword_info: { search_volume: volume }, search_intent_info: { main_intent: 'commercial' } },
  ranked_serp_element: { serp_item: { rank_group: rank, url } },
});

test('整理竞品排名词字段', () => {
  assert.deepEqual(normalizeRankedKeyword(item('tofu cat litter', 900, 4, 'https://a.com/p'), 'a.com'), {
    keyword: 'tofu cat litter', competitor: 'a.com', searchVolume: 900, competitorRank: 4, competitorUrl: 'https://a.com/p', intent: 'commercial',
  });
  assert.equal(normalizeRankedKeyword({}, 'a.com'), null);
});

test('差集：去掉自己已有的词（不分大小写），多个竞品共有的词排前面', () => {
  const ks = [
    normalizeRankedKeyword(item('tofu cat litter', 900, 4, ''), 'a.com'),
    normalizeRankedKeyword(item('Clumping Litter Bulk', 200, 7, ''), 'a.com'),
    normalizeRankedKeyword(item('clumping litter bulk', 200, 3, ''), 'b.com'),
    normalizeRankedKeyword(item('cat litter supplier', 5000, 2, ''), 'b.com'),
  ];
  const gap = keywordGap(ks, ['Cat Litter Supplier']);
  assert.deepEqual(gap.map((g) => g.keyword), ['Clumping Litter Bulk', 'tofu cat litter']);
  assert.deepEqual(gap[0].competitors.map((c) => c.domain), ['a.com', 'b.com']);
});

test('调用 AgentGate：参数、鉴权、费用；查无数据不报错', async () => {
  let sent;
  const ok = async (url, init) => {
    sent = { url, init };
    return Response.json({ ok: true, meta: { cost_usd: 0.05 }, data: { count: 1, items: [item('x', 10, 1, '')] } });
  };
  const r = await fetchCompetitorKeywords({ baseUrl: 'https://api.agentgate.top/', apiKey: 'sk_live_1', domain: 'a.com', fetchImpl: ok });
  assert.equal(sent.url, 'https://api.agentgate.top/v1/seo/bulk-data');
  assert.equal(sent.init.headers.Authorization, 'Bearer sk_live_1');
  assert.deepEqual(JSON.parse(sent.init.body), { domain: 'a.com', type: 'keywords', limit: 100 });
  assert.equal(r.costUsd, 0.05);
  assert.equal(r.items.length, 1);

  const none = async () => Response.json({ ok: false, error: { code: 'NO_DATA_FOUND' } }, { status: 404 });
  assert.deepEqual(await fetchCompetitorKeywords({ baseUrl: 'https://x', apiKey: 'k', domain: 'a.com', fetchImpl: none }), { items: [], costUsd: 0 });

  const broke = async () => Response.json({ ok: false, error: { code: 'INSUFFICIENT_BALANCE', message: 'Balance too low' } }, { status: 402 });
  await assert.rejects(fetchCompetitorKeywords({ baseUrl: 'https://x', apiKey: 'k', domain: 'a.com', fetchImpl: broke }), /402: Balance too low/);
});
