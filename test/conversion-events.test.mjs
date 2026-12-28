import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import worker from '../collector/src/index.js';
import { buildEvent, cleanEventName } from '../collector/src/lib.js';

const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const base = { siteId: 'a', ip: '1.2.3.4', ua: SAFARI_MAC, country: 'DE', asn: 0, asOrg: '', secret: 's', now: Date.UTC(2026, 11, 22, 10) };

test('cleanEventName：只放行字母数字下划线连字符，最长 40', () => {
  assert.equal(cleanEventName('form_submit'), 'form_submit');
  assert.equal(cleanEventName('Click-CTA'), 'Click-CTA');
  assert.equal(cleanEventName(''), '');
  assert.equal(cleanEventName('a b'), '');
  assert.equal(cleanEventName('<script>'), '');
  assert.equal(cleanEventName('x'.repeat(41)), '');
  assert.equal(cleanEventName(42), '');
});

test('buildEvent：带事件名只返回转化事件，哈希与页面访问一致；非法事件名丢弃，不当成页面访问', async () => {
  const view = await buildEvent({ ...base, body: { p: '/pricing' } });
  const conv = await buildEvent({ ...base, body: { p: '/contact?token=x', e: 'form_submit' } });
  assert.equal(conv.event_name, 'form_submit');
  assert.equal(conv.path, '/contact');
  assert.equal(conv.visitor_hash, view.visitor_hash);
  assert.equal(conv.country, 'DE');
  assert.equal(conv.source, undefined);
  assert.equal(await buildEvent({ ...base, body: { p: '/', e: 'bad name!' } }), null);
  assert.equal(await buildEvent({ ...base, body: { p: '/', e: '' } }), null);
  assert.equal(await buildEvent({ ...base, ua: 'Googlebot/2.1', body: { p: '/', e: 'form_submit' } }), null);
});

test('POST /ingest：事件写入 custom_events，不写 page_events', async () => {
  const sql = [];
  const db = { prepare: (q) => ({ bind: (...args) => ({ run: async () => { sql.push({ q, args }); return {}; } }) }) };
  const post = (body) => worker.fetch(new Request('https://c.example/ingest', {
    method: 'POST',
    headers: { 'X-Ingest-Secret': 'sec', 'X-Site-Id': 'a', 'X-Client-UA': SAFARI_MAC, 'X-Client-IP': '1.2.3.4', 'X-Client-Country': 'US' },
    body: JSON.stringify(body),
  }), { DB: db, INGEST_SECRET: 'sec', HASH_SECRET: 's' });

  assert.equal((await post({ p: '/contact', e: 'form_submit' })).status, 204);
  assert.match(sql[0].q, /INTO custom_events/);
  assert.equal(sql[0].args[3], 'form_submit');
  assert.equal(sql[0].args[4], '/contact');

  assert.equal((await post({ p: '/contact', e: 'no good' })).status, 204);
  assert.equal(sql.length, 1);

  assert.equal((await post({ p: '/contact' })).status, 204);
  assert.match(sql[1].q, /INTO page_events/);
});

