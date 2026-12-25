// Google OAuth 2.0 登录（桌面应用 + 本机回环地址 + PKCE）：用户 `npm run login` 点一次授权，不用建服务账号。
// 令牌只存在用户自己的电脑上（~/.seo-dashboard/google-oauth.json，权限 600），没有任何服务器经手。
// 开发者只需配一次：在 Google Cloud 建「桌面应用」类型的 OAuth 客户端，把 Client ID 和 Client secret 填进 OAUTH_CLIENT。
// 按 Google 官方说明，桌面应用的 client secret 不算机密，可以随源码发布；也可以用环境变量
// GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET 覆盖（自己建客户端的用户用这个）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fetchJson, getAccessToken, loadServiceAccount } from './google.mjs';

// 桌面应用类型客户端：按 Google 文档，其 secret 不视为机密，可随开源代码分发。
export const OAUTH_CLIENT = {
  clientId: '999811947381-fbc75oom9hpvgjoh25c3dhognh7sg9ok.apps.googleusercontent.com',
  clientSecret: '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',
};

export const SCOPES = [
  'https://www.googleapis.com/auth/webmasters.readonly',
  'https://www.googleapis.com/auth/analytics.readonly',
];

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const RELOGIN_HINT = 'Google authorization is missing, expired or revoked. Run `npm run login` again.';

export function oauthClient(env = process.env) {
  return {
    clientId: env.GOOGLE_OAUTH_CLIENT_ID || OAUTH_CLIENT.clientId,
    clientSecret: env.GOOGLE_OAUTH_CLIENT_SECRET || OAUTH_CLIENT.clientSecret,
  };
}

export function tokenFilePath(env = process.env) {
  return env.GOOGLE_OAUTH_TOKEN_FILE || path.join(os.homedir(), '.seo-dashboard', 'google-oauth.json');
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function pkcePair() {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function buildAuthUrl({ clientId, redirectUri, challenge, state }) {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    // offline + consent：保证每次登录都拿到 refresh_token
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  }).toString();
  return u.toString();
}

export function saveTokens(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  if (process.platform !== 'win32') {
    fs.chmodSync(file, 0o600);
  }
}

export function loadTokens(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const form = (params) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(params),
});

export async function exchangeCode({ code, verifier, redirectUri, client, fetchImpl }) {
  return fetchJson(TOKEN_URL, form({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    client_id: client.clientId,
    client_secret: client.clientSecret,
  }), { fetchImpl });
}

let cached = null;

/** 用保存的 refresh_token 换 access_token；没登录过返回 null，授权失效抛出带重新登录提示的错误 */
export async function getOAuthAccessToken({ env = process.env, fetchImpl } = {}) {
  const file = tokenFilePath(env);
  const saved = loadTokens(file);
  if (!saved?.refresh_token) return null;
  if (cached && cached.file === file && cached.exp > Date.now() + 60_000) return cached.token;
  const client = oauthClient(env);
  try {
    const data = await fetchJson(TOKEN_URL, form({
      grant_type: 'refresh_token',
      refresh_token: saved.refresh_token,
      client_id: client.clientId,
      client_secret: client.clientSecret,
    }), { fetchImpl });
    cached = { file, token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
    return cached.token;
  } catch (err) {
    if (/expired or revoked|invalid_grant/i.test(err.message)) throw new Error(RELOGIN_HINT);
    throw err;
  }
}

/** 取 Google 访问令牌：登录过（npm run login）优先用登录；否则用服务账号；都没有返回 null */
export async function resolveGoogleToken({ env = process.env, fetchImpl } = {}) {
  const oauth = await getOAuthAccessToken({ env, fetchImpl });
  if (oauth) return oauth;
  const key = loadServiceAccount(env.GOOGLE_APPLICATION_CREDENTIALS);
  return key ? getAccessToken(key, { fetchImpl }) : null;
}

export function resetOAuthCache() {
  cached = null;
}

/** 按平台构造打开浏览器的子进程参数；Windows 通过环境变量传给 PowerShell，避免 cmd 对 & 和 % 的转义破坏 OAuth URL */
export function browserOpenCommand(url, platform = process.platform, env = process.env) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Refusing to open non-HTTP URL: ${parsed.protocol}`);
  }
  if (platform === 'darwin') {
    return { cmd: 'open', args: [url], options: { stdio: 'ignore', detached: true } };
  }
  if (platform === 'win32') {
    return {
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:SEO_DASHBOARD_AUTH_URL'],
      options: {
        stdio: 'ignore',
        detached: true,
        windowsHide: true,
        env: { ...env, SEO_DASHBOARD_AUTH_URL: url },
      },
    };
  }
  return { cmd: 'xdg-open', args: [url], options: { stdio: 'ignore', detached: true } };
}

function openInBrowser(url) {
  const { cmd, args, options } = browserOpenCommand(url);
  const child = spawn(cmd, args, options);
  child.on('error', () => {});
  child.unref();
}

const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h2>${title}</h2><p>${body}</p></body>`;

/**
 * 登录：开本机回环端口 → 打开浏览器授权 → 校验 state → 用 PKCE 换令牌 → 保存。
 * 只监听 127.0.0.1，随机端口，收到第一个合法回调后立即关闭。
 */
export async function runLogin({ env = process.env, fetchImpl, openBrowser = openInBrowser, log = console.log, timeoutMs = 300_000 } = {}) {
  const client = oauthClient(env);
  if (!client.clientId || !client.clientSecret) {
    throw new Error('No Google OAuth client configured. Set OAUTH_CLIENT in src/lib/google-oauth.mjs, or GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET.');
  }
  const { verifier, challenge } = pkcePair();
  const state = b64url(crypto.randomBytes(16));
  const server = http.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
  const authUrl = buildAuthUrl({ clientId: client.clientId, redirectUri, challenge, state });

  let timer;
  try {
    const code = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Login timed out after 5 minutes. Run `npm run login` again.')), timeoutMs);
      server.on('request', (req, res) => {
        const u = new URL(req.url, redirectUri);
        const reply = (status, title, body) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page(title, body)); };
        if (u.pathname !== '/callback') return reply(404, 'Not found', '');
        // state 不对说明不是我们发起的请求：拒绝，继续等真正的回调
        if (u.searchParams.get('state') !== state) return reply(400, 'Invalid request', 'State mismatch. Return to the terminal and try again.');
        const error = u.searchParams.get('error');
        if (error) {
          reply(400, 'Authorization was not granted', 'You can close this tab and run `npm run login` again.');
          return reject(new Error(`Authorization failed: ${error}`));
        }
        const got = u.searchParams.get('code');
        if (!got) return reply(400, 'Invalid request', 'Missing authorization code.');
        reply(200, 'Signed in', 'You can close this tab and return to the terminal.');
        resolve(got);
      });
      log('Opening your browser to sign in with Google. If it does not open, visit:\n' + authUrl + '\n');
      try { openBrowser(authUrl); } catch { /* 打不开就让用户手动点上面的链接 */ }
    });

    const data = await exchangeCode({ code, verifier, redirectUri, client, fetchImpl });
    if (!data.refresh_token) throw new Error('Google did not return a refresh token. Remove this app at https://myaccount.google.com/permissions and run `npm run login` again.');
    const granted = String(data.scope || '').split(' ').filter(Boolean);
    const missing = SCOPES.filter((s) => !granted.includes(s));
    saveTokens(tokenFilePath(env), { refresh_token: data.refresh_token, scope: data.scope || '', saved_at: new Date().toISOString() });
    resetOAuthCache();
    return { accessToken: data.access_token, granted, missing, file: tokenFilePath(env) };
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections?.();
  }
}

