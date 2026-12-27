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

const directTrackerSrc = fs.readFileSync(new URL('../snippets/tracker-direct.html', import.meta.url), 'utf8')
  .match(/<script>([\s\S]*)<\/script>/)[1];

test('直连版前端脚本（Shopify/WordPress/静态站）：发送到 /collect 且保持隐私过滤', () => {
  const u = new URL('https://www.example.com/blog/guide?utm_source=perplexity.ai');
  let sent = null;
  vm.runInNewContext(directTrackerSrc, {
    location: { hostname: u.hostname, pathname: u.pathname, search: u.search },
    document: { referrer: '' },
    screen: { width: 1280, height: 800 },
    URLSearchParams,
    Blob: class { constructor(parts, opts) { this.text = parts.join(''); this.type = opts?.type; } },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: { sendBeacon: (url, blob) => { sent = { url, type: blob.type, data: JSON.parse(blob.text) }; return true; } },
  });
  assert.equal(sent.url, 'https://stats.example.com/collect');
  assert.equal(sent.type, 'text/plain');
  assert.deepEqual(sent.data, { p: '/blog/guide', r: '', u: 'perplexity.ai', s: '1280x800' });
});

test('Vercel Serverless /api/s/t.js：转发 X-Forwarded-For、x-vercel-ip-country 与密钥', async () => {
  const { default: handler } = await import('../snippets/vercel-api/api/s/t.js');
  const prevEnv = { ...process.env };
  const prevFetch = globalThis.fetch;
  const calls = [];
  process.env.SITE_ID = 'v-site';
  process.env.SITE_DOMAIN = 'example.com';
  process.env.COLLECTOR_URL = 'https://c.example.workers.dev';
  process.env.COLLECTOR_INGEST_SECRET = 'vsec';
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 204 }); };

  let statusCode = 0;
  const res = { status: (c) => { statusCode = c; return { end: () => {}, json: (d) => d }; } };
  try {
    await handler({
      method: 'POST',
      headers: { host: 'www.example.com', 'x-forwarded-for': '8.8.8.8, 10.0.0.1', 'x-vercel-ip-country': 'GB', 'user-agent': 'UA' },
      body: { p: '/pricing' },
    }, res);
  } finally {
    globalThis.fetch = prevFetch;
    process.env = prevEnv;
  }
  assert.equal(statusCode, 204);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://c.example.workers.dev/ingest');
  assert.equal(calls[0].init.headers['X-Client-IP'], '8.8.8.8');
  assert.equal(calls[0].init.headers['X-Client-Country'], 'GB');
  assert.equal(calls[0].init.headers['X-Ingest-Secret'], 'vsec');
});

// Astro 版是 TypeScript 且依赖 cloudflare:workers：去掉仅有的几处类型标注、换成假的 env 后真正执行
async function loadAstroRoute(fakeEnv) {
  globalThis.__astroSnippetEnv = fakeEnv;
  const src = fs.readFileSync(new URL('../snippets/astro-workers/src/pages/s/t.ts', import.meta.url), 'utf8')
    .replace("import type { APIRoute } from 'astro';", '')
    .replace("import { env as workerEnv } from 'cloudflare:workers';", 'const workerEnv = globalThis.__astroSnippetEnv;')
    .replace(/ as any\b/g, '')
    .replace(/: (APIRoute|RequestInit)\b/g, '');
  return import(`data:text/javascript,${encodeURIComponent(src)}`);
}

test('Astro 版 /s/t：不读已移除的 locals.runtime，正常转发访问', async () => {
  const calls = [];
  const COLLECTOR = { fetch: async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 204 }); } };
  const { POST, prerender } = await loadAstroRoute({ ...env, COLLECTOR });
  // Astro 6 起读取 locals.runtime.env 会直接抛错
  const locals = { runtime: { get env() { throw new Error('removed in Astro v6'); }, get cf() { throw new Error('removed in Astro v6'); } } };
  const res = await POST({ request: req('https://www.example.com/s/t'), locals });
  assert.equal(prerender, false);
  assert.equal(res.status, 204);
  assert.equal(calls.length, 1);
  const h = calls[0].init.headers;
  assert.equal(h['X-Ingest-Secret'], 'sec');
  assert.equal(h['X-Site-Id'], 'main-site');
  assert.equal(h['X-Client-IP'], '1.2.3.4');
  assert.equal(h['X-Client-ASN'], '14061');
});
