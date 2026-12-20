# @farryq/mcpbench

[![npm version](https://img.shields.io/npm/v/@farryq/mcpbench)](https://www.npmjs.com/package/@farryq/mcpbench)
[![CI](https://github.com/farryq/mcpbench/actions/workflows/ci.yml/badge.svg)](https://github.com/farryq/mcpbench/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**1-second local MCP server benchmark, P50/P95/P99 latency profiler, JSON-Schema validator & malformed-input fuzzer over real stdio JSON-RPC 2.0.**

## Quick Start

```bash
# Instant demo
npx @farryq/mcpbench --demo

# Benchmark & fuzz any real local stdio MCP server (10 iterations + CI score gate)
npx @farryq/mcpbench --cmd "node ./dist/mcp-server.js" --iterations 10 --min-score 85

# JSON output for CI dashboards
npx @farryq/mcpbench --cmd "npx -y @modelcontextprotocol/server-filesystem ." --json
```

## GitHub Actions

```yaml
- uses: farryq/mcpbench@v0.4.0
  with:
    command: "node ./dist/mcp-server.js"
    iterations: "10"
    min-score: "80"
    markdown-summary: "true"
```

## The Complete MCP Engineering Suite

- **Weigh & Proxy Token Overhead**: [`@farryq/mcpweigh`](https://github.com/mcpweigh/mcpweigh)
- **Audit Security & Tool Poisoning**: [`@farryq/mcpshield`](https://github.com/farryq/mcpshield)
- **Benchmark Latency & Fuzz Schemas**: **`@farryq/mcpbench`**
- **Debug Agent Trajectories & Tool Loops**: [`@farryq/agenttrace`](https://github.com/farryq/agenttrace)
