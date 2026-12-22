// 为某个站生成 IndexNow 密钥并写入 sites.json：npm run indexnow-key -- --site <id>
// 同时生成 data/indexnow/<id>/<密钥>.txt，需上传到网站根目录。已有密钥不覆盖。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assignKey, keyFileName, keyFileUrl } from './lib/indexnow-key.mjs';

async function main() {
  const i = process.argv.indexOf('--site');
  const siteId = i > -1 ? process.argv[i + 1] : '';
  if (!siteId) {
    console.error('Usage: npm run indexnow-key -- --site <siteId>');
    process.exit(1);
  }
  if (!fs.existsSync('sites.json')) {
    console.error('sites.json not found. Run `npm run login` or copy sites.example.json to sites.json first.');
    process.exit(1);
  }
  const sites = JSON.parse(fs.readFileSync('sites.json', 'utf8'));
  const { site, key, created } = assignKey(sites, siteId);
  if (created) fs.writeFileSync('sites.json', JSON.stringify(sites, null, 2) + '\n');

  const dir = path.join('data', 'indexnow', site.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, keyFileName(key));
  fs.writeFileSync(file, key);

  console.log(created ? `Generated a new IndexNow key for ${site.domain} and saved it to sites.json.` : `${site.domain} already has an IndexNow key; kept it.`);
  console.log(`Upload "${file}" to the web root so that this URL returns the key:\n  ${keyFileUrl(site.domain, key)}`);
  console.log('Then push with: npm run indexnow -- --site ' + site.id + ' --from-sitemap');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(String(err?.message || err)); process.exit(1); });
}
