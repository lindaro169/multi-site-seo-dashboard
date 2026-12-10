// Cloudflare Pages 站：放到站点根目录 functions/s/t.js
// 环境变量：SITE_ID、SITE_DOMAIN、COLLECTOR_URL（收数 Worker 地址）、COLLECTOR_INGEST_SECRET（Secret）
// 可选：绑定服务 COLLECTOR（同账号内部调用，比走公网快）
export async function onRequestPost({ request, env }) {
  const host = new URL(request.url).hostname.replace(/^www\./, '');
  if (!env.SITE_DOMAIN || host !== env.SITE_DOMAIN) return Response.json({ disabled: true });
  const init = {
    method: 'POST',
    body: (await request.text()).slice(0, 2048),
    headers: {
      'Content-Type': 'application/json',
      'X-Ingest-Secret': env.COLLECTOR_INGEST_SECRET,
      'X-Site-Id': env.SITE_ID,
      'X-Site-Host': env.SITE_DOMAIN,
      'X-Client-IP': request.headers.get('CF-Connecting-IP') || '',
      'X-Client-UA': request.headers.get('User-Agent') || '',
      'X-Client-Country': request.headers.get('CF-IPCountry') || '',
      // Cloudflare 免费提供的访客网络（运营商/机房），不是 IP
      'X-Client-ASN': String(request.cf?.asn ?? ''),
      'X-Client-AS-Org': String(request.cf?.asOrganization ?? '').slice(0, 60),
    },
  };
  const send = env.COLLECTOR ? env.COLLECTOR.fetch('https://collector/ingest', init) : fetch(`${env.COLLECTOR_URL}/ingest`, init);
  // 收数失败不影响网站本身
  await send.catch(() => null);
  return new Response(null, { status: 204 });
}
