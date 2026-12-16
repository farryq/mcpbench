import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { benchmarkStdioMcpServer, buildDemoReport } from "../src/index.js";

describe("mcpbench real stdio MCP server benchmark & schema fuzzer", () => {
  it("benchmarks a live stdio JSON-RPC 2.0 MCP server end-to-end", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcpbench-"));
    const mockServer = path.join(tmp, "mock-mcp.mjs");
    fs.writeFileSync(
      mockServer,
      `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2024-11-05", serverInfo: { name: "mock" } } }) + "\\n");
  } else if (req.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { tools: [{ name: "ping", description: "Check service health cleanly", inputSchema: { type: "object", properties: {} } }] } }) + "\\n");
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "Method not found" } }) + "\\n");
  }
});
`
    );

    const report = await benchmarkStdioMcpServer(process.execPath, [mockServer], { iterations: 5 });
    expect(report.toolsCount).toBe(1);
    expect(report.toolsListLatency.samples).toBe(5);
    expect(report.fuzzInvalidMethodHandled).toBe(true);
    expect(report.schemaIssues).toHaveLength(0);
    expect(report.score).toBe(100);
    expect(report.grade).toBe("A");
  });

  it("catches schema issues in demo report", () => {
    const rep = buildDemoReport();
    expect(rep.schemaIssues.some((i) => i.rule === "MCPB001-MISSING-TOOL-DESCRIPTION")).toBe(true);
    expect(rep.schemaIssues.some((i) => i.rule === "MCPB003-NON-OBJECT-ROOT-SCHEMA")).toBe(true);
  });
});
