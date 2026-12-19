import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../collector/src/index.js';
import { matchAllowedOrigin, parseAllowedOrigins } from '../collector/src/lib.js';

const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

test('parseAllowedOrigins：同时支持逗号对和 JSON，并自动匹配 www 与裸域', () => {
  assert.equal(parseAllowedOrigins('').size, 0);
  const map1 = parseAllowedOrigins('shop-a=https://shopa.com,blog-b=https://www.blogb.org');
  assert.deepEqual(matchAllowedOrigin('https://shopa.com', map1), { siteId: 'shop-a', siteHost: 'shopa.com' });
  assert.deepEqual(matchAllowedOrigin('https://www.shopa.com', map1), { siteId: 'shop-a', siteHost: 'shopa.com' });
  assert.deepEqual(matchAllowedOrigin('https://blogb.org', map1), { siteId: 'blog-b', siteHost: 'blogb.org' });
  assert.equal(matchAllowedOrigin('https://evil.com', map1), null);

  const map2 = parseAllowedOrigins('{"site-x":"https://xsite.io"}');
  assert.deepEqual(matchAllowedOrigin('https://www.xsite.io', map2), { siteId: 'site-x', siteHost: 'xsite.io' });
});

test('POST /collect 与 OPTIONS /collect：默认关闭；命中白名单后直连入库并自动记录 CF ASN 与国家', async () => {
  const inserted = [];
  const mockDb = {
    prepare: () => ({
      bind: (...args) => ({ run: async () => { inserted.push(args); return { success: true }; } }),
    }),
  };

  // 未配置 ALLOWED_ORIGINS 时拒绝直连
  const denied = await worker.fetch(
    new Request('https://collector.example.workers.dev/collect', {
      method: 'POST',
      headers: { Origin: 'https://shopa.com', 'User-Agent': SAFARI_MAC },
      body: JSON.stringify({ p: '/products/collar', r: 'https://chatgpt.com/' }),
    }),
    { DB: mockDb, HASH_SECRET: 'hash-sec' }
  );
  assert.equal(denied.status, 403);
  assert.equal(inserted.length, 0);

  const env = { DB: mockDb, HASH_SECRET: 'hash-sec', ALLOWED_ORIGINS: 'shop-a=https://shopa.com' };

  // CORS 预检放行
  const preflight = await worker.fetch(
    new Request('https://collector.example.workers.dev/collect', { method: 'OPTIONS', headers: { Origin: 'https://www.shopa.com' } }),
    env
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://www.shopa.com');

  // 白名单站点直连上报，自动读取 Cloudflare 原生国家与机房 ASN
  const req = new Request('https://collector.example.workers.dev/collect', {
    method: 'POST',
    headers: {
      Origin: 'https://www.shopa.com',
      'CF-Connecting-IP': '1.2.3.4',
      'CF-IPCountry': 'US',
      'User-Agent': SAFARI_MAC,
      'Content-Type': 'text/plain',
    },
    body: JSON.stringify({ p: '/products/collar?utm_source=chatgpt.com', r: '', u: 'chatgpt.com', s: '1440x900' }),
  });
  Object.defineProperty(req, 'cf', { value: { asn: 14061, asOrganization: 'DIGITALOCEAN-ASN' } });

  const okRes = await worker.fetch(req, env);
  assert.equal(okRes.status, 204);
  assert.equal(okRes.headers.get('Access-Control-Allow-Origin'), 'https://www.shopa.com');
  assert.equal(inserted.length, 1);
  // site_id, day, visitor_hash, path, source, referrer_host, is_ai_source, country, os_browser, screen, created_at, asn, as_org, is_datacenter
  assert.equal(inserted[0][0], 'shop-a');
  assert.equal(inserted[0][3], '/products/collar');
  assert.equal(inserted[0][4], 'ai:chatgpt');
  assert.equal(inserted[0][6], 1);
  assert.equal(inserted[0][7], 'US');
  assert.equal(inserted[0][11], 14061);
  assert.equal(inserted[0][13], 1);
});
