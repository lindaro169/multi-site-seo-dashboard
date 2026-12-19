// 通用 Vercel Serverless Function（非 Next.js 站点，如 Vite/Astro/静态站）：放到 api/s/t.js
// 环境变量：SITE_ID、SITE_DOMAIN、COLLECTOR_URL（收数 Worker 地址）、COLLECTOR_INGEST_SECRET
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].toLowerCase().replace(/^www\./, '');
  const siteDomain = (process.env.SITE_DOMAIN || '').toLowerCase().replace(/^www\./, '');
  const collectorUrl = (process.env.COLLECTOR_URL || '').replace(/\/$/, '');
  if (!siteDomain || rawHost !== siteDomain || !collectorUrl) {
    return res.status(200).json({ disabled: true });
  }

  const body = (typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {})).slice(0, 2048);
  const forwardedFor = String(req.headers['x-forwarded-for'] || '');
  const clientIp = String(req.headers['cf-connecting-ip'] || forwardedFor.split(',')[0] || '').trim();
  const country = String(req.headers['cf-ipcountry'] || req.headers['x-vercel-ip-country'] || '');

  await fetch(`${collectorUrl}/ingest`, {
    method: 'POST',
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-Ingest-Secret': process.env.COLLECTOR_INGEST_SECRET || '',
      'X-Site-Id': process.env.SITE_ID || '',
      'X-Site-Host': siteDomain,
      'X-Client-IP': clientIp,
      'X-Client-UA': String(req.headers['user-agent'] || ''),
      'X-Client-Country': country,
      'X-Client-ASN': String(req.headers['x-client-asn'] || ''),
      'X-Client-AS-Org': '',
    },
  }).catch(() => null);

  return res.status(204).end();
}