/** 退出：先向 Google 撤销令牌，再删除本地文件；撤销失败也删除本地文件 */
export async function logout({ env = process.env, fetchImpl = fetch } = {}) {
  const file = tokenFilePath(env);
  const saved = loadTokens(file);
  if (!saved) return { removed: false, revoked: false };
  let revoked = false;
  try {
    const res = await fetchImpl(REVOKE_URL, form({ token: saved.refresh_token }));
    revoked = res.ok;
  } catch { /* 网络失败时只删本地 */ }
  fs.rmSync(file, { force: true });
  resetOAuthCache();
  return { removed: true, revoked };
}

const hostOf = (u) => {
  try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
};

/** 列出这个账号能访问的 Search Console 站点和 GA4 属性（含网站数据流的域名，用来对应站点） */
export async function discoverGoogleSites(token, { fetchImpl, maxProperties = 50 } = {}) {
  const headers = { Authorization: `Bearer ${token}` };
  const get = (url) => fetchJson(url, { headers }, { fetchImpl });

  const gscData = await get('https://www.googleapis.com/webmasters/v3/sites');
  const gsc = (gscData.siteEntry || [])
    .filter((s) => s.permissionLevel !== 'siteUnverifiedUser')
    .map((s) => ({ siteUrl: s.siteUrl, permissionLevel: s.permissionLevel }));

  const properties = [];
  let pageToken = '';
  do {
    const q = new URLSearchParams({ pageSize: '200', ...(pageToken ? { pageToken } : {}) });
    const data = await get(`https://analyticsadmin.googleapis.com/v1beta/accountSummaries?${q}`);
    for (const acc of data.accountSummaries || []) {
      for (const p of acc.propertySummaries || []) {
        properties.push({ propertyId: String(p.property || '').replace('properties/', ''), displayName: p.displayName || '' });
      }
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken && properties.length < maxProperties);

  const ga4 = [];
  for (const p of properties.slice(0, maxProperties)) {
    let hosts = [];
    try {
      const streams = await get(`https://analyticsadmin.googleapis.com/v1beta/properties/${encodeURIComponent(p.propertyId)}/dataStreams`);
      hosts = (streams.dataStreams || []).map((d) => hostOf(d.webStreamData?.defaultUri)).filter(Boolean);
    } catch { /* 没有权限看数据流时，只是对应不上域名 */ }
    ga4.push({ ...p, hosts });
  }
  return { gsc, ga4 };
}

/** 由发现结果生成 sites.json 草稿：每个 GSC 站点一项，按域名对应 GA4 属性；同域名优先用 sc-domain: 资源 */
export function buildSitesDraft({ gsc, ga4 }) {
  const byDomain = new Map();
  for (const s of gsc) {
    const domain = s.siteUrl.startsWith('sc-domain:') ? s.siteUrl.slice('sc-domain:'.length).toLowerCase() : hostOf(s.siteUrl);
    if (!domain) continue;
    if (!byDomain.has(domain) || s.siteUrl.startsWith('sc-domain:')) byDomain.set(domain, s.siteUrl);
  }
  return [...byDomain].map(([domain, gscSiteUrl]) => {
    const match = ga4.find((p) => p.hosts.some((h) => h === domain || h.endsWith(`.${domain}`)));
    return {
      id: domain.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      domain,
      gscSiteUrl,
      gscSearchTypes: ['web'],
      ga4PropertyId: match?.propertyId || '',
    };
  });
}
