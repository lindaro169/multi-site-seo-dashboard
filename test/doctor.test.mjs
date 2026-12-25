import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMainModule, isNodeVersionAtLeast, parseNodeVersion } from '../src/lib/cli.mjs';
import { formatDoctorReport, runDoctor } from '../src/lib/doctor.mjs';
import { SCOPES, resetOAuthCache, saveTokens } from '../src/lib/google-oauth.mjs';

const mkTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-test-'));
const jsonRes = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

test('cli.mjs：版本比较与跨平台主模块判定', () => {
  assert.deepEqual(parseNodeVersion('v20.12.0'), [20, 12, 0]);
  assert.equal(isNodeVersionAtLeast('20.12.0', [20, 12, 0]), true);
  assert.equal(isNodeVersionAtLeast('20.11.9', [20, 12, 0]), false);
  assert.equal(isNodeVersionAtLeast('22.0.0', [20, 12, 0]), true);
  assert.equal(isNodeVersionAtLeast('24.8.0', [20, 12, 0]), true);

  const selfPath = fileURLToPath(import.meta.url);
  assert.equal(isMainModule(import.meta.url, selfPath), true);
  assert.equal(isMainModule(import.meta.url, path.relative(process.cwd(), selfPath)), true);
  assert.equal(isMainModule(import.meta.url, selfPath.toUpperCase(), 'win32'), true);
  assert.equal(isMainModule(import.meta.url, ''), false);
});

