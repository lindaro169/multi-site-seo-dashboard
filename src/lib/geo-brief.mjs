// AI 搜索情况（GEO / AEO）：按“读得到吗、引用了吗、改什么”整理单站数据。看板和 MCP 共用，浏览器里也能直接运行。
import { toPagePath } from './site-brief.mjs';

const TEXT = {
  zh: {
    title: (d) => `${d} 的 AI 搜索情况`,
    read: 'AI 能读到网站吗？',
    cited: 'AI 有没有引用你、带来访客？',
    fix: '该改什么？',
    robotsOk: 'robots.txt 没有拦 AI 爬虫',
    robotsBlocked: (b) => `robots.txt 拦了这些 AI 爬虫：${b}`,
    llmsOk: '有 llms.txt',
    llmsMissing: '缺 llms.txt',
    orgOk: '有公司信息结构化数据',
    orgMissing: '首页缺公司信息结构化数据（Organization）',
    sameAsMissing: '公司信息结构化数据没有填社媒主页链接（sameAs）',
    sitemapMissing: 'sitemap.xml 打不开',
    noHygiene: '网站检查还没跑过，先刷新数据',
    crawlers: (n) => `近 7 天 AI 搜索爬虫来访 ${n} 次`,
    genAi: (i, c, from, to) => `Google AI 回答：曝光 ${i}，点击 ${c}（${from} 至 ${to}）`,
    genAiNone: 'Google AI 回答：没有取到数据',
    bingAi: (n) => `Bing / Copilot 引用 ${n} 次`,
    referrals: (n, who) => `近 7 天从 AI 助手来的访客 ${n}${who}`,
    missing: (s) => `${s}：未接入（不代表是 0）`,
    sources: { bots: 'AI 爬虫记录', bingAi: 'Bing AI 引用', referrals: 'AI 来访统计' },
    fixBlocked: '放开 robots.txt 里的 AI 爬虫',
    fixBlockedHow: (b) => `现在拦着 ${b}，这些 AI 读不到网站。`,
    fixAiPage: '让这个页面在 AI 回答里值得点进来',
    fixAiPageHow: (i, c) => `AI 回答里曝光 ${i} 次，只有 ${c} 次点击。开头直接给出答案，再补上回答里装不下的内容（工具、表格、案例）。`,
    fixQuestions: '直接回答用户在搜的问题',
    fixQuestionsHow: (q) => `用户在问：${q}。在页面里用问答段落回答，页面上没有的事实不要编。`,
    fixHygiene: '补上网站基础信息',
    nothing: '目前没有发现需要优先处理的项。',
    site: '全站',
    ask: (d, page) => `请处理 ${d} 的这一项${page ? `（页面 ${page}）` : ''}：先读现在的页面内容，说明缺什么、加在哪、怎么写。页面没有的功能和事实不许编。先给我看，别直接改。`,
  },
  en: {
    title: (d) => `AI search status for ${d}`,
    read: 'Can AI read your site?',
    cited: 'Does AI cite you or send visitors?',
    fix: 'What should you change?',
    robotsOk: 'robots.txt does not block AI crawlers',
    robotsBlocked: (b) => `robots.txt blocks these AI crawlers: ${b}`,
    llmsOk: 'llms.txt is present',
    llmsMissing: 'llms.txt is missing',
    orgOk: 'Organization structured data is present',
    orgMissing: 'Homepage has no Organization structured data',
    sameAsMissing: 'Organization structured data has no profile links (sameAs)',
    sitemapMissing: 'sitemap.xml is not reachable',
    noHygiene: 'Site checks have not run yet. Refresh the data first',
    crawlers: (n) => `${n} AI search crawler visits in the last 7 days`,
    genAi: (i, c, from, to) => `Google AI answers: ${i} impressions, ${c} clicks (${from} to ${to})`,
    genAiNone: 'Google AI answers: no data returned',
    bingAi: (n) => `${n} Bing / Copilot citations`,
    referrals: (n, who) => `Visitors from AI assistants in the last 7 days: ${n}${who}`,
    missing: (s) => `${s}: not connected (this does not mean zero)`,
    sources: { bots: 'AI crawler log', bingAi: 'Bing AI citations', referrals: 'AI visitor tracking' },
    fixBlocked: 'Allow AI crawlers in robots.txt',
    fixBlockedHow: (b) => `${b} are blocked, so those assistants cannot read the site.`,
    fixAiPage: 'Make this page worth clicking from AI answers',
    fixAiPageHow: (i, c) => `Impressions in AI answers: ${i}, clicks: ${c}. Lead with a direct answer, then add what an answer box cannot hold (tool, table, example).`,
    fixQuestions: 'Answer the questions people search',
    fixQuestionsHow: (q) => `People ask: ${q}. Answer them in a Q&A section, without inventing facts the page does not have.`,
    fixHygiene: 'Fill in the basic site information',
    nothing: 'Nothing needs priority attention right now.',
    site: 'Whole site',
    ask: (d, page) => `Please work on this item for ${d}${page ? ` (page ${page})` : ''}: read the current page first, then say what is missing, where to add it and how to word it. Do not invent features or facts. Show me before changing anything.`,
  },
};

