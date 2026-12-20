// Bing Webmaster Tools「AI Performance」报告（Copilot / Bing AI 摘要 / 合作方 AI 答案里的引用）。
// Bing Webmaster API 没有这份报告的接口，只能在网页上导出 CSV：
//   概览（Date, Citations, Cited Pages）、Grounding queries（Grounding Query, Intent, Topic, Citations, Citation Share）、
//   Pages（Page, Citations）。导出列名会随版本和界面语言变化，所以按别名识别列，按列判断文件类型。
import fs from 'node:fs';
import path from 'node:path';
import { QUESTION_REGEX } from './gsc-rules.mjs';

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '');

const COLUMN_ALIASES = {
  date: ['date', 'day', '日期'],
  citations: ['citations', 'totalcitations', 'citationcount', 'citationscount', '引用', '引用次数', '引用数', '总引用数'],
  citedPages: ['citedpages', 'averagecitedpages', 'avgcitedpages', '被引用页面', '被引用页面数', '引用页面', '引用页面数', '平均被引用页面数'],
  query: ['groundingquery', 'groundingqueries', 'query', 'queries', '依据查询', '基础查询', '查询'],
  page: ['page', 'pages', 'url', 'pageurl', '页面', '网址'],
  intent: ['intent', 'queryintent', '意图'],
  topic: ['topic', 'querytopic', '主题'],
  citationShare: ['citationshare', 'shareofcitations', 'citationsshare', '引用份额', '引用占比', '引用比例'],
};

/** 把表头映射到标准字段名；识别不了的列忽略 */
export function mapColumns(header = []) {
  const map = {};
  header.forEach((h, i) => {
    const key = norm(h);
    for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
      if (map[field] === undefined && aliases.includes(key)) map[field] = i;
    }
  });
  return map;
}

/** 最小 CSV 解析：支持 BOM、引号转义、CRLF，分隔符按首行自动识别（逗号 / 制表符 / 分号） */
export function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  // 表头前可能有标题行，按前 5 行统计分隔符出现次数
  const head = src.split(/\r?\n/, 5).join('\n');
  const delimiter = [',', '\t', ';']
    .map((d) => [d, head.split(d).length])
    .sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

function toNumber(raw) {
  const s = String(raw ?? '').trim().replace(/[,\s]/g, '');
  if (!s || s === '-' || s === '--') return null;
  const n = Number(s.replace(/%$/, ''));
  if (!Number.isFinite(n)) return null;
  return s.endsWith('%') ? n / 100 : n;
}

/** 份额统一成 0–1：带 % 或大于 1 的按百分数处理 */
function toShare(raw) {
  const n = toNumber(raw);
  if (n === null) return null;
  return n > 1 ? n / 100 : n;
}

/** 支持 2026-12-01、2026/12/1、12/1/2026（Bing 英文界面默认 M/D/YYYY） */
export function toIsoDate(raw) {
  const s = String(raw || '').trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return '';
}

/** 解析一份导出，按列判断类型：有 query → queries；有 page → pages；有 date → overview */
export function parseBingAiExport(text) {
  const rows = parseCsv(text);
  if (rows.length === 0) return { kind: 'unknown', rows: [] };
  // 部分导出在表头前有标题行，取前 5 行里能识别出 citations 列的那一行做表头
  const headerIdx = rows.slice(0, 5).findIndex((r) => mapColumns(r).citations !== undefined);
  if (headerIdx < 0) return { kind: 'unknown', rows: [] };
  const col = mapColumns(rows[headerIdx]);
  const body = rows.slice(headerIdx + 1);
  const get = (r, f) => (col[f] === undefined ? undefined : r[col[f]]);

  if (col.query !== undefined) {
    return {
      kind: 'queries',
      rows: body.map((r) => ({
        query: String(get(r, 'query') || '').trim(),
        intent: String(get(r, 'intent') || '').trim() || null,
        topic: String(get(r, 'topic') || '').trim() || null,
        citations: toNumber(get(r, 'citations')) ?? 0,
        citationShare: toShare(get(r, 'citationShare')),
      })).filter((r) => r.query),
    };
  }
  if (col.page !== undefined) {
    return {
      kind: 'pages',
      rows: body.map((r) => ({
        page: String(get(r, 'page') || '').trim(),
        citations: toNumber(get(r, 'citations')) ?? 0,
      })).filter((r) => r.page),
    };
  }
  if (col.date !== undefined) {
    return {
      kind: 'overview',
      rows: body.map((r) => ({
        date: toIsoDate(get(r, 'date')),
        citations: toNumber(get(r, 'citations')) ?? 0,
        citedPages: toNumber(get(r, 'citedPages')),
      })).filter((r) => r.date),
    };
  }
  return { kind: 'unknown', rows: [] };
}

/** Excel 另存的 CSV 常是 UTF-16LE，按 BOM 解码 */
function readText(file) {
  const buf = fs.readFileSync(file);
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  return buf.toString('utf8');
}

