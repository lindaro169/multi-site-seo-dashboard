// 防止误把令牌、密钥、账号标识提交进开源仓库：扫描 git 跟踪的所有文本文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

// 刻意公开的值：Google 桌面应用 OAuth 客户端（Google 文档说明其 secret 不算机密）
const ALLOWED = [
  /999811947381-[a-z0-9]+\.apps\.googleusercontent\.com/,
  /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/,
];

const PATTERNS = [
  ['Google OAuth secret', /GOCSPX-[A-Za-z0-9_-]{20,}/],
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
  ['私钥块', /-----BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY-----/],
  ['AgentGate / 通用 sk- 密钥', /\b(?:sk|agy)_(?:live|test)?_?[A-Za-z0-9]{16,}/],
  ['GitHub 令牌', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['Cloudflare / 其他赋值型凭据', /\b(?:CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|INGEST_SECRET|STATS_TOKEN|HASH_SECRET|AGENTGATE_KEY|COLLECTOR_INGEST_SECRET)\s*[=:]\s*["']?[A-Za-z0-9_-]{16,}/],
  ['32 位以上十六进制串', /\b[0-9a-f]{32,}\b/],
  ['workers.dev 个人子域（占位符 xxx/example/your 除外）', /\b[a-z0-9-]+\.(?!xxx\b|example\b|your)[a-z0-9-]+\.workers\.dev\b/],
];

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
  .filter((f) => !/(^|\/)package-lock\.json$/.test(f))
  .filter((f) => fs.existsSync(f));

test('入库文件里没有令牌、密钥或个人账号标识', () => {
  const hits = [];
  for (const file of tracked) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (text.includes('\0')) continue; // 二进制
    // 先把刻意公开的值挖掉，再检查其余内容
    for (const ok of ALLOWED) text = text.replace(new RegExp(ok.source, 'g'), '');
    text.split(/\r?\n/).forEach((line, i) => {
      for (const [name, re] of PATTERNS) {
        if (re.test(line)) hits.push(`${file}:${i + 1} ${name}`);
      }
    });
  }
  assert.deepEqual(hits, [], `发现疑似敏感信息（不会打印内容）：\n${hits.join('\n')}`);
});

test('.gitignore 仍然挡住本地敏感文件', () => {
  const ignore = fs.readFileSync('.gitignore', 'utf8');
  const lines = ignore.split(/\r?\n/);
  for (const entry of ['.env', '.dev.vars', 'sites.json', 'data/', '*.local.json', 'service-account*.json']) {
    assert.ok(lines.includes(entry), `.gitignore 缺少 ${entry}`);
  }
});
