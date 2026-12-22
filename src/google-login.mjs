// npm run login          用 Google 账号授权（只读 Search Console 和 GA4），令牌只存在本机
// npm run logout         撤销授权并删除本机令牌
import fs from 'node:fs';
import { buildSitesDraft, discoverGoogleSites, logout, runLogin } from './lib/google-oauth.mjs';

const SITES_FILE = 'sites.json';

async function main() {
  if (process.argv.includes('--logout')) {
    const r = await logout();
    console.log(!r.removed ? 'Not signed in.' : r.revoked ? 'Signed out and revoked the Google authorization.' : 'Local token removed. Revoke the app at https://myaccount.google.com/permissions to finish.');
    return;
  }

  const result = await runLogin();
  console.log(`Signed in. Token saved to ${result.file} (readable only by you).`);
  if (result.missing.length) {
    console.log('Warning: these permissions were not granted, so the matching data will show N/A:');
    for (const s of result.missing) console.log(`  - ${s}`);
    console.log('Run `npm run login` again and keep all boxes ticked.');
  }

  const found = await discoverGoogleSites(result.accessToken);
  const draft = buildSitesDraft(found);
  console.log(`\nFound ${found.gsc.length} Search Console site(s) and ${found.ga4.length} GA4 propert${found.ga4.length === 1 ? 'y' : 'ies'}.`);

  if (!fs.existsSync(SITES_FILE)) {
    if (draft.length) {
      fs.writeFileSync(SITES_FILE, JSON.stringify(draft, null, 2) + '\n');
      console.log(`Created ${SITES_FILE} with ${draft.length} site(s). Add "type" (b2b|b2c|content|tool|saas) and other optional fields as needed.`);
      for (const s of draft) console.log(`  ${s.domain}  GSC ${s.gscSiteUrl}  GA4 ${s.ga4PropertyId || '(no matching property)'}`);
    }
  } else {
    const existing = new Set(JSON.parse(fs.readFileSync(SITES_FILE, 'utf8')).map((s) => s.domain));
    const fresh = draft.filter((s) => !existing.has(s.domain));
    if (fresh.length) {
      console.log(`${SITES_FILE} already exists and was not changed. Not yet listed:`);
      for (const s of fresh) console.log(`  ${s.domain}  gscSiteUrl: ${s.gscSiteUrl}  ga4PropertyId: ${s.ga4PropertyId || '(none)'}`);
    }
  }
  console.log('\nNext: npm run fetch');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