/** 读取 data/raw/<siteId>-bing-ai*.csv|tsv|txt，同类多份按行合并（overview 同日去重取后者） */
export function loadBingAiExports(rawDir, siteId) {
  let files = [];
  try { files = fs.readdirSync(rawDir); } catch { return { status: 'no_export', files: [] }; }
  const prefix = `${siteId}-bing-ai`;
  const mine = files.filter((f) => f.startsWith(prefix)).sort();
  const textFiles = mine.filter((f) => /\.(csv|tsv|txt)$/i.test(f));
  if (textFiles.length === 0) {
    return { status: mine.some((f) => /\.xlsx?$/i.test(f)) ? 'xlsx_not_supported_export_csv' : 'no_export', files: mine };
  }
  const out = { overviewRows: [], queryRows: [], pageRows: [], files: [], unknownFiles: [] };
  const byDate = new Map();
  for (const f of textFiles) {
    const parsed = parseBingAiExport(readText(path.join(rawDir, f)));
    if (parsed.kind === 'unknown') { out.unknownFiles.push(f); continue; }
    out.files.push({ file: f, kind: parsed.kind, rows: parsed.rows.length });
    if (parsed.kind === 'overview') parsed.rows.forEach((r) => byDate.set(r.date, r));
    if (parsed.kind === 'queries') out.queryRows.push(...parsed.rows);
    if (parsed.kind === 'pages') out.pageRows.push(...parsed.rows);
  }
  out.overviewRows = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  out.status = out.files.length ? 'manual_export' : 'unrecognized_columns';
  return out;
}

function sumBy(rows, keyFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    if (!k) continue;
    m.set(k, (m.get(k) || 0) + r.citations);
  }
  return m;
}

function shareList(map, total, limit = 10) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, citations]) => ({ name, citations, share: total > 0 ? Number((citations / total).toFixed(3)) : 0 }));
}

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/**
 * 汇总 AI Performance：总引用、日均被引页面、近 7 天环比、意图/主题分布、头部页面集中度、
 * 低引用份额（被竞品抢走）的 grounding query、问句型 query（可做 FAQ）。
 */
export function analyzeBingAiPerformance({ overviewRows = [], queryRows = [], pageRows = [], today = new Date().toISOString().slice(0, 10) } = {}) {
  const hasData = overviewRows.length + queryRows.length + pageRows.length > 0;
  if (!hasData) return { available: false };

  const daily = [...overviewRows].sort((a, b) => a.date.localeCompare(b.date));
  const latestDate = daily.length ? daily[daily.length - 1].date : null;
  const sumCitations = (rows) => rows.reduce((s, r) => s + r.citations, 0);

  const totalCitations = daily.length ? sumCitations(daily) : sumCitations(pageRows.length ? pageRows : queryRows);
  const citedPagesDays = daily.filter((r) => r.citedPages !== null);
  const avgCitedPages = citedPagesDays.length
    ? Number((citedPagesDays.reduce((s, r) => s + r.citedPages, 0) / citedPagesDays.length).toFixed(1))
    : null;

  const last7 = daily.length >= 7 ? sumCitations(daily.slice(-7)) : null;
  const prev7 = daily.length >= 14 ? sumCitations(daily.slice(-14, -7)) : null;
  const citationsDeltaPct7d = last7 !== null && prev7 ? Number(((last7 - prev7) / prev7).toFixed(3)) : null;
  const citationDropAlert = prev7 !== null && prev7 >= 20 && citationsDeltaPct7d !== null && citationsDeltaPct7d <= -0.3;

  const staleDays = latestDate ? daysBetween(latestDate, today) : null;

  // 同一 query 在多份导出里可能重复，按 query 合并（份额取最大值）
  const queryMap = new Map();
  for (const r of queryRows) {
    const key = r.query.toLowerCase();
    const prev = queryMap.get(key);
    if (!prev) queryMap.set(key, { ...r });
    else {
      prev.citations += r.citations;
      if (r.citationShare !== null) prev.citationShare = Math.max(prev.citationShare ?? 0, r.citationShare);
      prev.intent ||= r.intent;
      prev.topic ||= r.topic;
    }
  }
  const queries = [...queryMap.values()].sort((a, b) => b.citations - a.citations);
  const queryCitationTotal = sumCitations(queries);

  const pageMap = sumBy(pageRows, (r) => r.page);
  const pages = [...pageMap.entries()].map(([page, citations]) => ({ page, citations })).sort((a, b) => b.citations - a.citations);
  const pageCitationTotal = sumCitations(pages);
  const top3PageShare = pageCitationTotal > 0 ? Number((sumCitations(pages.slice(0, 3)) / pageCitationTotal).toFixed(3)) : null;

  const lowShareQueries = queries
    .filter((q) => q.citationShare !== null && q.citationShare < 0.2 && q.citations >= 3)
    .slice(0, 20);

  return {
    available: true,
    latestDate,
    firstDate: daily.length ? daily[0].date : null,
    staleDays,
    stale: staleDays !== null && staleDays > 14,
    totals: { citations: totalCitations, avgCitedPages, groundingQueries: queries.length, citedPages: pages.length },
    citations7d: last7,
    citationsPrev7d: prev7,
    citationsDeltaPct7d,
    citationDropAlert,
    top3PageShare,
    concentrationRisk: top3PageShare !== null && pages.length >= 5 && top3PageShare >= 0.7,
    trend: daily.slice(-30).map((r) => ({ date: r.date, citations: r.citations, citedPages: r.citedPages })),
    topQueries: queries.slice(0, 20),
    topPages: pages.slice(0, 20),
    intents: shareList(sumBy(queries, (r) => r.intent), queryCitationTotal),
    topics: shareList(sumBy(queries, (r) => r.topic), queryCitationTotal),
    lowShareQueries,
    questionQueries: queries.filter((q) => QUESTION_REGEX.test(q.query)).slice(0, 20),
  };
}
