// Astro + @astrojs/cloudflare 站：放到 src/pages/s/t.ts（逻辑与 Pages 版相同）
// wrangler.jsonc 的 vars 加 SITE_ID、SITE_DOMAIN、COLLECTOR_URL；Secret 加 COLLECTOR_INGEST_SECRET
// @astrojs/cloudflare 15 起改用 cloudflare.config.ts：env 里写 SITE_ID: bindings.text('...') 等，密钥写 COLLECTOR_INGEST_SECRET: bindings.secret()
// 可选：services 绑定 { "binding": "COLLECTOR", "service": "seo-dashboard-collector" }（仅限收数 Worker 在同一个 Cloudflare 账号）
// 变量从 cloudflare:workers 读取：Astro 6 起 locals.runtime.env 已移除，这种写法新旧版本都能用
import type { APIRoute } from 'astro';
import { env as workerEnv } from 'cloudflare:workers';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const env = workerEnv as any;
  const cf = (request as any).cf;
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
