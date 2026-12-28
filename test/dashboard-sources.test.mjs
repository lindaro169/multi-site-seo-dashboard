import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../dashboard/index.html', import.meta.url), 'utf8');
const between = (startMark, endMark) => {
  const a = html.indexOf(startMark);
  const b = html.indexOf(endMark, a);
  assert.ok(a > 0 && b > a, `dashboard/index.html 里找不到 ${startMark}`);
  return html.slice(a, b);
};

const ctx = vm.createContext({});
vm.runInContext(`${between('const SOURCE_KEYS', 'let sourceFilter')}
  ${between('const isErrStr', 'const bySite')}
  ${between('function siteSourceState(', 'function selectSource(')}
  ${between('const I18N', "let lang = localStorage")}
  this.api = { SOURCE_KEYS, summarizeSources, resolveSourceView, issueSource, I18N };`, ctx);
const { SOURCE_KEYS, resolveSourceView, issueSource, I18N } = ctx.api;
const plain = (v) => JSON.parse(JSON.stringify(v));
const summarizeSources = (...args) => plain(ctx.api.summarizeSources(...args));

const site = (domain, extra = {}) => ({
  siteId: domain, domain, gscDataSource: 'api', gscDailyDataSource: 'api', gscStatus: 'api:1_rows',
  ga4Status: 'ok', bingStatus: 'not_configured', bingAiCitations: null, cfBotsStatus: 'not_configured',
  clarityStatus: 'not_configured', clarityFrictionPagesCount: null, ...extra,
});

test('数据源状态：区分已接入、出错和未接入', () => {
  const st = summarizeSources([
    site('a.com'),
    site('b.com', { gscDataSource: 'error', gscStatus: 'error: HTTP 403', ga4Status: 'not_configured' }),
  ], { sites: [{ site_id: 'a.com' }] });
  assert.deepEqual(st.gsc, { ok: ['a.com'], err: ['b.com'], off: [], state: 'err' });
  assert.deepEqual(st.ga4, { ok: ['a.com'], err: [], off: ['b.com'], state: 'ok' });
  assert.deepEqual(st.cookieless.off, ['b.com']);
  assert.equal(st.bing.state, 'off');
  assert.equal(st.clarity.state, 'off');
});

test('数据源状态：旧缓存、收集端报错、Clarity 额度用完算出错；手动 Bing AI CSV 算有数据', () => {
  const st = summarizeSources([site('a.com', {
    gscDataSource: 'stale_cache', clarityStatus: 'Clarity quota reached', bingAiCitations: 0,
  })], { error: 'HTTP 401' });
  assert.equal(st.gsc.state, 'err');
  assert.equal(st.cookieless.state, 'err');
  assert.equal(st.clarity.state, 'err');
  assert.equal(st.bing.state, 'ok');
  assert.equal(summarizeSources([site('a.com')], null).cookieless.state, 'off');
});

test('筛选：未接入的来源不隐藏其他卡片，只展开接入步骤', () => {
  const states = summarizeSources([site('a.com')], null);
  assert.deepEqual(plain(resolveSourceView(states, 'all', null)), { active: 'all', panel: null });
  assert.deepEqual(plain(resolveSourceView(states, 'bing', null)), { active: 'all', panel: 'bing' });
  assert.deepEqual(plain(resolveSourceView(states, 'ga4', null)), { active: 'ga4', panel: null });
  assert.deepEqual(plain(resolveSourceView(states, 'ga4', 'bing')), { active: 'ga4', panel: 'bing' });
});

test('筛选：部分站没接入，或全部出错时，带出说明', () => {
  const partial = summarizeSources([site('a.com'), site('b.com', { ga4Status: 'not_configured' })], null);
  assert.equal(resolveSourceView(partial, 'ga4', null).panel, 'ga4');
  const failed = summarizeSources([site('a.com', { bingStatus: 'error: Bing HTTP 401' })], null);
  assert.deepEqual(plain(resolveSourceView(failed, 'bing', null)), { active: 'bing', panel: 'bing' });
});

test('优先行动按来源归类', () => {
  assert.equal(issueSource('bing_index_drop'), 'bing');
  assert.equal(issueSource('clarity_ux_friction'), 'clarity');
  assert.equal(issueSource('fake_traffic:datacenter_traffic'), 'cookieless');
  assert.equal(issueSource('decay_90d'), 'gsc');
});

test('每张卡片都标了数据源，且只用已知名称', () => {
  const cards = [...html.matchAll(/<section id="[\w-]+-card"[^>]*>/g)].map((m) => m[0]);
  assert.ok(cards.length >= 16);
  for (const tag of cards) assert.match(tag, /data-sources="/, tag);
  const used = new Set([...html.matchAll(/data-sources="([^"]*)"/g)].flatMap((m) => m[1].split(' ')).filter(Boolean));
  assert.deepEqual([...used].sort(), [...SOURCE_KEYS].sort());
});

test('每个数据源都有完整的中英文接入说明', () => {
  for (const lang of ['en', 'zh']) {
    for (const key of SOURCE_KEYS) {
      const src = I18N[lang].sources[key];
      assert.ok(src.name && src.desc && src.prompt && src.steps.length >= 3, `${lang}.${key}`);
      assert.match(src.url, /^https:\/\//);
    }
  }
});
