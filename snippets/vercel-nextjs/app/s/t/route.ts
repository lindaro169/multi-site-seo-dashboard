// Next.js App Router (Vercel / 自建 Node) 站：放到 app/s/t/route.ts
// 环境变量：SITE_ID、SITE_DOMAIN、COLLECTOR_URL（收数 Worker 地址）、COLLECTOR_INGEST_SECRET
export async function POST(request: Request) {
  const host = new URL(request.url).hostname.replace(/^www\./, '');
  const siteDomain = process.env.SITE_DOMAIN || '';
  const collectorUrl = (process.env.COLLECTOR_URL || '').replace(/\/$/, '');
  if (!siteDomain || host !== siteDomain || !collectorUrl) {
    return Response.json({ disabled: true });
  }
  const body = (await request.text()).slice(0, 2048);
  const forwardedFor = request.headers.get('x-forwarded-for') || '';
  const clientIp = request.headers.get('cf-connecting-ip') || forwardedFor.split(',')[0]?.trim() || '';
  const country = request.headers.get('cf-ipcountry') || request.headers.get('x-vercel-ip-country') || '';

  await fetch(`${collectorUrl}/ingest`, {
    method: 'POST',
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-Ingest-Secret': process.env.COLLECTOR_INGEST_SECRET || '',
      'X-Site-Id': process.env.SITE_ID || '',
      'X-Site-Host': siteDomain,
      'X-Client-IP': clientIp,
      'X-Client-UA': request.headers.get('user-agent') || '',
      'X-Client-Country': country,
      'X-Client-ASN': request.headers.get('x-client-asn') || '',
      'X-Client-AS-Org': '',
    },
  }).catch(() => null);

  return new Response(null, { status: 204 });
}
