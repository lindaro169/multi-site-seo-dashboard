// Microsoft Clarity Data Export API 多维度拉取与分析。
// 限制：每个项目每天最多 10 次请求，numOfDays 仅支持 1/2/3 天，但单次可组合最多 3 个维度。
// 策略：每次每站仅耗 2 次配额（URL×Device + Channel×Source×Device），并加同日缓存 + 历史按日留存以攒出 7-30 天趋势。
import fs from 'node:fs';
import path from 'node:path';

const CLARITY_ENDPOINT = 'https://www.clarity.ms/export-data/api/v1/project-live-insights';

const toNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round1 = (n) => Number(Number(n || 0).toFixed(1));
const round3 = (n) => Number(Number(n || 0).toFixed(3));

/** 大小写不敏感读取对象字段（Clarity 返回的维度字段可能是 Url / URL 等） */
function pickCI(obj, candidates) {
  if (!obj || typeof obj !== 'object') return '';
  const map = new Map(Object.entries(obj).map(([k, v]) => [k.toLowerCase(), v]));
  for (const key of candidates) {
    const val = map.get(key.toLowerCase());
    if (val !== undefined && val !== null && String(val).trim() !== '') return String(val).trim();
  }
  return '';
}

function normalizeUrlPath(rawUrl = '') {
  const s = String(rawUrl || '').trim();
  if (!s) return '(unknown)';
  try {
    const u = new URL(s);
    return u.pathname || '/';
  } catch {
    return s;
  }
}

/**
 * 解析 Clarity project-live-insights 返回的指标数组，按指定维度元组聚合为行数组。
 */
export function parseClarityBlocks(blocks, dimensionSpecs) {
  if (!Array.isArray(blocks)) return [];
  const rows = new Map();

  for (const block of blocks) {
    const metric = String(block?.metricName || '').trim();
    const info = Array.isArray(block?.information) ? block.information : [];
    for (const item of info) {
      const dims = {};
      const keyParts = [];
      for (const spec of dimensionSpecs) {
        const val = pickCI(item, spec.keys) || '(unknown)';
        dims[spec.field] = spec.normalize ? spec.normalize(val) : val;
        keyParts.push(dims[spec.field]);
      }
      const key = keyParts.join('||');
      let row = rows.get(key);
      if (!row) {
        row = {
          ...dims,
          sessions: 0,
          botSessions: 0,
          users: 0,
          pagesPerSession: 0,
          totalTimeSec: 0,
          activeTimeSec: 0,
          scrollDepth: null,
          deadClicks: 0,
          deadClickSessionPct: 0,
          rageClicks: 0,
          rageClickSessionPct: 0,
          quickbackClicks: 0,
          quickbackSessionPct: 0,
          excessiveScrolls: 0,
          scriptErrors: 0,
          errorClicks: 0,
        };
        rows.set(key, row);
      }

      const lower = metric.toLowerCase();
      if (lower === 'traffic') {
        row.sessions = toNum(item.totalSessionCount ?? item.sessionsCount ?? row.sessions);
        row.botSessions = toNum(item.totalBotSessionCount ?? row.botSessions);
        row.users = toNum(item.distinctUserCount ?? item.distantUserCount ?? row.users);
        row.pagesPerSession = round1(toNum(item.pagesPerSessionPercentage ?? item.PagesPerSessionPercentage ?? row.pagesPerSession));
      } else if (lower === 'engagementtime') {
        row.totalTimeSec = round1(toNum(item.totalTime ?? row.totalTimeSec));
        row.activeTimeSec = round1(toNum(item.activeTime ?? row.activeTimeSec));
      } else if (lower === 'scrolldepth') {
        row.scrollDepth = round1(toNum(item.averageScrollDepth ?? item.scrollDepth));
      } else if (lower === 'deadclickcount') {
        row.deadClicks = toNum(item.subTotal ?? item.sessionsCount ?? row.deadClicks);
        row.deadClickSessionPct = round1(toNum(item.sessionsWithMetricPercentage ?? row.deadClickSessionPct));
      } else if (lower === 'rageclickcount') {
        row.rageClicks = toNum(item.subTotal ?? item.sessionsCount ?? row.rageClicks);
        row.rageClickSessionPct = round1(toNum(item.sessionsWithMetricPercentage ?? row.rageClickSessionPct));
      } else if (lower === 'quickbackclick') {
        row.quickbackClicks = toNum(item.subTotal ?? item.sessionsCount ?? row.quickbackClicks);
        row.quickbackSessionPct = round1(toNum(item.sessionsWithMetricPercentage ?? row.quickbackSessionPct));
      } else if (lower === 'excessivescroll') {
        row.excessiveScrolls = toNum(item.subTotal ?? item.sessionsCount ?? row.excessiveScrolls);
      } else if (lower === 'scripterrorcount') {
        row.scriptErrors = toNum(item.subTotal ?? item.sessionsCount ?? row.scriptErrors);
      } else if (lower === 'errorclickcount') {
        row.errorClicks = toNum(item.subTotal ?? item.sessionsCount ?? row.errorClicks);
      }
    }
  }

  return [...rows.values()].sort((a, b) => b.sessions - a.sessions);
}

