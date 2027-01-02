import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMcpServer, TOOLS } from '../src/mcp-server.mjs';

function makeTempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-test-'));
  fs.mkdirSync(path.join(root, 'data/latest'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dashboard'), { recursive: true });
  fs.mkdirSync(path.join(root, 'context'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dashboard/index.html'), '<h1>ok</h1>');
  return root;
}

test('MCP TOOLS：暴露 22 个工具，包含即席查询 query_gsc 与独立索引检查 inspect_gsc_url', () => {
  const names = new Set(TOOLS.map((t) => t.name));
  assert.equal(TOOLS.length, 22);
  for (const required of [
    'get_site_report',
    'get_geo_report',
    'check_setup_status',
    'connect_google',
    'refresh_snapshots',
    'open_dashboard',
    'run_drop_diagnosis',
    'get_page_audit_context',
    'query_gsc',
    'inspect_gsc_url',
    'log_optimization',
    'review_optimizations',
    'get_site_anomalies',
    'get_cookieless_stats',
  ]) {
    assert.equal(names.has(required), true, `missing tool: ${required}`);
  }
});

test('MCP check_setup_status：未登录时建议调用 connect_google，无快照时建议 refresh_snapshots', async () => {
  const root = makeTempRepo();
  try {
    const mcp1 = createMcpServer({
      root,
      deps: {
        runDoctor: async () => ({
          ok: true,
          summary: { ok: 2, warn: 1, fail: 0, skip: 1 },
          checks: [{ id: 'google.auth', status: 'warn' }],
        }),
      },
    });
    const r1 = await mcp1.handleTool('check_setup_status', {});
    assert.match(r1.nextAction, /connect_google/);

    const mcp2 = createMcpServer({
      root,
      deps: {
        runDoctor: async () => ({
          ok: true,
          summary: { ok: 3, warn: 0, fail: 0, skip: 1 },
          checks: [
            { id: 'google.auth', status: 'ok' },
            { id: 'snapshot.latest', status: 'warn' },
          ],
        }),
      },
    });
    const r2 = await mcp2.handleTool('check_setup_status', { live: true });
    assert.match(r2.nextAction, /refresh_snapshots/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP connect_google：首次登录自动生成 sites.json；已有 sites.json 时不覆盖而返回新增站点', async () => {
  const root = makeTempRepo();
  try {
    const mcp = createMcpServer({
      root,
      deps: {
        runLogin: async () => ({ file: '/tmp/token.json', accessToken: 'tok', missing: [] }),
        discoverGoogleSites: async () => ({
          gsc: [
            { siteUrl: 'sc-domain:alpha.example', domain: 'alpha.example' },
            { siteUrl: 'sc-domain:beta.example', domain: 'beta.example' },
          ],
          ga4: [{ propertyId: '111', hosts: ['alpha.example'] }],
        }),
      },
    });

    const first = await mcp.handleTool('connect_google', {});
    assert.equal(first.signedIn, true);
    assert.equal(first.sitesCreated, true);
    assert.equal(first.gscSitesFound, 2);
    assert.equal(fs.existsSync(path.join(root, 'sites.json')), true);

    // 保留仅包含 alpha.example 的 sites.json，再次登录不应覆盖，而是把 beta.example 放进 newlyDiscovered
    fs.writeFileSync(path.join(root, 'sites.json'), JSON.stringify([{ id: 'alpha', domain: 'alpha.example' }]));
    const second = await mcp.handleTool('connect_google', {});
    assert.equal(second.sitesCreated, false);
    assert.equal(second.newlyDiscovered.length, 1);
    assert.equal(second.newlyDiscovered[0].domain, 'beta.example');
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'sites.json'), 'utf8'));
    assert.equal(saved.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP refresh_snapshots & run_drop_diagnosis：在仓库根目录执行脚本并返回快照结果', async () => {
  const root = makeTempRepo();
  try {
    const calls = [];
    fs.writeFileSync(path.join(root, 'sites.json'), '[]');
    const mcp = createMcpServer({
      root,
      deps: {
        runNodeScript: async (scriptPath, args, opts) => {
          calls.push({ scriptPath, args, cwd: opts.cwd });
          if (scriptPath.endsWith('fetch-all.mjs')) {
            fs.writeFileSync(path.join(root, 'data/latest/overview.json'), JSON.stringify([{ siteId: 'alpha', domain: 'alpha.example' }]));
            return { stdout: 'Updated 1 site(s) in data/latest/', stderr: '' };
          }
          fs.writeFileSync(path.join(root, 'data/latest/alpha-drop-diagnosis.json'), JSON.stringify({ siteId: 'alpha', drop: { detected: true, dropDate: '2026-12-10' } }));
          return { stdout: 'Diagnosis written', stderr: '' };
        },
      },
    });

    const ref = await mcp.handleTool('refresh_snapshots', { skip_hygiene: true });
    assert.equal(ref.ok, true);
    assert.equal(ref.sitesCount, 1);
    assert.equal(calls[0].cwd, root);
    assert.deepEqual(calls[0].args, ['--skip-hygiene']);

    const diag = await mcp.handleTool('run_drop_diagnosis', { site_id: 'alpha', days: 60, inspect_limit: 3 });
    assert.equal(diag.ok, true);
    assert.equal(diag.report.drop.dropDate, '2026-12-10');
    assert.deepEqual(calls[1].args, ['alpha', '--days', '60', '--inspect-limit', '3']);

    await assert.rejects(mcp.handleTool('run_drop_diagnosis', { site_id: '../evil' }), /site_id/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP open_dashboard：启动本机 127.0.0.1 服务、复用实例并可按需打开浏览器', async () => {
  const root = makeTempRepo();
  const opened = [];
  const mcp = createMcpServer({
    root,
    deps: {
      openUrl: (u) => opened.push(u),
    },
  });
  try {
    const r1 = await mcp.handleTool('open_dashboard', { open_browser: true });
    assert.match(r1.url, /^http:\/\/127\.0\.0\.1:\d+\/dashboard\/$/);
    assert.equal(r1.openedBrowser, true);
    assert.equal(opened.length, 1);

    const r2 = await mcp.handleTool('open_dashboard', { domain: 'https://www.alpha.example/', open_browser: false });
    assert.equal(r2.port, r1.port);
    assert.equal(r2.domain, 'www.alpha.example');
    assert.equal(r2.url, `${r1.url}?site=www.alpha.example`);
    assert.equal(r2.openedBrowser, false);
    assert.equal(opened.length, 1);
  } finally {
    mcp.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP get_site_report：一句话拿全 GSC/GA4/免Cookie/机会词，并自动返回带 ?site= 的单站看板地址', async () => {
  const root = makeTempRepo();
  const opened = [];
  const mcp = createMcpServer({ root, deps: { openUrl: (u) => opened.push(u) } });
  try {
    // 1. 空快照时返回友好引导
    const empty = await mcp.handleTool('get_site_report', { domain: 'alpha.example', open_browser: false });
    assert.equal(empty.ready, false);
    assert.match(empty.nextAction, /connect_google/);

    const write = (f, d) => fs.writeFileSync(path.join(root, 'data/latest', f), JSON.stringify(d));
    const nowIso = new Date().toISOString();
    write('overview.json', [
      { siteId: 'alpha', domain: 'alpha.example', gscClicks90d: 320, updatedAt: nowIso },
      { siteId: 'beta', domain: 'beta.example', gscClicks90d: 90, updatedAt: nowIso },
    ]);
    write('priority-issues.json', [
      { siteId: 'alpha', domain: 'alpha.example', issueType: 'edge_7_20_zero_click', query: 'seo tool free', impressions: 250, clicks: 0 },
      { siteId: 'alpha', domain: 'alpha.example', issueType: 'decay_90d', vanished: true, query: 'old query', prevClicks: 30, clicks: 0 },
      { siteId: 'alpha', domain: 'alpha.example', issueType: 'striking_distance_8_20', query: 'seo checklist', impressions: 180, clicks: 5, position: 12.4 },
      { siteId: 'beta', domain: 'beta.example', issueType: 'edge_7_20_zero_click', query: 'other site', impressions: 120, clicks: 0 },
    ]);
    write('question-gaps.json', [{ domain: 'alpha.example', query: 'how to use alpha', impressions: 80 }]);
    write('ga4.json', [{ domain: 'alpha.example', sessions7d: 50, conversionRate7d: 0.12 }]);
    write('cookieless-stats.json', {
      sites: [
        { site_id: 'alpha', pv: 200, uv: 95, sources: [{ source: 'search', visitors: 50 }, { source: 'ai:chatgpt', visitors: 15 }] },
        { site_id: 'beta', pv: 40, uv: 20, sources: [] },
      ],
    });

    // 2. 查不存在的域名时返回可用站点列表
    const miss = await mcp.handleTool('get_site_report', { domain: 'unknown.example', open_browser: false });
    assert.equal(miss.found, false);
    assert.equal(miss.availableSites.length, 2);

    // 3. 支持带 https://www. 前缀匹配单站，自动附带 ?site=alpha.example
    const rep = await mcp.handleTool('get_site_report', { domain: 'https://www.alpha.example/pricing', open_browser: true, include_raw: true });
    assert.equal(rep.found, true);
    assert.equal(rep.scope, 'alpha.example');
    assert.equal(rep.stale, false);
    assert.match(rep.dashboard.url, /^http:\/\/127\.0\.0\.1:\d+\/dashboard\/\?site=alpha\.example$/);
    assert.equal(opened.length, 1);
    assert.equal(rep.overview.length, 1);
    assert.equal(rep.opportunities.rank7to20ZeroClick.length, 1);
    assert.equal(rep.opportunities.decayAndVanished[0].vanished, true);
    assert.equal(rep.opportunities.strikingDistance.length, 1);
    assert.equal(rep.opportunities.totals.strikingDistance, 1);
    assert.equal(rep.opportunities.questionGaps.length, 1);
    assert.equal(rep.ga4[0].conversionRate7d, 0.12);
    assert.equal(rep.cookieless.length, 1);
    assert.equal(rep.cookieless[0].sources.length, 2);

    // 4. 默认只给整理好的报告，不带原始数据；不指定站点时给各站摘要
    const slim = await mcp.handleTool('get_site_report', { domain: 'alpha.example', lang: 'zh', open_dashboard: false });
    assert.match(slim.report, /^# alpha\.example 整站数据与优化任务/);
    assert.match(slim.report, /old query/);
    assert.ok(slim.howToAnswer);
    assert.equal(slim.opportunities, undefined);
    const all = await mcp.handleTool('get_site_report', { open_dashboard: false });
    assert.deepEqual(all.sites.map((x) => x.domain), ['alpha.example', 'beta.example']);
    assert.equal(all.report, undefined);
  } finally {
    mcp.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP get_page_audit_context：按 URL 打包异常、问句缺口、AI、GA4、Clarity、免 Cookie 与 14 天改版记录', async () => {
  const root = makeTempRepo();
  const today = new Date().toISOString().slice(0, 10);
  try {
    const write = (f, d) => fs.writeFileSync(path.join(root, 'data/latest', f), JSON.stringify(d));
    write('overview.json', [{ siteId: 'alpha', domain: 'alpha.example', siteType: 'saas' }]);
    write('priority-issues.json', [
      { siteId: 'alpha', domain: 'alpha.example', issueType: 'decay_90d', vanished: true, query: 'api pricing', page: 'https://alpha.example/pricing/' },
      { siteId: 'alpha', domain: 'alpha.example', issueType: 'low_ctr', query: 'other', page: 'https://alpha.example/blog' },
    ]);
    write('question-gaps.json', [
      { domain: 'alpha.example', query: 'how much does alpha cost', page: 'https://alpha.example/pricing', impressions: 90 },
    ]);
    write('gsc-genai.json', [
      { domain: 'alpha.example', available: true, topPages: [{ page: 'https://alpha.example/pricing', aiImpressions: 200, aiClicks: 10 }] },
    ]);
    write('ga4.json', [
      { domain: 'alpha.example', topLandingPages: [{ page: '/pricing', sessions: 50, conversionRate: 0.2 }] },
    ]);
    write('clarity.json', [
      { domain: 'alpha.example', insights: { frictionPages: [{ url: 'https://alpha.example/pricing', path: '/pricing', device: 'Mobile', deadClicks: 8 }] } },
    ]);
    write('cookieless-stats.json', {
      sites: [{ site_id: 'alpha', top_landing_pages: [{ path: '/pricing', visitors: 40 }], ai_landing_pages: [{ path: '/pricing', visitors: 9 }] }],
    });
    fs.writeFileSync(path.join(root, 'context/changelog.md'), `- [${today}] [https://alpha.example/pricing] Updated pricing FAQ\n`);
    const entry = (id, page) => JSON.stringify({ id, date: today, domain: 'alpha.example', page, action: 'New title' });
    fs.writeFileSync(path.join(root, 'context/optimizations.jsonl'), `${entry('o1', 'https://alpha.example/pricing/')}\n${entry('o2', 'https://alpha.example/blog')}\n`);

    const mcp = createMcpServer({ root });
    const ctx = await mcp.handleTool('get_page_audit_context', { url: 'https://www.alpha.example/pricing' });
    assert.equal(ctx.site.siteType, 'saas');
    assert.equal(ctx.issues.length, 1);
    assert.equal(ctx.issues[0].vanished, true);
    assert.equal(ctx.questionGaps.length, 1);
    assert.equal(ctx.genAiPage.aiImpressions, 200);
    assert.equal(ctx.ga4Landing.conversionRate, 0.2);
    assert.equal(ctx.clarityFriction.length, 1);
    assert.equal(ctx.cookieless.aiLanding.visitors, 9);
    assert.equal(ctx.changelog.inObservationWindow, true);
    assert.equal(ctx.optimizations.observing, true);
    assert.deepEqual(ctx.optimizations.entries.map((o) => o.id), ['o1']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP get_site_report：区分生成时间与 GSC 实际数据截至日，旧缓存或数据滞后时返回 stale=true', async () => {
  const root = makeTempRepo();
  const mcp = createMcpServer({ root });
  try {
    const write = (f, d) => fs.writeFileSync(path.join(root, 'data/latest', f), JSON.stringify(d));
    const nowIso = new Date().toISOString();
    const oldDate = new Date(Date.now() - 18 * 86400_000).toISOString().slice(0, 10);
    const freshDate = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);

    write('overview.json', [
      { siteId: 'stale-site', domain: 'stale.example', gscClicks90d: 100, gscDataSource: 'stale_cache', gscDailyEndDate: oldDate, updatedAt: nowIso },
      { siteId: 'fresh-site', domain: 'fresh.example', gscClicks90d: 200, gscDataSource: 'api', gscDailyEndDate: freshDate, updatedAt: nowIso },
    ]);
    write('gsc-daily.json', {
      generatedAt: nowIso,
      sites: [
        { siteId: 'stale-site', domain: 'stale.example', endDate: oldDate, dataSource: 'stale_cache', days: [{ date: oldDate, clicks: 5, impressions: 50 }] },
        { siteId: 'fresh-site', domain: 'fresh.example', endDate: freshDate, dataSource: 'api', days: [{ date: freshDate, clicks: 15, impressions: 150 }] },
      ],
    });

    const staleRep = await mcp.handleTool('get_site_report', { domain: 'stale.example', open_dashboard: false });
    assert.equal(staleRep.stale, true);
    assert.equal(staleRep.dataFreshness.gscLatestDate, oldDate);
    assert.ok(staleRep.dataFreshness.staleReasons.some((r) => r.includes('gsc_stale_cache')));
    assert.ok(staleRep.dataFreshness.staleReasons.some((r) => r.includes('gsc_daily_lag_')));

    const freshRep = await mcp.handleTool('get_site_report', { domain: 'fresh.example', open_dashboard: false });
    assert.equal(freshRep.stale, false);
    assert.equal(freshRep.dataFreshness.gscLatestDate, freshDate);
    assert.deepEqual(freshRep.dataFreshness.staleReasons, []);
  } finally {
    mcp.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP get_page_audit_context：多站同名路径 /pricing 的改版记录互不串站', async () => {
  const root = makeTempRepo();
  const today = new Date().toISOString().slice(0, 10);
  try {
    const write = (f, d) => fs.writeFileSync(path.join(root, 'data/latest', f), JSON.stringify(d));
    write('overview.json', [
      { siteId: 'alpha', domain: 'alpha.example', siteType: 'saas' },
      { siteId: 'beta', domain: 'beta.example', siteType: 'saas' },
    ]);
    fs.writeFileSync(
      path.join(root, 'context/changelog.md'),
      [
        `- [${today}] [https://alpha.example/pricing] Alpha pricing update`,
        `- [${today}] [https://beta.example/pricing] Beta pricing update`,
        `- [${today}] [beta.example] Beta homepage tweak`,
      ].join('\n') + '\n',
    );

    const mcp = createMcpServer({ root });
    const ctx = await mcp.handleTool('get_page_audit_context', { url: 'https://alpha.example/pricing' });
    assert.equal(ctx.changelog.matchingEntries.length, 1);
    assert.match(ctx.changelog.matchingEntries[0].summary, /Alpha pricing/);
    assert.equal(ctx.changelog.recent14dEntries.length, 1);
    assert.doesNotMatch(JSON.stringify(ctx.changelog), /beta\.example|Beta/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP log_optimization & review_optimizations：通过 MCP 记录优化并复查生成只读快照', async () => {
  const root = makeTempRepo();
  try {
    fs.writeFileSync(path.join(root, 'sites.json'), JSON.stringify([
      { id: 'alpha', domain: 'alpha.example', gscSiteUrl: 'sc-domain:alpha.example' },
    ]));
    const mcp = createMcpServer({
      root,
      deps: {
        resolveGoogleToken: async () => 'tok',
        fetchGscRows: async ({ startDate }) => (
          startDate <= '2026-11-01'
            ? [{ page: 'https://alpha.example/pricing', query: 'api pricing', clicks: 5, impressions: 500, position: 9.0 }]
            : [{ page: 'https://alpha.example/pricing', query: 'api pricing', clicks: 18, impressions: 700, position: 6.5 }]
        ),
      },
    });
    const logged = await mcp.handleTool('log_optimization', {
      url: 'https://alpha.example/pricing',
      query: 'api pricing',
      action: 'Updated H1 and pricing table',
      date: '2026-11-01',
    });
    assert.equal(logged.ok, true);
    assert.equal(logged.entry.baseline.clicks, 5);
    assert.equal(logged.entry.status, 'ready_for_review');

    const reviewed = await mcp.handleTool('review_optimizations', { id: logged.entry.id });
    assert.equal(reviewed.reviewedCount, 1);
    assert.equal(reviewed.results[0].delta.clickDelta, 13);
    assert.equal(fs.existsSync(path.join(root, 'data/latest/optimizations.json')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP refresh_snapshots：没有 sites.json 时提示连接 Google，不拉示例数据', async () => {
  const root = makeTempRepo();
  try {
    let ran = false;
    const mcp = createMcpServer({ root, deps: { runNodeScript: async () => { ran = true; return { stdout: '', stderr: '' }; } } });
    const res = await mcp.handleTool('refresh_snapshots', {});
    assert.equal(res.ok, false);
    assert.match(res.nextAction, /connect_google/);
    assert.equal(ran, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP query_gsc：支持单窗口过滤查询与双时间窗对比', async () => {
  const root = makeTempRepo();
  try {
    fs.writeFileSync(path.join(root, 'sites.json'), JSON.stringify([
      { id: 'alpha', domain: 'alpha.example', gscSiteUrl: 'sc-domain:alpha.example' },
    ]));
    const calls = [];
    const mcp = createMcpServer({
      root,
      deps: {
        resolveGoogleToken: async () => 'tok',
        queryGscAnalytics: async (opts) => {
          calls.push(opts);
          const isCurrent = opts.startDate === '2026-11-15';
          return {
            available: true,
            siteUrl: opts.siteUrl,
            startDate: opts.startDate,
            endDate: opts.endDate,
            scope: opts.scope,
            searchType: opts.searchType,
            dimensions: opts.dimensions,
            filters: opts.filters,
            rowCount: 1,
            rows: [{ query: 'seo tool', clicks: isCurrent ? 30 : 20, impressions: isCurrent ? 500 : 400, ctr: 0.06, position: isCurrent ? 5 : 7 }],
            totals: { clicks: isCurrent ? 30 : 20, impressions: isCurrent ? 500 : 400, ctr: 0.06, avgPosition: isCurrent ? 5 : 7 },
          };
        },
      },
    });

    const single = await mcp.handleTool('query_gsc', {
      domain: 'alpha.example',
      start_date: '2026-11-15',
      end_date: '2026-11-28',
      dimensions: ['query'],
      page_prefix: '/blog/',
      country: 'usa',
      device: 'MOBILE',
    });
    assert.equal(single.domain, 'alpha.example');
    assert.equal(single.totals.clicks, 30);
    assert.equal(calls[0].filters.pagePrefix, '/blog/');

    const compared = await mcp.handleTool('query_gsc', {
      site_id: 'alpha',
      start_date: '2026-11-15',
      end_date: '2026-11-28',
      compare_start_date: '2026-11-01',
      compare_end_date: '2026-11-14',
      dimensions: ['query'],
    });
    assert.equal(compared.compared, true);
    assert.equal(compared.totals.clickDelta, 10);
    assert.equal(compared.rows[0].posDelta, -2);

    await assert.rejects(
      mcp.handleTool('query_gsc', { domain: 'alpha.example', start_date: '2026-11-15', end_date: '2026-11-28', compare_start_date: '2026-11-01' }),
      /compare_start_date and compare_end_date/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('MCP inspect_gsc_url：支持单页与批量（最多 10 个）检查并汇总孤岛页信号', async () => {
  const root = makeTempRepo();
  try {
    fs.writeFileSync(path.join(root, 'sites.json'), JSON.stringify([
      { id: 'alpha', domain: 'alpha.example', gscSiteUrl: 'sc-domain:alpha.example' },
    ]));
    const mcp = createMcpServer({
      root,
      deps: {
        resolveGoogleToken: async () => 'tok',
        inspectGscUrl: async ({ inspectionUrl }) => ({
          url: inspectionUrl,
          verdict: inspectionUrl.endsWith('/orphan') ? 'PASS' : 'NEUTRAL',
          coverageState: 'Submitted and indexed',
          robotsTxtState: 'ALLOWED',
          pageFetchState: 'SUCCESSFUL',
          canonicalMismatch: false,
          referringUrls: inspectionUrl.endsWith('/orphan') ? [] : ['https://alpha.example/', 'https://alpha.example/nav'],
          referringUrlCount: inspectionUrl.endsWith('/orphan') ? 0 : 2,
          sitemap: ['https://alpha.example/sitemap.xml'],
          orphanPageSignal: inspectionUrl.endsWith('/orphan'),
        }),
      },
    });

    const batch = await mcp.handleTool('inspect_gsc_url', {
      urls: ['https://alpha.example/orphan', 'https://alpha.example/excluded'],
    });
    assert.equal(batch.count, 2);
    assert.equal(batch.summary.orphanSignals, 1);
    assert.equal(batch.summary.issues, 1);
    assert.equal(batch.results[0].orphanPageSignal, true);
    assert.deepEqual(batch.results[0].sitemap, ['https://alpha.example/sitemap.xml']);

    const tooMany = Array.from({ length: 11 }, (_, i) => `https://alpha.example/p-${i}`);
    await assert.rejects(mcp.handleTool('inspect_gsc_url', { urls: tooMany }), /Maximum 10 URLs/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
