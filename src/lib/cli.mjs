// 跨平台 CLI 工具函数：统一主模块判定、.env 安全加载与 Node 版本检查。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 判断当前模块是否作为 CLI 入口直接运行。
 * Windows 上 process.argv[1] 可能是相对路径或盘符大小写与 fileURLToPath 不一致，统一先 resolve 再比较。
 */
export function isMainModule(metaUrl, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1 || !metaUrl) return false;
  const actual = path.resolve(argv1);
  const expected = path.resolve(fileURLToPath(metaUrl));
  return platform === 'win32'
    ? actual.toLowerCase() === expected.toLowerCase()
    : actual === expected;
}

/** 安全加载 .env（文件不存在时不报错） */
export function loadEnvSafe(file = '.env') {
  try {
    if (typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(file);
    }
  } catch { /* 没有 .env 就只用已有环境变量 */ }
}

/** 解析 Node 版本字符串，如 "v20.12.0" -> [20, 12, 0] */
export function parseNodeVersion(version = process.versions.node) {
  const m = String(version || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** 判断 Node 版本是否满足最低要求 */
export function isNodeVersionAtLeast(version, min = [20, 12, 0]) {
  const parsed = Array.isArray(version) ? version : parseNodeVersion(version);
  if (!parsed) return false;
  for (let i = 0; i < 3; i++) {
    if (parsed[i] > min[i]) return true;
    if (parsed[i] < min[i]) return false;
  }
  return true;
}