/**
 * 从 URL×Device 与 Channel×Source×Device 两份多维数据里提炼体验异常页与渠道行为质量。
 */
export function analyzeClarityInsights({ urlDeviceBlocks = [], channelSourceDeviceBlocks = [] } = {}) {
  const urlDeviceRows = parseClarityBlocks(urlDeviceBlocks, [
    { field: 'url', keys: ['Url', 'URL'] },
    { field: 'device', keys: ['Device'] },
  ]).map((r) => ({ ...r, path: normalizeUrlPath(r.url) }));

  const channelSourceDeviceRows = parseClarityBlocks(channelSourceDeviceBlocks, [
    { field: 'channel', keys: ['Channel'] },
    { field: 'source', keys: ['Source'] },
    { field: 'device', keys: ['Device'] },
  ]);

  const frictionPages = [];
  const byPathDevice = new Map();

  for (const r of urlDeviceRows) {
    const reasons = [];
    if (r.rageClicks >= 3 || (r.sessions >= 10 && r.rageClickSessionPct >= 8)) {
      reasons.push(`rage_clicks:${r.rageClicks}(${r.rageClickSessionPct}%)`);
    }
    if (r.deadClicks >= 5 || (r.sessions >= 10 && r.deadClickSessionPct >= 15)) {
      reasons.push(`dead_clicks:${r.deadClicks}(${r.deadClickSessionPct}%)`);
    }
    if (r.sessions >= 10 && r.quickbackSessionPct >= 25) {
      reasons.push(`quickback:${r.quickbackSessionPct}%`);
    }
    if (r.scriptErrors >= 2) {
      reasons.push(`script_errors:${r.scriptErrors}`);
    }
    if (reasons.length > 0) {
      const frictionScore = Math.round(
        r.rageClicks * 4 + r.deadClicks * 2 + r.scriptErrors * 5 + (r.quickbackSessionPct || 0) * 0.5
      );
      frictionPages.push({
        url: r.url,
        path: r.path,
        device: r.device,
        sessions: r.sessions,
        scrollDepth: r.scrollDepth,
        activeTimeSec: r.activeTimeSec,
        deadClicks: r.deadClicks,
        deadClickSessionPct: r.deadClickSessionPct,
        rageClicks: r.rageClicks,
        rageClickSessionPct: r.rageClickSessionPct,
        quickbackSessionPct: r.quickbackSessionPct,
        scriptErrors: r.scriptErrors,
        frictionScore,
        reasons,
      });
    }

    const entry = byPathDevice.get(r.path) || {};
    const d = r.device.toLowerCase();
    if (d.includes('mobile') && r.sessions >= 10 && r.scrollDepth !== null) entry.mobile = r;
    if ((d.includes('pc') || d.includes('desktop')) && r.sessions >= 10 && r.scrollDepth !== null) entry.desktop = r;
    byPathDevice.set(r.path, entry);
  }

  const mobileScrollGaps = [];
  for (const [pagePath, pair] of byPathDevice.entries()) {
    if (pair.mobile && pair.desktop && pair.desktop.scrollDepth - pair.mobile.scrollDepth >= 20) {
      mobileScrollGaps.push({
        path: pagePath,
        mobileScrollDepth: pair.mobile.scrollDepth,
        desktopScrollDepth: pair.desktop.scrollDepth,
        gap: round1(pair.desktop.scrollDepth - pair.mobile.scrollDepth),
        mobileSessions: pair.mobile.sessions,
        desktopSessions: pair.desktop.sessions,
      });
    }
  }
  mobileScrollGaps.sort((a, b) => b.gap - a.gap);
  frictionPages.sort((a, b) => b.frictionScore - a.frictionScore || b.sessions - a.sessions);

  // 按渠道汇总用户行为质量
  const byChannel = new Map();
  for (const r of channelSourceDeviceRows) {
    const ch = r.channel || '(unknown)';
    const acc = byChannel.get(ch) || {
      channel: ch,
      sessions: 0,
      scrollWeighted: 0,
      scrollSessions: 0,
      activeWeighted: 0,
      quickbackWeighted: 0,
      deadClicks: 0,
      rageClicks: 0,
      scriptErrors: 0,
    };
    acc.sessions += r.sessions;
    if (r.scrollDepth !== null) {
      acc.scrollWeighted += r.scrollDepth * r.sessions;
      acc.scrollSessions += r.sessions;
    }
    acc.activeWeighted += r.activeTimeSec * r.sessions;
    acc.quickbackWeighted += r.quickbackSessionPct * r.sessions;
    acc.deadClicks += r.deadClicks;
    acc.rageClicks += r.rageClicks;
    acc.scriptErrors += r.scriptErrors;
    byChannel.set(ch, acc);
  }

  const channels = [...byChannel.values()]
    .map((c) => ({
      channel: c.channel,
      sessions: c.sessions,
      avgScrollDepth: c.scrollSessions > 0 ? round1(c.scrollWeighted / c.scrollSessions) : null,
      avgActiveTimeSec: c.sessions > 0 ? round1(c.activeWeighted / c.sessions) : 0,
      avgQuickbackPct: c.sessions > 0 ? round1(c.quickbackWeighted / c.sessions) : 0,
      deadClicks: c.deadClicks,
      rageClicks: c.rageClicks,
      scriptErrors: c.scriptErrors,
    }))
    .sort((a, b) => b.sessions - a.sessions);

  const totalSessions = urlDeviceRows.reduce((s, r) => s + r.sessions, 0);
  const totalDeadClicks = urlDeviceRows.reduce((s, r) => s + r.deadClicks, 0);
  const totalRageClicks = urlDeviceRows.reduce((s, r) => s + r.rageClicks, 0);
  const totalScriptErrors = urlDeviceRows.reduce((s, r) => s + r.scriptErrors, 0);
  const scrollAcc = urlDeviceRows.reduce(
    (a, r) => (r.scrollDepth !== null ? { w: a.w + r.scrollDepth * r.sessions, n: a.n + r.sessions } : a),
    { w: 0, n: 0 }
  );

  return {
    summary: {
      sessions3d: totalSessions,
      avgScrollDepth: scrollAcc.n > 0 ? round1(scrollAcc.w / scrollAcc.n) : null,
      deadClicks3d: totalDeadClicks,
      rageClicks3d: totalRageClicks,
      scriptErrors3d: totalScriptErrors,
      frictionPagesCount: frictionPages.length,
      mobileScrollGapCount: mobileScrollGaps.length,
    },
    frictionPages: frictionPages.slice(0, 20),
    mobileScrollGaps: mobileScrollGaps.slice(0, 10),
    topUrlDevices: urlDeviceRows.slice(0, 30),
    channels,
    channelSources: channelSourceDeviceRows.slice(0, 30),
  };
}

