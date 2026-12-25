// 一键自检 CLI：
//   npm run doctor              离线静态检查（默认，零网络请求、不耗配额）
//   npm run doctor -- --live    额外执行安全的只读在线连通性检测（跳过 Clarity 配额与 AgentGate 付费接口）
//   npm run doctor -- --json    输出结构化 JSON（供脚本或 AI Agent 使用）
import { isMainModule, loadEnvSafe } from './lib/cli.mjs';
import { formatDoctorReport, runDoctor } from './lib/doctor.mjs';

export function parseDoctorArgs(argv = []) {
  const set = new Set(argv);
  return {
    live: set.has('--live'),
    json: set.has('--json'),
  };
}

async function main() {
  loadEnvSafe('.env');
  const opts = parseDoctorArgs(process.argv.slice(2));
  const report = await runDoctor({ live: opts.live });
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatDoctorReport(report));
  }
  if (!report.ok) process.exit(1);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(String(err?.message || err));
    process.exit(1);
  });
}