test('doctor 离线检查：全新空目录不报错（exit ok），明确提示下一步', async () => {
  const dir = mkTmp();
  try {
    const report = await runDoctor({
      cwd: dir,
      env: { GOOGLE_OAUTH_TOKEN_FILE: path.join(dir, 'missing-oauth.json') },
      nodeVersion: '20.12.0',
    });
    assert.equal(report.ok, true);
    assert.equal(report.summary.fail, 0);
    assert.ok(report.summary.warn >= 3);
    assert.equal(report.checks.find((c) => c.id === 'runtime.node')?.status, 'ok');
    assert.equal(report.checks.find((c) => c.id === 'config.sites')?.status, 'warn');
    assert.equal(report.checks.find((c) => c.id === 'google.auth')?.status, 'warn');
    const text = formatDoctorReport(report);
    assert.match(text, /npm run login/);
    assert.match(text, /\[OK\]/);
    assert.match(text, /\[WARN\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor 离线检查：拦截 Node 版本过低、GA4 填错 G-ID、非法 domain、重复 id 与坏 JSON，且不泄露密钥', async () => {
  const dir = mkTmp();
  const secretToken = 'super_secret_token_never_print_123456';
  try {
    fs.writeFileSync(path.join(dir, '.env'), `CLOUDFLARE_API_TOKEN=${secretToken}\n`);
    fs.writeFileSync(path.join(dir, 'sites.json'), JSON.stringify([
      {
        id: 'dup-site',
        domain: 'https://bad.example.com/',
        type: 'unknown_type',
        ga4PropertyId: 'G-ABCD1234',
        cfZoneId: 'not-a-hex-zone',
        clarityTokenEnv: 'CLARITY_TOKEN_CUSTOM',
        indexNowKey: 'bad!',
      },
      {
        id: 'dup-site',
        domain: 'ok.example.org',
        ga4PropertyId: 'properties/987654321',
      },
    ], null, 2));

    const report = await runDoctor({
      cwd: dir,
      env: {
        GOOGLE_OAUTH_TOKEN_FILE: path.join(dir, 'no-oauth.json'),
        CLOUDFLARE_API_TOKEN: secretToken,
        ANALYTICS_STATS_URL: 'not-a-url',
        ANALYTICS_STATS_TOKEN: secretToken,
      },
      nodeVersion: '18.20.0',
    });

    assert.equal(report.ok, false);
    assert.equal(report.checks.find((c) => c.id === 'runtime.node')?.status, 'fail');
    assert.equal(report.checks.find((c) => c.id === 'sites.dup-site.domain')?.status, 'fail');
    assert.equal(report.checks.find((c) => c.id === 'sites.dup-site.ga4')?.status, 'fail');
    assert.equal(report.checks.find((c) => c.id === 'sites.dup-site.indexnow')?.status, 'fail');
    assert.equal(report.checks.find((c) => c.id === 'sites.dup-site.id')?.status, 'fail');
    assert.equal(report.checks.find((c) => c.id === 'collector.config')?.status, 'fail');
    assert.equal(report.checks.find((c) => c.id === 'sites.dup-site.clarity')?.status, 'warn');

    const serialized = JSON.stringify(report) + '\n' + formatDoctorReport(report);
    assert.ok(!serialized.includes(secretToken), 'doctor 输出中不得包含任何密钥原文');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor --live：执行只读探针并跳过 Clarity / AgentGate，鉴权失败返回 fail', async () => {
  resetOAuthCache();
  const dir = mkTmp();
  try {
    const tokenFile = path.join(dir, 'oauth.json');
    saveTokens(tokenFile, { refresh_token: 'rt_test', scope: SCOPES.join(' ') });
    fs.writeFileSync(path.join(dir, '.env'), '');
    fs.writeFileSync(path.join(dir, 'sites.json'), JSON.stringify([
      {
        id: 'acme',
        domain: 'acme.example',
        type: 'saas',
        gscSiteUrl: 'sc-domain:acme.example',
        ga4PropertyId: '123456789',
        cfZoneId: 'a'.repeat(32),
        clarityTokenEnv: 'CLARITY_TOKEN_ACME',
        indexNowKey: 'abcd1234efgh5678',
      },
    ], null, 2));
    fs.mkdirSync(path.join(dir, 'data', 'latest'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data', 'latest', 'overview.json'), JSON.stringify([{ siteId: 'acme', updatedAt: '2026-12-25T00:00:00Z' }]));

    const calledUrls = [];
    const fetchImpl = async (url) => {
      calledUrls.push(String(url));
      if (String(url).includes('oauth2.googleapis.com/token')) return jsonRes({ access_token: 'at_live', expires_in: 3600 });
      if (String(url).includes('webmasters/v3/sites')) return jsonRes({ siteEntry: [{ siteUrl: 'sc-domain:acme.example' }] });
      if (String(url).includes('api.cloudflare.com/client/v4/graphql')) return jsonRes({ data: { viewer: { zones: [{ agents: [], errors: [], aiPages: [] }] } } });
      if (String(url).includes('ssl.bing.com/webmaster/api.svc/json/GetCrawlStats')) return jsonRes({ d: [] });
      if (String(url).includes('ssl.bing.com/webmaster/api.svc/json/GetRankAndTrafficStats')) return jsonRes({ d: [] });
      if (String(url).includes('collector.example.workers.dev/api/stats')) return jsonRes({ sites: [{ site_id: 'acme', pv: 10 }] });
      if (String(url) === 'https://acme.example/abcd1234efgh5678.txt') return new Response('abcd1234efgh5678', { status: 200 });
      throw new Error(`unexpected url: ${url}`);
    };

    const report = await runDoctor({
      cwd: dir,
      env: {
        GOOGLE_OAUTH_TOKEN_FILE: tokenFile,
        CLOUDFLARE_API_TOKEN: 'cf_tok',
        CLARITY_TOKEN_ACME: 'clarity_tok',
        BING_WEBMASTER_API_KEY: 'bing_key',
        ANALYTICS_STATS_URL: 'https://collector.example.workers.dev',
        ANALYTICS_STATS_TOKEN: 'stats_tok',
        AGENTGATE_KEY: 'agy_tok',
      },
      live: true,
      fetchImpl,
    });

    assert.equal(report.ok, true);
    assert.equal(report.summary.fail, 0);
    assert.equal(report.checks.find((c) => c.id === 'live.google')?.status, 'ok');
    assert.equal(report.checks.find((c) => c.id === 'live.cf.acme')?.status, 'ok');
    assert.equal(report.checks.find((c) => c.id === 'live.bing.acme')?.status, 'ok');
    assert.equal(report.checks.find((c) => c.id === 'live.collector')?.status, 'ok');
    assert.equal(report.checks.find((c) => c.id === 'live.indexnow.acme')?.status, 'ok');
    assert.ok(!calledUrls.some((u) => u.includes('clarity.ms')), '不得调用 Clarity 以保护每日配额');
    assert.ok(!calledUrls.some((u) => u.includes('agentgate.top')), '不得调用 AgentGate 付费接口');

    // 验证 --live 失败分支：Google / Cloudflare / Collector 鉴权报错返回 fail，IndexNow 404 返回 warn
    resetOAuthCache();
    const failFetch = async (url) => {
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return jsonRes({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
      }
      if (String(url).includes('api.cloudflare.com/client/v4/graphql')) {
        return jsonRes({ errors: [{ message: 'Authentication error' }] }, 403);
      }
      if (String(url).includes('ssl.bing.com/webmaster/api.svc/json/')) {
        return jsonRes({ Message: 'InvalidApiKey' }, 403);
      }
      if (String(url).includes('collector.example.workers.dev/api/stats')) {
        return jsonRes({ error: 'Unauthorized' }, 401);
      }
      if (String(url) === 'https://acme.example/abcd1234efgh5678.txt') {
        return new Response('Not Found', { status: 404 });
      }
      throw new Error(`unexpected url: ${url}`);
    };
    const failReport = await runDoctor({
      cwd: dir,
      env: {
        GOOGLE_OAUTH_TOKEN_FILE: tokenFile,
        CLOUDFLARE_API_TOKEN: 'cf_tok',
        BING_WEBMASTER_API_KEY: 'bing_key',
        ANALYTICS_STATS_URL: 'https://collector.example.workers.dev',
        ANALYTICS_STATS_TOKEN: 'wrong_tok',
      },
      live: true,
      fetchImpl: failFetch,
    });
    assert.equal(failReport.ok, false);
    assert.equal(failReport.checks.find((c) => c.id === 'live.google')?.status, 'fail');
    assert.equal(failReport.checks.find((c) => c.id === 'live.cf.acme')?.status, 'fail');
    assert.equal(failReport.checks.find((c) => c.id === 'live.bing.acme')?.status, 'fail');
    assert.equal(failReport.checks.find((c) => c.id === 'live.collector')?.status, 'fail');
    assert.equal(failReport.checks.find((c) => c.id === 'live.indexnow.acme')?.status, 'warn');
  } finally {
    resetOAuthCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor CLI：--json 在空临时目录正常输出合法 JSON 且退出码为 0', () => {
  const dir = mkTmp();
  try {
    const script = fileURLToPath(new URL('../src/doctor.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [script, '--json'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GOOGLE_OAUTH_TOKEN_FILE: path.join(dir, 'no-oauth.json') },
    });
    assert.equal(r.status, 0, r.stderr);
    const parsed = JSON.parse(r.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.mode, 'offline');
    assert.ok(Array.isArray(parsed.checks));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