async function clarityQuery(token, params, { fetchImpl = fetch } = {}) {
  const qs = new URLSearchParams(params).toString();
  const res = await fetchImpl(`${CLARITY_ENDPOINT}?${qs}`, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 429) {
    const err = new Error('Clarity 10/day quota reached');
    err.code = 'QUOTA_429';
    throw err;
  }
  if (!res.ok) throw new Error(`Clarity HTTP ${res.status}`);
  return res.json();
}

/**
 * 汇总本地按天保存的 Clarity 历史快照，突破官方 API 最多 3 天的限制。
 */
export function summarizeClarityHistory(historyDir, siteId, { days = 30 } = {}) {
  if (!historyDir || !fs.existsSync(historyDir)) return [];
  const prefix = `${siteId}-`;
  const files = fs.readdirSync(historyDir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
    .sort()
    .slice(-days);
  const points = [];
  for (const f of files) {
    try {
      const snap = JSON.parse(fs.readFileSync(path.join(historyDir, f), 'utf8'));
      const date = snap.date || f.slice(prefix.length, -5);
      const s = snap.insights?.summary;
      if (s) {
        points.push({
          date,
          sessions3d: s.sessions3d,
          avgScrollDepth: s.avgScrollDepth,
          deadClicks3d: s.deadClicks3d,
          rageClicks3d: s.rageClicks3d,
          scriptErrors3d: s.scriptErrors3d,
          frictionPagesCount: s.frictionPagesCount,
        });
      }
    } catch { /* ignore corrupted snapshot */ }
  }
  return points;
}

/**
 * 拉取单个站点的 Clarity 多维度数据（每站仅耗 2 次配额），带同日缓存与按日归档。
 */
export async function fetchClarityMultiDim({
  siteId,
  token,
  historyDir = path.resolve('data/history/clarity'),
  numOfDays = 3,
  force = false,
  today = new Date().toISOString().slice(0, 10),
  fetchImpl = fetch,
} = {}) {
  if (!token) return null;
  fs.mkdirSync(historyDir, { recursive: true });
  const cacheFile = path.join(historyDir, `${siteId}-${today}.json`);

  if (!force && fs.existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      return {
        status: 'cached',
        date: today,
        numOfDays: cached.numOfDays || numOfDays,
        insights: cached.insights,
        historyPoints: summarizeClarityHistory(historyDir, siteId),
      };
    } catch { /* fall through to fresh fetch */ }
  }

  try {
    const [urlDeviceBlocks, channelSourceDeviceBlocks] = await Promise.all([
      clarityQuery(token, { numOfDays: String(numOfDays), dimension1: 'URL', dimension2: 'Device' }, { fetchImpl }),
      clarityQuery(token, { numOfDays: String(numOfDays), dimension1: 'Channel', dimension2: 'Source', dimension3: 'Device' }, { fetchImpl }),
    ]);

    const insights = analyzeClarityInsights({ urlDeviceBlocks, channelSourceDeviceBlocks });
    const snapshot = {
      siteId,
      date: today,
      fetchedAt: new Date().toISOString(),
      numOfDays,
      insights,
    };
    fs.writeFileSync(cacheFile, JSON.stringify(snapshot, null, 2));
    return {
      status: 'ok',
      date: today,
      numOfDays,
      insights,
      historyPoints: summarizeClarityHistory(historyDir, siteId),
    };
  } catch (err) {
    if (err?.code === 'QUOTA_429') {
      return {
        status: 'quota_429',
        warning: err.message,
        historyPoints: summarizeClarityHistory(historyDir, siteId),
      };
    }
    return {
      status: 'error',
      error: String(err?.message || err).slice(0, 200),
      historyPoints: summarizeClarityHistory(historyDir, siteId),
    };
  }
}

export { round3 };
