// IndexNow 推送工具：
// 1. 直接推送指定 URL：npm run indexnow -- https://example.com/a https://example.com/b
// 2. 按 sitemap 批量推送未推过（或全部）URL：npm run indexnow -- --site main-site --from-sitemap [--all] [--limit 1000]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchSitemapUrls } from './lib/geo-hygiene.mjs';
import { checkKeyFile } from './lib/indexnow-key.mjs';

export function batchUrls(urls, batchSize = 500) {
  const out = [];
  for (let i = 0; i < urls.length; i += batchSize) {
    out.push(urls.slice(i, i + batchSize));
  }
  return out;
}

export function filterNewUrls(urls, pushedHistory = {}, forceAll = false) {
  const unique = [...new Set(urls.map((u) => String(u || '').trim()).filter(Boolean))];
  if (forceAll) return unique;
  return unique.filter((u) => !pushedHistory[u]);
}

export async function pushIndexNowBatches({ host, key, urls, batchSize = 500, fetchImpl = fetch }) {
  const batches = batchUrls(urls, batchSize);
  const results = [];
  for (const urlList of batches) {
    const res = await fetchImpl('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host, key, urlList }),
      signal: AbortSignal.timeout(20_000),
    });
    results.push({ status: res.status, ok: res.ok, count: urlList.length });
  }
  return results;
}

function parseCliArgs(argv) {
  const opts = { siteId: '', fromSitemap: false, forceAll: false, limit: 1000, urls: [], skipCheck: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--site') opts.siteId = argv[++i] || '';
    else if (a === '--from-sitemap') opts.fromSitemap = true;
    else if (a === '--all') opts.forceAll = true;
    else if (a === '--skip-check') opts.skipCheck = true;
    else if (a === '--limit') opts.limit = Math.max(1, parseInt(argv[++i] || '1000', 10) || 1000);
    else if (!a.startsWith('--')) opts.urls.push(a);
  }
  return opts;
}

async function ensureKeyReachable(host, key, skip) {
  if (skip) return;
  const r = await checkKeyFile(host, key);
  if (!r.ok) {
    console.error(`IndexNow key file is not reachable (${r.reason}): ${r.url}\nUpload it to the web root first (generate with \`npm run indexnow-key -- --site <id>\`), or pass --skip-check. Nothing was pushed.`);
    process.exit(1);
  }
}

async function main() {
  try { process.loadEnvFile('.env'); } catch { /* 没有 .env */ }
  const opts = parseCliArgs(process.argv.slice(2));
  const sites = JSON.parse(fs.readFileSync(fs.existsSync('sites.json') ? 'sites.json' : 'sites.example.json', 'utf8'));

  if (opts.fromSitemap) {
    const site = sites.find((s) => s.id === opts.siteId || s.domain === opts.siteId);
    if (!site) {
      console.error('Usage: npm run indexnow -- --site <siteId> --from-sitemap [--all] [--limit 1000]');
      process.exit(1);
    }
    const key = site.indexNowKey || process.env.INDEXNOW_KEY;
    if (!key) {
      console.error(`Missing indexNowKey for ${site.domain} in sites.json or INDEXNOW_KEY env`);
      process.exit(1);
    }
    await ensureKeyReachable(site.domain, key, opts.skipCheck);
    const sitemapUrl = site.sitemapUrl || `https://${site.domain}/sitemap.xml`;
    const sm = await fetchSitemapUrls(sitemapUrl);
    if (!sm.ok) {
      console.error(`Failed to fetch sitemap ${sitemapUrl}: ${sm.error}`);
      process.exit(1);
    }

    const histDir = path.resolve('data/history');
    fs.mkdirSync(histDir, { recursive: true });
    const histFile = path.join(histDir, `indexnow-${site.id}.json`);
    let pushed = {};
    try { pushed = JSON.parse(fs.readFileSync(histFile, 'utf8')); } catch { pushed = {}; }

    const toPush = filterNewUrls(sm.urls, pushed, opts.forceAll).slice(0, opts.limit);
    if (!toPush.length) {
      console.log(`All ${sm.urls.length} sitemap URL(s) for ${site.domain} were already pushed (use --all to force re-push).`);
      return;
    }

    const results = await pushIndexNowBatches({ host: site.domain, key, urls: toPush });
    const now = new Date().toISOString();
    let okCount = 0;
    let cursor = 0;
    for (const r of results) {
      console.log(`IndexNow batch HTTP ${r.status} for ${r.count} URL(s) on ${site.domain}`);
      if (r.ok) {
        okCount += r.count;
        for (const u of toPush.slice(cursor, cursor + r.count)) pushed[u] = now;
      }
      cursor += r.count;
    }
    fs.writeFileSync(histFile, JSON.stringify(pushed, null, 2));
    console.log(`Done: pushed ${okCount}/${toPush.length} URL(s) from ${sitemapUrl} (history saved to ${histFile})`);
    return;
  }

  if (!opts.urls.length) {
    console.error('Usage:\n  node src/indexnow.mjs <url1> [url2...]\n  node src/indexnow.mjs --site <siteId> --from-sitemap [--all] [--limit 1000]');
    process.exit(1);
  }

  const host = new URL(opts.urls[0]).host;
  const site = sites.find((s) => s.domain === host);
  const key = site?.indexNowKey || process.env.INDEXNOW_KEY;
  if (!key) {
    console.error(`Missing indexNowKey for ${host} in sites.json or INDEXNOW_KEY env`);
    process.exit(1);
  }

  await ensureKeyReachable(host, key, opts.skipCheck);
  const results = await pushIndexNowBatches({ host, key, urls: opts.urls });
  for (const r of results) {
    console.log(`IndexNow HTTP ${r.status} for ${r.count} URL(s) on ${host}`);
  }
  for (const u of opts.urls) {
    const gscInspect = `https://search.google.com/search-console/inspect?resource_id=${encodeURIComponent(site?.gscSiteUrl || `https://${host}/`)}&id=${encodeURIComponent(u)}`;
    console.log(`Google manual inspect: ${gscInspect}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(String(err?.message || err)); process.exit(1); });
}
