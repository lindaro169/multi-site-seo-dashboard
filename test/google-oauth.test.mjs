import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SCOPES, browserOpenCommand, buildAuthUrl, buildSitesDraft, discoverGoogleSites, getOAuthAccessToken, loadTokens, logout, oauthClient,
  pkcePair, resetOAuthCache, resolveGoogleToken, runLogin, saveTokens,
} from '../src/lib/google-oauth.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-test-'));
const makeEnv = (dir) => ({
  GOOGLE_OAUTH_CLIENT_ID: 'cid', GOOGLE_OAUTH_CLIENT_SECRET: 'csec', GOOGLE_OAUTH_TOKEN_FILE: path.join(dir, 'sub', 'google-oauth.json'),
});
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

test('PKCE：challenge 是 verifier 的 SHA-256（base64url）', () => {
  const { verifier, challenge } = pkcePair();
  assert.equal(challenge, crypto.createHash('sha256').update(verifier).digest('base64url'));
  assert.ok(verifier.length >= 43);
  assert.notEqual(pkcePair().verifier, verifier);
});

test('授权链接：带 PKCE、离线访问、只读作用域和 state', () => {
  const u = new URL(buildAuthUrl({ clientId: 'cid', redirectUri: 'http://127.0.0.1:5555/callback', challenge: 'ch', state: 'st' }));
  const p = u.searchParams;
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(p.get('client_id'), 'cid');
  assert.equal(p.get('code_challenge'), 'ch');
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.equal(p.get('access_type'), 'offline');
  assert.equal(p.get('state'), 'st');
  assert.equal(p.get('scope'), SCOPES.join(' '));
  assert.ok(SCOPES.every((s) => s.endsWith('.readonly')));
});

test('令牌文件：POSIX 下权限 600、目录 700，全平台读回一致', () => {
  const dir = tmp();
  const file = path.join(dir, 'sub', 't.json');
  saveTokens(file, { refresh_token: 'r' });
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  }
  assert.deepEqual(loadTokens(file), { refresh_token: 'r' });
  assert.equal(loadTokens(path.join(dir, 'missing.json')), null);
});

test('browserOpenCommand：按 macOS / Windows / Linux 构造安全启动参数且拒绝非 HTTP 协议', () => {
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=1&redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcallback';
  const mac = browserOpenCommand(url, 'darwin');
  assert.equal(mac.cmd, 'open');
  assert.deepEqual(mac.args, [url]);

  const win = browserOpenCommand(url, 'win32', { PATH: 'C:\\Windows' });
  assert.equal(win.cmd, 'powershell.exe');
  assert.equal(win.options.env.SEO_DASHBOARD_AUTH_URL, url);
  assert.equal(win.options.windowsHide, true);
  assert.ok(!win.args.join(' ').includes(url), 'Windows URL 应经环境变量传递而非拼入命令行');

  const linux = browserOpenCommand(url, 'linux');
  assert.equal(linux.cmd, 'xdg-open');
  assert.deepEqual(linux.args, [url]);

  assert.throws(() => browserOpenCommand('file:///etc/passwd', 'linux'), /non-HTTP/);
});

test('getOAuthAccessToken：没登录返回 null；登录后用 refresh_token 换令牌并缓存；失效时提示重新登录', async () => {
  resetOAuthCache();
  const env = makeEnv(tmp());
  assert.equal(await getOAuthAccessToken({ env }), null);

  saveTokens(env.GOOGLE_OAUTH_TOKEN_FILE, { refresh_token: 'rt' });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: init.body.toString() }); return json({ access_token: 'at1', expires_in: 3600 }); };
  assert.equal(await getOAuthAccessToken({ env, fetchImpl }), 'at1');
  assert.equal(await getOAuthAccessToken({ env, fetchImpl }), 'at1');
  assert.equal(calls.length, 1);
  assert.match(calls[0].body, /grant_type=refresh_token/);
  assert.match(calls[0].body, /refresh_token=rt/);

  resetOAuthCache();
  const revoked = async () => json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
  await assert.rejects(getOAuthAccessToken({ env, fetchImpl: revoked }), /npm run login/);
  resetOAuthCache();
});

test('resolveGoogleToken：登录过优先用登录；没登录也没服务账号返回 null', async () => {
  resetOAuthCache();
  const env = makeEnv(tmp());
  assert.equal(await resolveGoogleToken({ env }), null);
  saveTokens(env.GOOGLE_OAUTH_TOKEN_FILE, { refresh_token: 'rt' });
  const fetchImpl = async () => json({ access_token: 'oauth-token', expires_in: 3600 });
  assert.equal(await resolveGoogleToken({ env: { ...env, GOOGLE_APPLICATION_CREDENTIALS: '/does/not/matter.json' }, fetchImpl }), 'oauth-token');
  resetOAuthCache();
});

// 模拟浏览器：拿到授权链接后，按给定的回调参数请求本机回环地址
function fakeBrowser(callbacks) {
  const seen = [];
  const openBrowser = (authUrl) => {
    const u = new URL(authUrl);
    const redirect = u.searchParams.get('redirect_uri');
    const state = u.searchParams.get('state');
    (async () => {
      for (const make of callbacks) {
        const q = make(state);
        seen.push((await fetch(`${redirect}?${new URLSearchParams(q)}`)).status);
      }
    })();
  };
  return { openBrowser, seen };
}

