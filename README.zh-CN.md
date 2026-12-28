# multi-site-seo-dashboard

[![CI](https://github.com/lindaro169/multi-site-seo-dashboard/actions/workflows/ci.yml/badge.svg)](https://github.com/lindaro169/multi-site-seo-dashboard/actions/workflows/ci.yml)

[English](README.md) | **简体中文**

本地优先的多站点 SEO / GEO 工作台，适合同时运营几个小站（`b2b`、`b2c`、`content`、`tool`、`saas`）、并使用 AI 编码助手（Claude Code、Codex、Antigravity、WorkBuddy、Cursor、Windsurf）的人。

所有数据都在你自己的电脑上处理，保存为普通的 JSON / JSONL / Markdown 快照。没有托管的看板，也不用注册账号。可选的免 Cookie 访问统计服务部署在你自己的 Cloudflare 账号里，用免费版即可。

## 在 AI 助手里使用

支持本地（`stdio`）MCP 服务的客户端都能用，包括 Claude Code、Codex、Antigravity、WorkBuddy、Cursor、Claude Desktop。需要 [Node.js](https://nodejs.org) 20.12 或更高版本；不需要执行 `npm install`。

### 1. 安装

**让 AI 帮你装**（适用于能执行命令的客户端，如 Claude Code、Codex、Antigravity）。把这句话发给它：

> 帮我安装 https://github.com/lindaro169/multi-site-seo-dashboard ：检查 Node.js 版本，克隆项目，然后把 `src/mcp-server.mjs` 添加到你的 MCP 服务里。

**或者自己装：**

```bash
git clone https://github.com/lindaro169/multi-site-seo-dashboard.git
```

然后注册 MCP 服务，把 `/ABS/PATH/TO` 换成项目所在的文件夹。Windows 上路径用正斜杠（`C:/Users/you/multi-site-seo-dashboard/src/mcp-server.mjs`）。下文的 `~` 指用户主目录（Windows 为 `%USERPROFILE%`）。`claude`、`codex`、`agy` 命令需要装有对应客户端的命令行工具，没有的话请直接改配置文件。

| 客户端 | 接入方法 |
|---|---|
| Claude Code | `claude mcp add --scope user seo-dashboard -- node /ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs` |
| Codex | `codex mcp add seo-dashboard -- node /ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs`，或把下面的 TOML 写进 `~/.codex/config.toml` |
| Antigravity | `agy mcp add seo-dashboard node /ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs`，或把下面的 JSON 写进 `~/.gemini/config/mcp_config.json` |
| WorkBuddy | 把下面的 JSON 写进 `~/.workbuddy/mcp.json`，或在自定义连接器 / MCP 设置界面里添加（不同版本的菜单名称不同） |
| Claude Desktop、Cursor 等 | 把下面的 JSON 写进客户端的 MCP 配置文件（`claude_desktop_config.json`、`~/.cursor/mcp.json` 等） |

```json
{
  "mcpServers": {
    "seo-dashboard": {
      "command": "node",
      "args": ["/ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs"]
    }
  }
}
```

Codex 用的是 TOML：

```toml
[mcp_servers.seo-dashboard]
command = "node"
args = ["/ABS/PATH/TO/multi-site-seo-dashboard/src/mcp-server.mjs"]
```

如果配置文件里已经有其他服务，只把 `seo-dashboard` 这一项加进 `mcpServers`。保存后重启客户端。如果提示找不到 `node`，把 `command` 换成 `which node`（Windows 用 `where node`）输出的完整路径。

### 2. 连接数据

> 检查 SEO 看板配置，连接我的 Google Search Console 和 GA4，拉取数据并打开看板。

浏览器会打开 Google 登录页。授权是只读的，**两个**权限框都要勾上。站点会从 Search Console 读取并写入 `sites.json`。

### 3. 直接用大白话提问

| 你说 | 调用的 MCP 工具 |
|---|---|
| “`example.com` 现在怎么样，要优化什么？” | `get_site_report`：搜索表现、流量和停留时长、询盘从哪来、关键词升降，再按优先级列出要优化的内容（同时打开该站点的看板） |
| “刷新我的 SEO 数据。” | `refresh_snapshots` |
| “上周流量为什么掉了？” | `run_drop_diagnosis` |
| “审查一下 `https://example.com/pricing`。” | `get_page_audit_context` |
| “记录一下刚才对这个页面做的修改。” | `log_optimization` |
| “之前的优化有效果吗？” | `review_optimizations`（对比修改前后各 28 天） |

## 功能

| 模块 | 能得到什么 | 数据来源 |
|---|---|---|
| Search Console | 按页面 × 关键词对比最近 90 天与前 90 天：排名 7–20 几乎零点击的页面、排名 8–20 的种子词、高展示低点击率页面、流量下滑页面、按站点类型筛的高意向词、可做 FAQ / Schema 的问句；另有**生成式 AI**（`scope: "generativeAi"`）的页面级点击、展示、点击率和 AI 展示占比 | Google Search Console API（Google 登录或服务账号），或手动导出 |
| GA4 | 7 天会话、活跃用户、互动率、关键事件、前 10 落地页，以及**各渠道转化率**（`organic_search`、`ai`、`social`、`direct`） | Google Analytics Data API（同一套授权） |
| 行为与体验 | Microsoft Clarity 多维分析（`URL × 设备`：无效点击、暴躁点击、快速返回、脚本错误、手机与桌面滚动差距；`渠道 × 来源 × 设备` 质量），当天缓存节省配额，本地累积超过 API 3 天上限的历史 | Microsoft Clarity Data Export API（每个项目一个 token） |
| Bing 与收录 | Bing 收录页数、14 天收录下跌 ≥20% 告警、7 / 30 天点击和展示；IndexNow 单条或按 sitemap 批量推送 | Bing Webmaster API（免费 key）+ IndexNow |
| GEO 基础体检 | 本地 HTTP 检查（`robots.txt` 的 AI 爬虫规则、`/llms.txt`、`Organization` + `sameAs` 结构化数据、sitemap 与 GSC、Bing 收录覆盖对比），每日历史趋势 | 直接 HTTP 检查 + 本地 JSONL |
| AI 爬虫 | 7 天内 AI 搜索、AI 训练、搜索引擎和 SEO 爬虫的成功抓取（2xx）、AI 搜索爬虫抓得最多的页面、4xx / 5xx 次数。按 User-Agent 识别，可能被伪造 | Cloudflare GraphQL Analytics（只读 token） |
| 免 Cookie 统计 | PV / UV、AI 助手带来的访客、AI 落地页、热门落地页、国家、机房流量占比、假流量告警 | 你自己部署的收数 Worker + D1 |
| 竞品与 AI 可见度（付费，可选） | 竞品关键词缺口、多引擎 AI 可见度探测及竞品被引用排名、外链缺口、实时搜索结果和行业对标 | [AgentGate](https://agentgate.top)，按量付费，无月费 |

每个数据源都是可选的，没配置的显示 `N/A`。

## 命令行快速开始

习惯用终端的话：

```bash
git clone https://github.com/lindaro169/multi-site-seo-dashboard.git && cd multi-site-seo-dashboard
cp .env.example .env               # Windows PowerShell：Copy-Item .env.example .env
npm run login                      # 用 Google 账号授权（只读），按 Search Console 站点生成 sites.json
npm run doctor                     # 检查本地配置（加 -- --live 测试只读接口连通性）
npm run fetch                      # 写入 data/latest/*.json 和 data/history/*.jsonl
npm run serve                      # 打开终端里打印的网址
```

分步清单和排错见 [docs/SETUP.md](docs/SETUP.md)（英文）。

## 可选数据源

在 `.env` 里填写，变量说明见 `.env.example`。

- **Google 服务账号**（无人值守时代替浏览器登录）：JSON 密钥放到项目目录，设置 `GOOGLE_APPLICATION_CREDENTIALS`，并把服务账号邮箱加到 Search Console 和 GA4。
- **Microsoft Clarity**：每个项目的 token 写进 `.env`，在 `sites.json` 里用 `clarityTokenEnv` 指向变量名。
- **Bing Webmaster**：设置 `BING_WEBMASTER_API_KEY`。IndexNow 推送先用 `npm run indexnow-key -- --site <站点id>` 生成密钥文件。
- **AI 爬虫监控**：创建权限为 Zone → Analytics → Read 的 Cloudflare token，设置 `CLOUDFLARE_API_TOKEN`，并在 `sites.json` 里填每个站点的 `cfZoneId`。
- **Bing AI Performance**：没有 API，把导出的 CSV 存为 `data/raw/<站点id>-bing-ai*.csv`。
- **免 Cookie 访问统计**：部署 `collector/` 并在各站点加跟踪代码，步骤见[英文 README 的 Cookieless Analytics 部分](README.md#cookieless-analytics-optional)。
- **AgentGate**：设置 `AGENTGATE_KEY`，用于 `npm run competitor-gap` 和 `npm run geo-probe`。`geo-probe` 只发送你输入的问题；只有显式加 `--use-gsc-queries` 才会发送从 Search Console 数据里挑出的问句。

## Agent Skills

位于 `.claude/skills/`，读取本地快照。在 Claude Code 里打开项目目录即可使用；其他客户端请用上面的 MCP 工具。

| 指令 | 用途 |
|---|---|
| `/weekly-patrol` | 全部站点的 Top 5 问题，并对照改版记录 |
| `/audit-page <url>` | 按站点类型给出标题、描述、H2、体验和 FAQ 修改建议 |
| `/index-push <urls>` | IndexNow 推送和 Google 检查链接 |
| `/geo-check` | GEO 基础体检与 AI 流量 |
| `/funnel-audit` | 渠道转化率与体验问题 |
| `/keyword-expand <站点id> [竞品域名]` | 从排名 8–20 的种子词扩展长尾词 |

## 隐私

- Google 授权 token 只保存在你的电脑上（`~/.seo-dashboard/google-oauth.json`），`npm run logout` 可撤销并删除。
- 看板只监听本机（`127.0.0.1`）。
- 免 Cookie 统计不存 IP、完整 User-Agent 和查询参数，超过 90 天的数据会删除。

## 许可证

MIT
