import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeBingAiPerformance, loadBingAiExports, mapColumns, parseBingAiExport, parseCsv, toIsoDate,
} from '../src/lib/bing-ai.mjs';

test('Bing AI CSV：BOM、引号逗号、CRLF、制表符分隔都能解析', () => {
  assert.deepEqual(parseCsv('﻿Grounding Query,Citations\r\n"best crm, small team",12\r\n'), [
    ['Grounding Query', 'Citations'],
    ['best crm, small team', '12'],
  ]);
  assert.deepEqual(parseCsv('Page\tCitations\nhttps://a.com/x\t3\n'), [['Page', 'Citations'], ['https://a.com/x', '3']]);
  assert.deepEqual(parseCsv('a,"he said ""hi"""\n'), [['a', 'he said "hi"']]);
});

test('Bing AI 列名按别名识别（英文 / 中文 / 大小写空格差异）', () => {
  assert.deepEqual(mapColumns(['Grounding Query', 'Intent', 'Topic', 'Citations', 'Citation Share']), {
    query: 0, intent: 1, topic: 2, citations: 3, citationShare: 4,
  });
  assert.deepEqual(mapColumns(['日期', '引用次数', '被引用页面数']), { date: 0, citations: 1, citedPages: 2 });
  assert.equal(toIsoDate('12/3/2026'), '2026-12-03');
  assert.equal(toIsoDate('2026/12/3'), '2026-12-03');
});

test('Bing AI 导出按列判断类型；百分比份额、千分位数字、表头前的标题行', () => {
  const q = parseBingAiExport('AI Performance export\nGrounding Query,Intent,Topic,Citations,Citation Share\nhow to pick a crm,Informational,CRM,"1,204",8.5%\n');
  assert.equal(q.kind, 'queries');
  assert.deepEqual(q.rows[0], { query: 'how to pick a crm', intent: 'Informational', topic: 'CRM', citations: 1204, citationShare: 0.085 });

  const p = parseBingAiExport('Page,Citations\nhttps://a.com/x,5\n');
  assert.equal(p.kind, 'pages');
  assert.equal(p.rows[0].citations, 5);

  const o = parseBingAiExport('Date,Citations,Cited Pages\n12/1/2026,10,4\n');
  assert.equal(o.kind, 'overview');
  assert.deepEqual(o.rows[0], { date: '2026-12-01', citations: 10, citedPages: 4 });

  assert.equal(parseBingAiExport('foo,bar\n1,2\n').kind, 'unknown');
});

test('Bing AI 分析：7 天环比掉 ≥30% 告警、低份额 query、问句、意图分布、头部集中度、导出过期', () => {
  const overviewRows = [];
  for (let i = 0; i < 14; i++) {
    overviewRows.push({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, citations: i < 7 ? 10 : 5, citedPages: 4 });
  }
  const queryRows = [
    { query: 'how to choose a crm', intent: 'Informational', topic: 'CRM', citations: 30, citationShare: 0.1 },
    { query: 'crm pricing', intent: 'Commercial', topic: 'CRM', citations: 10, citationShare: 0.6 },
    { query: 'How to choose a CRM', intent: null, topic: null, citations: 5, citationShare: 0.15 },
  ];
  const pageRows = ['a', 'b', 'c', 'd', 'e'].map((x, i) => ({ page: `https://a.com/${x}`, citations: i === 0 ? 80 : 5 }));

  const r = analyzeBingAiPerformance({ overviewRows, queryRows, pageRows, today: '2026-12-30' });
  assert.equal(r.available, true);
  assert.equal(r.totals.citations, 105);
  assert.equal(r.totals.avgCitedPages, 4);
  assert.equal(r.citations7d, 35);
  assert.equal(r.citationsPrev7d, 70);
  assert.equal(r.citationsDeltaPct7d, -0.5);
  assert.equal(r.citationDropAlert, true);
  assert.equal(r.staleDays, 16);
  assert.equal(r.stale, true);
  assert.equal(r.topQueries.length, 2, '同一 query 大小写不同应合并');
  assert.equal(r.topQueries[0].citations, 35);
  assert.deepEqual(r.lowShareQueries.map((q) => q.query), ['how to choose a crm']);
  assert.deepEqual(r.questionQueries.map((q) => q.query), ['how to choose a crm']);
  assert.equal(r.intents[0].name, 'Informational');
  assert.equal(r.concentrationRisk, true);

  assert.deepEqual(analyzeBingAiPerformance({}), { available: false });
});

test('Bing AI 读取 data/raw/<siteId>-bing-ai*.csv，xlsx 给出提示，其他站点文件不混入', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bing-ai-'));
  fs.writeFileSync(path.join(dir, 'site1-bing-ai-overview.csv'), 'Date,Citations,Cited Pages\n2026-12-01,3,2\n');
  fs.writeFileSync(path.join(dir, 'site1-bing-ai-queries.csv'), 'Grounding Query,Citations\nwhat is x,3\n');
  // Excel「Unicode 文本」另存为 UTF-16LE
  fs.writeFileSync(path.join(dir, 'site1-bing-ai-pages.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Page\tCitations\nhttps://a.com/\t3\n', 'utf16le')]));
  fs.writeFileSync(path.join(dir, 'site1-bing-ai-junk.csv'), 'foo,bar\n');
  fs.writeFileSync(path.join(dir, 'site2-bing-ai.xlsx'), 'binary');

  const s1 = loadBingAiExports(dir, 'site1');
  assert.equal(s1.status, 'manual_export');
  assert.equal(s1.overviewRows.length, 1);
  assert.equal(s1.queryRows[0].query, 'what is x');
  assert.equal(s1.pageRows[0].page, 'https://a.com/');
  assert.deepEqual(s1.unknownFiles, ['site1-bing-ai-junk.csv']);

  assert.equal(loadBingAiExports(dir, 'site2').status, 'xlsx_not_supported_export_csv');
  assert.equal(loadBingAiExports(dir, 'site3').status, 'no_export');
  fs.rmSync(dir, { recursive: true, force: true });
});