test('runLogin：state 不对的请求被拒绝且继续等；正确回调后用 PKCE 换令牌并保存，报告缺失的作用域', async () => {
  resetOAuthCache();
  const env = makeEnv(tmp());
  let exchange;
  const fetchImpl = async (url, init) => {
    exchange = { url, params: new URLSearchParams(init.body.toString()) };
    return json({ access_token: 'at', refresh_token: 'rt', scope: SCOPES[0], expires_in: 3600 });
  };
  const browser = fakeBrowser([() => ({ code: 'evil', state: 'wrong' }), (state) => ({ code: 'good', state })]);
  let authUrl;
  const result = await runLogin({
    env, fetchImpl, log: () => {}, timeoutMs: 10_000,
    openBrowser: (u) => { authUrl = new URL(u); browser.openBrowser(u); },
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(browser.seen, [400, 200]);
  assert.equal(exchange.params.get('code'), 'good');
  assert.equal(exchange.params.get('client_secret'), 'csec');
  // 换令牌时带的 verifier 必须能对上授权链接里的 challenge
  assert.equal(crypto.createHash('sha256').update(exchange.params.get('code_verifier')).digest('base64url'), authUrl.searchParams.get('code_challenge'));
  assert.equal(exchange.params.get('redirect_uri'), authUrl.searchParams.get('redirect_uri'));
  assert.match(authUrl.searchParams.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.equal(result.accessToken, 'at');
  assert.deepEqual(result.missing, [SCOPES[1]]);
  assert.equal(loadTokens(env.GOOGLE_OAUTH_TOKEN_FILE).refresh_token, 'rt');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(env.GOOGLE_OAUTH_TOKEN_FILE).mode & 0o777, 0o600);
  }
});

test('runLogin：用户拒绝授权、没有 refresh_token、没配客户端、超时都会报错且不留令牌', async () => {
  const env = makeEnv(tmp());
  const denied = fakeBrowser([(state) => ({ error: 'access_denied', state })]);
  await assert.rejects(runLogin({ env, fetchImpl: async () => json({}), log: () => {}, openBrowser: denied.openBrowser }), /access_denied/);

  const noRefresh = fakeBrowser([(state) => ({ code: 'c', state })]);
  await assert.rejects(
    runLogin({ env, fetchImpl: async () => json({ access_token: 'at', scope: SCOPES.join(' ') }), log: () => {}, openBrowser: noRefresh.openBrowser }),
    /refresh token/,
  );
  assert.equal(loadTokens(env.GOOGLE_OAUTH_TOKEN_FILE), null);

  // 已内置默认客户端：未设环境变量时也有可用的 client id
  assert.match(oauthClient({}).clientId, /\.apps\.googleusercontent\.com$/);
  await assert.rejects(runLogin({ env, log: () => {}, openBrowser: () => {}, timeoutMs: 50 }), /timed out/i);
});

test('logout：撤销令牌并删除本地文件；撤销失败也删除本地文件', async () => {
  const env = makeEnv(tmp());
  assert.deepEqual(await logout({ env }), { removed: false, revoked: false });
  saveTokens(env.GOOGLE_OAUTH_TOKEN_FILE, { refresh_token: 'rt' });
  let revokeBody = '';
  assert.deepEqual(await logout({ env, fetchImpl: async (url, init) => { revokeBody = init.body.toString(); return new Response('{}', { status: 200 }); } }), { removed: true, revoked: true });
  assert.equal(revokeBody, 'token=rt');
  assert.equal(fs.existsSync(env.GOOGLE_OAUTH_TOKEN_FILE), false);

  saveTokens(env.GOOGLE_OAUTH_TOKEN_FILE, { refresh_token: 'rt' });
  assert.deepEqual(await logout({ env, fetchImpl: async () => { throw new Error('offline'); } }), { removed: true, revoked: false });
  assert.equal(fs.existsSync(env.GOOGLE_OAUTH_TOKEN_FILE), false);
});

test('发现站点：列出 GSC 站点与 GA4 属性，并按数据流域名生成 sites.json 草稿', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/webmasters/v3/sites')) {
      return json({ siteEntry: [
        { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' },
        { siteUrl: 'https://www.example.com/', permissionLevel: 'siteFullUser' },
        { siteUrl: 'https://shop.other.org/', permissionLevel: 'siteRestrictedUser' },
        { siteUrl: 'https://nope.net/', permissionLevel: 'siteUnverifiedUser' },
      ] });
    }
    if (url.includes('accountSummaries')) {
      return json({ accountSummaries: [{ propertySummaries: [{ property: 'properties/111', displayName: 'Main' }, { property: 'properties/222', displayName: 'Other' }] }] });
    }
    if (url.includes('properties/111/dataStreams')) return json({ dataStreams: [{ webStreamData: { defaultUri: 'https://www.example.com' } }] });
    if (url.includes('properties/222/dataStreams')) return json({ dataStreams: [{ webStreamData: { defaultUri: 'https://shop.other.org' } }] });
    throw new Error(`unexpected ${url}`);
  };
  const found = await discoverGoogleSites('tok', { fetchImpl });
  assert.equal(found.gsc.length, 3);
  assert.deepEqual(found.ga4.map((p) => [p.propertyId, p.hosts]), [['111', ['example.com']], ['222', ['shop.other.org']]]);

  assert.deepEqual(buildSitesDraft(found), [
    { id: 'example-com', domain: 'example.com', gscSiteUrl: 'sc-domain:example.com', gscSearchTypes: ['web'], ga4PropertyId: '111' },
    { id: 'shop-other-org', domain: 'shop.other.org', gscSiteUrl: 'https://shop.other.org/', gscSearchTypes: ['web'], ga4PropertyId: '222' },
  ]);
});