const list = (v) => (Array.isArray(v) ? v : []);
const has = (v) => v !== null && v !== undefined;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const MAX_ACTIONS = 3;
const MAX_QUESTIONS = 3;

/**
 * @param data overview、genAi、hygiene、questions、cookieless、optimizations 快照内容
 * @returns null（没有这个站）或 { domain, title, sections, actions, markdown }
 */
export function buildGeoBrief(data, domain, lang = 'en') {
  const t = TEXT[lang] || TEXT.en;
  const want = String(domain || '').toLowerCase();
  const mine = (arr) => list(arr).filter((x) => String(x?.domain || '').toLowerCase() === want);
  const s = mine(data.overview)[0];
  if (!s) return null;
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const join = (arr) => arr.join(lang === 'zh' ? '、' : ', ');

  const checks = mine(data.hygiene).find((h) => h.checks)?.checks || null;
  const blocked = list(checks?.blockedAiBots);
  const problems = checks ? [
    checks.llmsTxtOk === false && t.llmsMissing,
    checks.hasOrganizationSchema === false && t.orgMissing,
    checks.hasOrganizationSchema && checks.sameAsCount === 0 && t.sameAsMissing,
    checks.sitemapOk === false && t.sitemapMissing,
  ].filter(Boolean) : [];

  const read = checks ? [
    checks.aiBotsAllowed === false ? t.robotsBlocked(join(blocked)) : t.robotsOk,
    ...problems,
    checks.llmsTxtOk ? t.llmsOk : null,
    checks.hasOrganizationSchema && checks.sameAsCount > 0 ? t.orgOk : null,
  ].filter(Boolean) : [t.noHygiene];
  read.push(has(s.aiSearchBotHits7d) ? t.crawlers(fmt(s.aiSearchBotHits7d)) : t.missing(t.sources.bots));

  const genAi = mine(data.genAi).find((g) => g.available) || null;
  const visitors = list(data.cookieless?.sites).find((x) => x.site_id === s.siteId) || null;
  const who = list(visitors?.ai_sources).map((x) => `${x.source} ${x.visitors}`);
  const cited = [
    genAi ? t.genAi(fmt(genAi.totals?.impressions), fmt(genAi.totals?.clicks), genAi.startDate, genAi.endDate) : t.genAiNone,
    has(s.bingAiCitations) ? t.bingAi(fmt(s.bingAiCitations)) : t.missing(t.sources.bingAi),
    visitors ? t.referrals(fmt(visitors.ai_visitors), who.length ? ` (${join(who)})` : '') : t.missing(t.sources.referrals),
  ];

  // 观察期里刚改过的页面先不再建议
  const observing = new Set(mine(data.optimizations?.items).filter((o) => o.status === 'observing').map((o) => toPagePath(o.page)));
  const actions = [];
  const seen = new Set();
  const add = (page, title, how) => {
    const path = page ? toPagePath(page) : null;
    const key = path || title;
    if (seen.has(key) || (path && observing.has(path))) return;
    seen.add(key);
    actions.push({ page: path, title, how, prompt: `${t.title(s.domain)}\n\n${title}\n${how}\n\n${t.ask(s.domain, path)}` });
  };

  if (checks?.aiBotsAllowed === false) add(null, t.fixBlocked, t.fixBlockedHow(join(blocked)));
  for (const p of list(genAi?.highImpLowCtrPages)) add(p.page, t.fixAiPage, t.fixAiPageHow(fmt(p.aiImpressions), fmt(p.aiClicks)));
  const byPage = new Map();
  for (const q of mine(data.questions)) {
    const rows = byPage.get(q.page) || [];
    rows.push(q);
    byPage.set(q.page, rows);
  }
  const weight = (rows) => rows.reduce((n, q) => n + (q.impressions || 0), 0);
  for (const [page, rows] of [...byPage].sort((a, b) => weight(b[1]) - weight(a[1]))) {
    const queries = [...rows].sort((a, b) => (b.impressions || 0) - (a.impressions || 0)).slice(0, MAX_QUESTIONS).map((q) => `"${oneLine(q.query)}"`);
    add(page, t.fixQuestions, t.fixQuestionsHow(join(queries)));
  }
  if (problems.length) add(null, t.fixHygiene, join(problems));

  const top = actions.slice(0, MAX_ACTIONS);
  const sections = [{ key: 'read', title: t.read, lines: read }, { key: 'cited', title: t.cited, lines: cited }];
  const markdown = [
    `# ${t.title(s.domain)}`,
    ...sections.flatMap((x) => ['', `## ${x.title}`, ...x.lines.map((l) => `- ${l}`)]),
    '', `## ${t.fix}`,
    ...(top.length ? top.map((a, i) => `${i + 1}. ${a.title}${lang === 'zh' ? '：' : ': '}${a.page || t.site}\n   - ${a.how}`) : [t.nothing]),
  ].join('\n');

  return { domain: s.domain, title: t.title(s.domain), sections, fixTitle: t.fix, nothing: t.nothing, site: t.site, actions: top, markdown };
}
