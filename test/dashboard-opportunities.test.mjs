import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../dashboard/index.html', import.meta.url), 'utf8');

// 看板是单文件页面：取出两段纯逻辑，在独立环境里执行
function extract(startMark, endMark) {
  const a = html.indexOf(startMark);
  const b = html.indexOf(endMark, a);
  assert.ok(a > 0 && b > a, `dashboard/index.html 里找不到 ${startMark}`);
  return html.slice(a, b);
}
const ctx = vm.createContext({
  lang: 'en',
  I18N: { en: {
    issueLabels: { striking_distance_8_20: 'Striking' },
    promptNoPage: '{domain} (no page recorded)',
    promptKwLine: '"{query}": {imp}/{clk}/{pos}',
    promptKwDecayLine: '"{query}": {prevClk}->{clk}',
    promptKwMore: '+{n} more',
    promptAuditGroup: 'GROUP {page} {issueLabel}\n{list}',
    promptBatch: 'BATCH {n} {issueLabel}\n{list}\n{bodyCheck}',
    promptBodyCheck: 'CHECK BODY',
    optConfounders: { same_page_changes: 'same {n}', other_site_changes: 'other {n}', low_sample: 'low {before}/{after}', site_wide_shift: 'shift {pct}' },
  } },
  fmtNum: String,
  promptForIssue: (i) => `SINGLE ${i.query}`,
});
vm.runInContext(`${extract('function groupOppByPage(', 'function renderOpportunitiesCard(')}
  this.api = { groupOppByPage, promptForOppPage, promptForOppBatch, confounderText };`, ctx);
const { groupOppByPage, promptForOppPage, promptForOppBatch, confounderText } = ctx.api;

const row = (page, query, impressions, extra = {}) => ({
  siteId: 's', domain: 's.com', issueType: 'striking_distance_8_20', page, query, impressions, clicks: 1, position: 10, ...extra,
});

test('关键词机会：同一页面合并成一行，按总曝光排序，取最好排名', () => {
  const groups = groupOppByPage([
    row('https://s.com/a', 'a1', 30), row('https://s.com/b', 'b1', 20, { position: 9 }), row('https://s.com/b', 'b2', 40, { position: 12 }),
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].page, 'https://s.com/b');
  assert.equal(groups[0].impressions, 60);
  assert.equal(groups[0].clicks, 2);
  assert.equal(groups[0].position, 9);
  assert.equal(groups[0].items[0].query, 'b2');
});

test('关键词机会：不同站点的同名路径不会混在一起；衰减按丢失点击排序', () => {
  assert.equal(groupOppByPage([row('/', 'x', 1), row('/', 'x', 1, { siteId: 't', domain: 't.com' })]).length, 2);
  const decay = groupOppByPage([
    row('/a', 'a', 0, { issueType: 'decay_90d', clicks: 0, prevClicks: 1, prevImpressions: 900, position: null, vanished: true }),
    row('/b', 'b', 5, { issueType: 'decay_90d', clicks: 0, prevClicks: 8, prevImpressions: 50 }),
  ]);
  assert.equal(decay[0].page, '/b');
  assert.equal(decay[1].position, null);
  assert.equal(decay[1].vanished, true);
});

test('关键词机会：整批提示词包含每个页面，每页最多 5 个词，关键词里的特殊字符原样保留', () => {
  const groups = groupOppByPage([
    ...Array.from({ length: 7 }, (_, k) => row('https://s.com/a', `q${k}`, 100 - k)),
    row('https://s.com/b', "cost $& {page} $1", 10),
  ]);
  const text = promptForOppBatch(groups);
  assert.match(text, /^BATCH 2 Striking/);
  assert.ok(text.includes('1. https://s.com/a') && text.includes('2. https://s.com/b'));
  assert.ok(text.includes('"q4"') && !text.includes('"q5"') && text.includes('+2 more'));
  assert.ok(text.includes('"cost $& {page} $1"'));
});

test('关键词机会：单个词沿用原提示词，多个词合并成一条', () => {
  const [multi, single] = groupOppByPage([row('/a', 'a1', 9), row('/a', 'a2', 8), row('/b', 'b1', 1)]);
  assert.equal(promptForOppPage(single), 'SINGLE b1');
  assert.match(promptForOppPage(multi), /^GROUP \/a Striking\n- "a1": 9\/1\/10\n- "a2"/);
});

test('AI 提示词都带“对照正文”要求；中英文模板齐全', () => {
  const [multi] = groupOppByPage([row('/a', 'a1', 9), row('/a', 'a2', 8)]);
  assert.ok(promptForOppPage(multi).endsWith('\nCHECK BODY'));
  assert.ok(promptForOppBatch([multi]).endsWith('\nCHECK BODY'));
  assert.equal(html.match(/promptBodyCheck: '/g).length, 2);
  assert.equal(html.match(/\{bodyCheck\}/g).length, 2);
  assert.equal(html.match(/optConfounders: \{/g).length, 2);
});

test('复查提醒：按类型显示，不认识的类型用原文', () => {
  const o = { baseline: { impressions: 30 }, review: { post: { impressions: 240 }, delta: { siteClickDeltaPct: 0.6 } } };
  assert.equal(confounderText({ type: 'same_page_changes', count: 2 }, o), 'same 2');
  assert.equal(confounderText({ type: 'other_site_changes', entries: [1, 2, 3] }, o), 'other 3');
  assert.equal(confounderText({ type: 'low_sample' }, o), 'low 30/240');
  assert.equal(confounderText({ type: 'site_wide_shift' }, o), 'shift +60%');
  assert.equal(confounderText({ type: 'new_type', message: 'raw' }, o), 'raw');
});
