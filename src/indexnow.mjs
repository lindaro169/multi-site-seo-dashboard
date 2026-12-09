import fs from 'node:fs';

try { process.loadEnvFile('.env'); } catch { /* 没有 .env */ }

const urls = process.argv.slice(2);
if (!urls.length) {
  console.error('Usage: node src/indexnow.mjs <url1> [url2...]');
  process.exit(1);
}

const host = new URL(urls[0]).host;
const sites = JSON.parse(fs.readFileSync(fs.existsSync('sites.json') ? 'sites.json' : 'sites.example.json', 'utf8'));
const site = sites.find((s) => s.domain === host);
const key = site?.indexNowKey || process.env.INDEXNOW_KEY;

if (!key) {
  console.error(`Missing indexNowKey for ${host} in sites.json or INDEXNOW_KEY env`);
  process.exit(1);
}

const res = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host, key, urlList: urls }),
});

console.log(`IndexNow HTTP ${res.status} for ${urls.length} URL(s) on ${host}`);
for (const u of urls) {
  const gscInspect = `https://search.google.com/search-console/inspect?resource_id=${encodeURIComponent(site?.gscSiteUrl || `https://${host}/`)}&id=${encodeURIComponent(u)}`;
  console.log(`Google manual inspect: ${gscInspect}`);
}
