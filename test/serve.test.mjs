import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/serve.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-'));
for (const [file, body] of Object.entries({
  'dashboard/index.html': '<h1>ok</h1>',
  'src/lib/site-brief.mjs': 'export {}',
  'src/lib/geo-brief.mjs': 'export {}',
  'src/lib/google.mjs': 'export {}',
  'data/latest/overview.json': '[]',
  'data/raw/a-gsc-90d.json': '[]',
  '.env': 'KEY=secret',
  'sites.json': '[]',
  'service-account.json': '{}',
})) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), body);
}

// 用 http.request 原样发送路径：fetch 会先把 ".." 归一化掉，测不到穿越
const get = (port, urlPath, headers = {}) => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port, path: urlPath, headers }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject).end();
});

async function withServer(fn) {
  const server = await startServer({ root, port: 0 });
  try {
    await fn(server.address().port, server.address().address);
  } finally {
    server.close();
  }
}

test('serve：只监听本机，看板和 data/latest 可读', () => withServer(async (port, address) => {
  assert.equal(address, '127.0.0.1');
  assert.equal((await get(port, '/dashboard/')).body, '<h1>ok</h1>');
  const data = await get(port, '/data/latest/overview.json');
  assert.equal(data.status, 200);
  assert.match(data.headers['content-type'], /application\/json/);
  assert.equal((await get(port, '/src/lib/geo-brief.mjs')).status, 200);
  const brief = await get(port, '/src/lib/site-brief.mjs');
  assert.equal(brief.status, 200);
  assert.match(brief.headers['content-type'], /text\/javascript/);
  assert.equal((await get(port, '/src/lib/google.mjs')).status, 404);
  for (const from of ['/', '/dashboard']) {
    assert.equal((await get(port, from)).headers.location, '/dashboard/');
  }
}));

test('serve：密钥、配置和其他文件一律 404', () => withServer(async (port) => {
  for (const urlPath of [
    '/.env', '/sites.json', '/service-account.json', '/data/raw/a-gsc-90d.json',
    '/data/latest/../../.env', '/data/latest/%2e%2e%2f%2e%2e%2f.env', '/data/latest/..%5c..%5c.env',
    '/data/latest/', '/data/latest/missing.json', '/%E0%A4%A',
  ]) {
    const res = await get(port, urlPath);
    assert.equal(res.status, 404, urlPath);
    assert.doesNotMatch(res.body, /secret/, urlPath);
  }
}));

test('serve：非本机域名的 Host 被拒绝（防 DNS 重绑定）', () => withServer(async (port) => {
  assert.equal((await get(port, '/data/latest/overview.json', { host: 'evil.example' })).status, 403);
  assert.equal((await get(port, '/dashboard/', { host: `localhost:${port}` })).status, 200);
}));

test('serve：端口被占用时顺延到下一个空闲端口', async () => {
  const busy = await startServer({ root, port: 0 });
  const { port } = busy.address();
  let next;
  try {
    next = await startServer({ root, port });
    assert.ok(next.address().port > port);
    assert.equal((await get(next.address().port, '/dashboard/')).status, 200);
  } finally {
    busy.close();
    next?.close();
  }
});

test('dashboard：提供显式的 English / 中文 双按钮、GSC 趋势图、站点筛选器、Top 5 优先动作与分组视图', () => {
  const html = fs.readFileSync(new URL('../dashboard/index.html', import.meta.url), 'utf8');
  assert.match(html, /data-lang="en"[^>]*>English<\/button>/);
  assert.match(html, /data-lang="zh"[^>]*>中文<\/button>/);
  assert.doesNotMatch(html, /id="lang-toggle"/);
  assert.match(html, /tbody class="site-group"/);
  assert.match(html, /id="gsc-chart-card"/);
  assert.match(html, /id="site-bar"/);
  assert.match(html, /id="actions-card"/);
  assert.match(html, /id="status-banner"/);
  assert.match(html, /id="snapshot-meta"/);
  assert.match(html, /id="opportunities-card"/);
  assert.match(html, /id="opp-tablist"/);
  assert.match(html, /id="opp-search"/);
  assert.match(html, /id="onboarding-empty"/);
  assert.match(html, /id="kpi-cookieless"/);
  assert.match(html, /single-site-mode/);
  assert.match(html, /ResizeObserver/);
  assert.match(html, /id="optimizations-card"/);
  assert.match(html, /optimizations\.json/);
  assert.match(html, /id="ai-unified-card"/);
  assert.match(html, /id="overview-sort-status"/);
  assert.match(html, /command="--sort"/);
  assert.match(html, /thChannels/);
  assert.match(html, /thReferrers/);
  assert.match(html, /thCountries/);
  assert.match(html, /URLSearchParams\(location\.search\)\.get\('site'\)/);
  assert.match(html, /gsc-daily\.json/);
  assert.match(html, /直接访问/);
  assert.match(html, /id="site-not-found"/);
  assert.match(html, /id="copy-status"/);
  assert.match(html, /data-edge-filter="zero"/);
  assert.match(html, /promptDecayPage/);
  assert.match(html, /gscDataThrough/);
  assert.match(html, /7–20 极低点击/);
});
