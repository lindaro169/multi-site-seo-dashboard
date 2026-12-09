import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEvent, classifySource, cleanPath, constantTimeEqual, detectFakeTraffic, isBotUserAgent, osBrowser, visitorHash,
} from '../collector/src/lib.js';

const CHROME_LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

test('AI 来源：没有 Referer 只有 utm_source 也能认出来', () => {
  assert.deepEqual(classifySource({ utmSource: 'chatgpt.com' }), { source: 'ai:chatgpt', isAi: true, host: '' });
  assert.equal(classifySource({ referrer: 'https://www.perplexity.ai/search?q=x' }).source, 'ai:perplexity');
  assert.equal(classifySource({ referrer: 'https://claude.ai/' }).source, 'ai:claude');
  assert.equal(classifySource({ referrer: 'https://gemini.google.com/app' }).source, 'ai:gemini');
});

test('普通来源分类，站内跳转算 direct', () => {
  assert.equal(classifySource({ referrer: 'https://www.google.com/' }).source, 'search');
  assert.equal(classifySource({ referrer: 'https://www.google.co.uk/' }).source, 'search');
  assert.equal(classifySource({ referrer: 'https://www.reddit.com/r/x' }).source, 'social');
  assert.equal(classifySource({ referrer: 'https://blog.example.org/a' }).source, 'referral');
  assert.equal(classifySource({ referrer: 'https://example.com/b', siteHost: 'example.com' }).source, 'direct');
  assert.equal(classifySource({}).source, 'direct');
  assert.equal(classifySource({ utmSource: 'newsletter' }).source, 'utm:newsletter');
});

test('爬虫和空 UA 不计入', () => {
  assert.equal(isBotUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1)'), true);
  assert.equal(isBotUserAgent('Mozilla/5.0 HeadlessChrome/120'), true);
  assert.equal(isBotUserAgent(''), true);
  assert.equal(isBotUserAgent(SAFARI_MAC), false);
});

test('系统/浏览器粗分', () => {
  assert.equal(osBrowser(CHROME_LINUX), 'Linux/Chrome');
  assert.equal(osBrowser(SAFARI_MAC), 'macOS/Safari');
  assert.equal(osBrowser('Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile'), 'Android/Chrome');
});

test('路径去掉查询参数，避免存下邮箱和 token', () => {
  assert.equal(cleanPath('/reset?email=a@b.com&token=xyz#top'), '/reset');
  assert.equal(cleanPath(''), '/');
});

test('访客哈希：同一天相同，换一天不同，不含原始 IP', async () => {
  const base = { secret: 's', siteId: 'a', ip: '1.2.3.4', ua: 'ua' };
  const d1 = await visitorHash({ ...base, day: '2026-12-09' });
  assert.equal(d1, await visitorHash({ ...base, day: '2026-12-09' }));
  assert.notEqual(d1, await visitorHash({ ...base, day: '2026-12-10' }));
  assert.notEqual(d1, await visitorHash({ ...base, day: '2026-12-09', siteId: 'b' }));
  assert.equal(d1.includes('1.2.3.4'), false);
  assert.equal(d1.length, 32);
});

test('buildEvent：整理入库字段，爬虫和非法站点 ID 返回 null', async () => {
  const ev = await buildEvent({
    body: { p: '/pricing?ref=x', r: '', u: 'chatgpt.com', s: '1440x900' },
    siteId: 'main-site', siteHost: 'example.com', ip: '9.9.9.9', ua: SAFARI_MAC, country: 'US', secret: 's',
    now: Date.UTC(2026, 11, 9),
  });
  assert.equal(ev.path, '/pricing');
  assert.equal(ev.source, 'ai:chatgpt');
  assert.equal(ev.is_ai_source, 1);
  assert.equal(ev.day, '2026-12-09');
  assert.equal(ev.screen, '1440x900');
  assert.equal(JSON.stringify(ev).includes('9.9.9.9'), false);
  assert.equal(await buildEvent({ body: {}, siteId: 'a', ua: 'Googlebot', secret: 's' }), null);
  assert.equal(await buildEvent({ body: {}, siteId: '../x', ua: SAFARI_MAC, secret: 's' }), null);
});

test('假流量告警：三条规则，样本太少不判断', () => {
  assert.deepEqual(detectFakeTraffic({ total: 10, fingerprintCount: 10, legalCount: 10 }), []);
  const alerts = detectFakeTraffic({
    total: 100, fingerprintCount: 45, legalCount: 25,
    referrers: [{ host: 'spam.xyz', views: 20, fingerprintViews: 19 }, { host: 'good.org', views: 20, fingerprintViews: 1 }],
  });
  assert.deepEqual(alerts.map((a) => a.type), ['headless_fingerprint', 'legal_page_spike', 'suspicious_referrer']);
  assert.equal(alerts[2].host, 'spam.xyz');
  assert.deepEqual(detectFakeTraffic({ total: 100, fingerprintCount: 5, legalCount: 2 }), []);
});

test('密钥比较：长度不同或为空一律不通过', () => {
  assert.equal(constantTimeEqual('abc', 'abc'), true);
  assert.equal(constantTimeEqual('abc', 'abd'), false);
  assert.equal(constantTimeEqual('', ''), false);
  assert.equal(constantTimeEqual('abc', 'abcd'), false);
});
