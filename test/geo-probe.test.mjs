import test from 'node:test';
import assert from 'node:assert/strict';
import { extractTopCitedUrls, runAiVisibilityProbe, selectProbePrompts } from '../src/geo-probe.mjs';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

test('selectProbePrompts：优先挑具体场景超长尾问句并去重', () => {
  const picked = selectProbePrompts({
    questionKeywords: [
      { query: 'what is seo', impressions: 500 },
      { query: 'how to choose waterproof dog collar for swimming', impressions: 120 },
      { query: 'best tofu cat litter for sensitive kittens', impressions: 90 },
    ],
    productKeywords: [
      { query: 'biodegradable tofu cat litter wholesale', impressions: 60, isHighIntentSpec: true },
    ],
    limit: 3,
  });
  assert.equal(picked.length, 3);
  assert.equal(picked[0].bucket, 'long_tail_question');
  assert.equal(picked[0].prompt, 'how to choose waterproof dog collar for swimming');
});

test('runAiVisibilityProbe：异步提交 -> 轮询 running -> succeeded 并提取被引用竞品 URL 榜', async () => {
  let polls = 0;
  const fetchImpl = async (url, init = {}) => {
    assert.equal(init.headers.Authorization, 'Bearer agy_test');
    if (url.endsWith('/v1/seo/ai-visibility')) {
      const body = JSON.parse(init.body);
      assert.deepEqual(body.prompts, ['best tofu cat litter for kittens']);
      assert.equal(body.brand, 'Acme Pet');
      assert.equal(body.domain, 'acmepet.com');
      return json({ ok: true, data: { job_id: 'job_123', status: 'running' } }, 202);
    }
    assert.match(url, /\/v1\/jobs\/job_123$/);
    polls++;
    if (polls === 1) return json({ ok: true, data: { job_id: 'job_123', status: 'running' } });
    return json({
      ok: true,
      meta: { cost_usd: 0.008, refunded_usd: 0.004 },
      data: {
        job_id: 'job_123',
        status: 'succeeded',
        brand: 'Acme Pet',
        domain: 'acmepet.com',
        answered: 2,
        not_answered: 1,
        brand_mention_rate: 0.5,
        domain_citation_rate: 0.5,
        by_engine: { chatgpt: { answered: 1, brand_mentioned: 1, domain_cited: 1 } },
        top_cited_domains: [{ domain: 'competitor.com', answers: 2 }],
        answers: [
          {
            prompt: 'best tofu cat litter for kittens',
            engine: 'chatgpt',
            answered: true,
            citations: [
              { url: 'https://competitor.com/guide-2026', title: '2026 Guide', domain: 'competitor.com' },
              { url: 'https://acmepet.com/tofu-litter', title: 'Acme Tofu', domain: 'acmepet.com' },
            ],
          },
          {
            prompt: 'best tofu cat litter for kittens',
            engine: 'perplexity',
            answered: true,
            citations: [
              { url: 'https://competitor.com/guide-2026', title: '2026 Guide', domain: 'competitor.com' },
            ],
          },
        ],
      },
    });
  };

  const res = await runAiVisibilityProbe({
    baseUrl: 'https://api.agentgate.top',
    apiKey: 'agy_test',
    prompts: ['best tofu cat litter for kittens'],
    brand: 'Acme Pet',
    domain: 'acmepet.com',
    pollIntervalMs: 1,
    fetchImpl,
    sleepImpl: async () => {},
  });

  assert.equal(polls, 2);
  assert.equal(res.costUsd, 0.008);
  assert.equal(res.refundedUsd, 0.004);
  assert.equal(res.topCitedUrls[0].url, 'https://competitor.com/guide-2026');
  assert.equal(res.topCitedUrls[0].citations, 2);
  assert.equal(res.topCitedUrls[0].isOwn, false);
  assert.equal(extractTopCitedUrls(res.answers, 'acmepet.com')[1].isOwn, true);
});

test('geo-probe CLI：不带 --prompts 也不带 --use-gsc-queries 时拒绝发送', async () => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  // 在临时目录里放一份 sites.json，避免依赖开发者本机的 sites.json
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-probe-'));
  fs.writeFileSync(path.join(dir, 'sites.json'), JSON.stringify([{ id: 'main-site', domain: 'example.com' }]));
  const script = fileURLToPath(new URL('../src/geo-probe.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script, 'main-site', '--dry-run'], { encoding: 'utf8', cwd: dir });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Nothing was sent/);
});
