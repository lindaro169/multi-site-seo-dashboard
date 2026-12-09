# seo-starter-kit (Local-First Multi-Site SEO & GEO Workbench)

## Quick Start
1. Copy `.env.example` to `.env` and `sites.example.json` to `sites.json`.
2. Run `npm run fetch` to generate aggregated local snapshots in `data/latest/`.
3. Run `npm run serve` and open `http://localhost:4321/dashboard/`.

## AI Agents
- **Zero-MCP Default (Claude Code / Codex / Cursor / Windsurf)**: Use `.claude/skills/*` directly.
- **Optional Local `stdio` MCP (Claude Desktop)**: Point your MCP config to `node /ABS/PATH/TO/seo-starter-kit/src/mcp-server.mjs`.