test('GET /api/stats：返回事件汇总，转化路径取同一天同一访客的页面并去掉连续重复', async () => {
  const batched = [];
  const db = {
    prepare: (q) => ({
      bind: (...args) => ({
        all: async () => {
          if (/FROM page_events WHERE day >= \?1 GROUP BY site_id`/.test(q) || /COUNT\(\*\) AS pv/.test(q)) return { results: [{ site_id: 'a', pv: 10, uv: 4, datacenter_pv: 0, ai_visitors: 1 }] };
          if (/GROUP BY site_id, source ORDER BY visitors DESC/.test(q) && !/is_ai_source = 1/.test(q)) {
            return { results: [{ site_id: 'a', source: 'search', visitors: 2, views: 5 }, { site_id: 'a', source: 'ai:chatgpt', visitors: 1, views: 3 }, { site_id: 'a', source: 'direct', visitors: 1, views: 2 }] };
          }
          if (/GROUP BY site_id, referrer_host ORDER BY visitors DESC/.test(q)) {
            return { results: [{ site_id: 'a', host: 'google.com', visitors: 2, views: 5 }, { site_id: 'a', host: 'chatgpt.com', visitors: 1, views: 3 }] };
          }
          if (/GROUP BY site_id, event_name/.test(q)) return { results: [{ site_id: 'a', event_name: 'form_submit', n: 3, visitors: 2 }] };
          if (/FROM custom_events/.test(q)) return { results: [{ site_id: 'a', day: '2026-12-22', visitor_hash: 'h1', event_name: 'form_submit', country: 'DE', created_at: 1766400000 }] };
          return { results: [] };
        },
        args, q,
      }),
    }),
    batch: async (stmts) => {
      batched.push(...stmts);
      return [{ results: [{ path: '/', source: 'ai:chatgpt', created_at: 1766400000 - 95 }, { path: '/pricing', source: 'direct' }, { path: '/pricing', source: 'direct' }, { path: '/contact', source: 'direct' }] }];
    },
  };
  const res = await worker.fetch(
    new Request('https://c.example/api/stats?days=7', { headers: { Authorization: 'Bearer tok' } }),
    { DB: db, STATS_TOKEN: 'tok' },
  );
  assert.equal(res.status, 200);
  const site = (await res.json()).sites[0];
  assert.deepEqual(site.sources, [
    { source: 'search', visitors: 2, views: 5 },
    { source: 'ai:chatgpt', visitors: 1, views: 3 },
    { source: 'direct', visitors: 1, views: 2 },
  ]);
  assert.deepEqual(site.top_referrers, [
    { host: 'google.com', visitors: 2, views: 5 },
    { host: 'chatgpt.com', visitors: 1, views: 3 },
  ]);
  assert.deepEqual(site.events, [{ name: 'form_submit', count: 3, visitors: 2 }]);
  assert.equal(site.conversion_paths.length, 1);
  assert.deepEqual(site.conversion_paths[0], {
    event: 'form_submit', at: new Date(1766400000 * 1000).toISOString(), country: 'DE',
    landing_source: 'ai:chatgpt', seconds_to_event: 95, pages: ['/', '/pricing', '/contact'],
  });
  assert.deepEqual(batched[0].args, ['a', '2026-12-22', 'h1']);
});

// ---- 前端脚本 ----
function load(file) {
  return fs.readFileSync(new URL(`../snippets/${file}`, import.meta.url), 'utf8').match(/<script>([\s\S]*)<\/script>/)[1];
}

function run(src, href, { referrer = '', spa = true } = {}) {
  const u = new URL(href);
  const sent = [];
  const location = { hostname: u.hostname, pathname: u.pathname, search: u.search, protocol: u.protocol, host: u.host };
  const listeners = {};
  const window = {};
  const history = { pushState(_s, _t, url) { const n = new URL(url, href); location.pathname = n.pathname; location.search = n.search; } };
  const ctx = {
    window, location, history, document: { referrer }, screen: { width: 1440, height: 900 }, URLSearchParams,
    Blob: class { constructor(parts) { this.text = parts.join(''); } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { sendBeacon: (url, blob) => { sent.push({ url, data: JSON.parse(blob.text) }); return true; } },
    addEventListener: (n, f) => { listeners[n] = f; },
  };
  if (!spa) { delete ctx.history; delete ctx.addEventListener; }
  vm.runInNewContext(src, ctx);
  return { sent, window, history, location, listeners };
}

for (const file of ['tracker.html', 'tracker-direct.html']) {
  const src = load(file);

  test(`${file}：单页应用 pushState 跳转记一次新访问，同一路径不重复，来源写上一页`, () => {
    const { sent, history } = run(src, 'https://example.com/?utm_source=chatgpt.com', { referrer: 'https://x.org/' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].data.r, 'https://x.org/');
    assert.equal(sent[0].data.u, 'chatgpt.com');
    history.pushState({}, '', '/pricing?plan=a');
    history.pushState({}, '', '/pricing?plan=b');
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1].data, { p: '/pricing', s: '1440x900', r: 'https://example.com/', u: '' });
  });

  test(`${file}：popstate 回退也记录`, () => {
    const { sent, location, listeners } = run(src, 'https://example.com/a');
    location.pathname = '/b';
    listeners.popstate();
    assert.equal(sent.length, 2);
    assert.equal(sent[1].data.p, '/b');
  });

  test(`${file}：seoProbe 发转化事件，只带路径、屏幕和事件名`, () => {
    const { sent, window } = run(src, 'https://example.com/contact?x=1', { referrer: 'https://x.org/' });
    window.seoProbe('form_submit');
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1].data, { p: '/contact', s: '1440x900', e: 'form_submit' });
    window.seoProbe(undefined);
    assert.equal(sent.length, 2);
  });

  test(`${file}：其他域名下 seoProbe 是空函数，不报错也不发送；敏感页不发事件`, () => {
    const other = run(src, 'http://localhost:4321/');
    other.window.seoProbe('form_submit');
    assert.equal(other.sent.length, 0);
    const sensitive = run(src, 'https://example.com/login?token=abc');
    sensitive.window.seoProbe('form_submit');
    assert.equal(sensitive.sent.length, 0);
  });

  test(`${file}：没有 history 和 addEventListener 的环境也能正常发首次访问`, () => {
    assert.equal(run(src, 'https://example.com/', { spa: false }).sent.length, 1);
  });
}
