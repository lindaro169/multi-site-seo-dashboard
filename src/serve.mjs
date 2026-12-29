// npm run serve：在本机打开看板。只监听 127.0.0.1，只开放看板页、看板用到的 site-brief.mjs 和 data/latest/，
// 项目目录里的 .env、service-account.json、sites.json 等一律不可访问。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModule } from './lib/cli.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4321;
const TYPES = { '.html': 'text/html', '.json': 'application/json', '.mjs': 'text/javascript', '.md': 'text/markdown' };
const ALLOWED = /^\/(dashboard\/index\.html|src\/lib\/(site|geo)-brief\.mjs|data\/latest\/[\w.-]+\.(json|md))$/;

function handle(root, req, res) {
  const send = (status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(body);
  };
  // 只认本机域名，避免恶意网页通过 DNS 重绑定读取数据
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return send(403, 'Forbidden');

  let urlPath = req.url.split('?')[0];
  if (urlPath === '/' || urlPath === '/dashboard') return send(302, '', { Location: '/dashboard/' });
  if (urlPath === '/dashboard/') urlPath = '/dashboard/index.html';
  if (!ALLOWED.test(urlPath)) return send(404, 'Not found');

  fs.readFile(path.join(root, urlPath), (err, body) => {
    if (err) return send(404, 'Not found');
    send(200, body, { 'Content-Type': `${TYPES[path.extname(urlPath)]}; charset=utf-8` });
  });
}

function listen(root, port) {
  const server = http.createServer((req, res) => handle(root, req, res));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

/** 端口被占用时往后顺延，最多试 10 个 */
export async function startServer({ root = ROOT, port = PORT, attempts = 10 } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await listen(root, port && port + i);
    } catch (err) {
      if (err.code !== 'EADDRINUSE' || i + 1 >= attempts) throw err;
    }
  }
}

// 打印 127.0.0.1 而不是 localhost：localhost 可能先解析到 ::1，撞上占着同一端口的其他服务
if (isMainModule(import.meta.url)) {
  startServer().then(
    (server) => console.log(`Dashboard: http://127.0.0.1:${server.address().port}/dashboard/  (Ctrl+C to stop)`),
    (err) => {
      console.error(err.code === 'EADDRINUSE' ? `Ports ${PORT}-${PORT + 9} are all in use.` : err.message);
      process.exit(1);
    },
  );
}
