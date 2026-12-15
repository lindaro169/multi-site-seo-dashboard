// Astro + @astrojs/cloudflare 站：放到 src/pages/s/t.ts（逻辑与 Pages 版相同）
// wrangler.jsonc 的 vars 加 SITE_ID、SITE_DOMAIN、COLLECTOR_URL；Secret 加 COLLECTOR_INGEST_SECRET
// 可选：services 绑定 { "binding": "COLLECTOR", "service": "seo-dashboard-collector" }
import type { APIRoute } from 'astro';

export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
  const env = (locals as any).runtime.env;
  const cf = (locals as any).runtime.cf ?? (request as any).cf;
  const host = new URL(request.url).hostname.replace(/^www\./, '');
  if (!env.SITE_DOMAIN || host !== env.SITE_DOMAIN) return Response.json({ disabled: true });
  const init: RequestInit = {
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
      'X-Client-ASN': String(cf?.asn ?? ''),
      'X-Client-AS-Org': String(cf?.asOrganization ?? '').slice(0, 60),
    },
  };
  const send = env.COLLECTOR ? env.COLLECTOR.fetch('https://collector/ingest', init) : fetch(`${env.COLLECTOR_URL}/ingest`, init);
  await send.catch(() => null);
  return new Response(null, { status: 204 });
};
