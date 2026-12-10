import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { onRequestPost } from '../snippets/pages-functions/functions/s/t.js';

const env = { SITE_ID: 'main-site', SITE_DOMAIN: 'example.com', COLLECTOR_INGEST_SECRET: 'sec', COLLECTOR_URL: 'https://c.example.workers.dev' };

function req(url, body = '{"p":"/"}') {
  const r = new Request(url, {
    method: 'POST', body,
    headers: { 'CF-Connecting-IP': '1.2.3.4', 'User-Agent': 'UA', 'CF-IPCountry': 'DE' },
  });
  // Cloudflare 运行时会在 request.cf 上提供访客网络信息
  Object.defineProperty(r, 'cf', { value: { asn: 14061, asOrganization: 'DIGITALOCEAN-ASN' } });
  return r;
}

test('/s/t：正式域名把访问连同 IP/UA/国家转发给收数服务', async () => {
  const calls = [];
  const COLLECTOR = { fetch: async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 204 }); } };
  const res = await onRequestPost({ request: req('https://www.example.com/s/t'), env: { ...env, COLLECTOR } });
  assert.equal(res.status, 204);
  assert.equal(calls.length, 1);
  const h = calls[0].init.headers;
  assert.equal(h['X-Ingest-Secret'], 'sec');
  assert.equal(h['X-Client-IP'], '1.2.3.4');
  assert.equal(h['X-Client-Country'], 'DE');
  assert.equal(h['X-Site-Id'], 'main-site');
  assert.equal(h['X-Client-ASN'], '14061');
  assert.equal(h['X-Client-AS-Org'], 'DIGITALOCEAN-ASN');
});

test('/s/t：本地和预览域名不转发', async () => {
  let called = false;
  const COLLECTOR = { fetch: async () => { called = true; } };
  const res = await onRequestPost({ request: req('http://localhost:4321/s/t'), env: { ...env, COLLECTOR } });
  assert.deepEqual(await res.json(), { disabled: true });
  assert.equal(called, false);
});

test('/s/t：收数服务挂了也不影响网站', async () => {
  const COLLECTOR = { fetch: async () => { throw new Error('down'); } };
  const res = await onRequestPost({ request: req('https://example.com/s/t'), env: { ...env, COLLECTOR } });
  assert.equal(res.status, 204);
});

// 前端脚本：在模拟浏览器里执行，返回发出去的数据（没发返回 null）
const trackerSrc = fs.readFileSync(new URL('../snippets/tracker.html', import.meta.url), 'utf8')
  .match(/<script>([\s\S]*)<\/script>/)[1];

function runTracker(href, { referrer = '', store = {} } = {}) {
  const u = new URL(href);
  let sent = null;
  const ctx = {
    location: { hostname: u.hostname, pathname: u.pathname, search: u.search },
    document: { referrer },
    screen: { width: 1440, height: 900 },
    URLSearchParams,
    Blob: class { constructor(parts) { this.text = parts.join(''); } },
    localStorage: {
      getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; },
    },
    navigator: { sendBeacon: (url, blob) => { sent = { url, data: JSON.parse(blob.text) }; return true; } },
  };
  vm.runInNewContext(trackerSrc, ctx);
  return { sent, store };
}

test('前端脚本：正式域名发送路径、来源、utm、屏幕，不带查询参数', () => {
  const { sent } = runTracker('https://www.example.com/pricing?utm_source=chatgpt.com', { referrer: 'https://x.org/' });
  assert.equal(sent.url, '/s/t');
  assert.deepEqual(sent.data, { p: '/pricing', r: 'https://x.org/', u: 'chatgpt.com', s: '1440x900' });
});

test('前端脚本：其他域名、后台、敏感参数都不发', () => {
  assert.equal(runTracker('http://localhost:4321/').sent, null);
  assert.equal(runTracker('https://example.com/admin/orders').sent, null);
  assert.equal(runTracker('https://example.com/login?token=abc').sent, null);
  assert.equal(runTracker('https://example.com/verify?email=a@b.com').sent, null);
});

test('前端脚本：?internal=1 之后自己人不计数，?internal=0 恢复', () => {
  const store = {};
  assert.equal(runTracker('https://example.com/?internal=1', { store }).sent, null);
  assert.equal(runTracker('https://example.com/blog', { store }).sent, null);
  assert.notEqual(runTracker('https://example.com/?internal=0', { store }).sent, null);
});
