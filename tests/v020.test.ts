import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { benchmarkStdioMcpServer, renderHtmlReport } from "../src/index.js";

describe("mcpbench v0.2.0 tools/call bench, concurrency burst & HTML report", () => {
  it("benchmarks tools/call + concurrent burst against a live stdio MCP server", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcpbench-v020-"));
    const mockServer = path.join(tmp, "mock-mcp.mjs");
    fs.writeFileSync(
      mockServer,
      `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2024-11-05" } }) + "\\n");
  } else if (req.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { tools: [{ name: "echo", description: "Echo input payload safely", inputSchema: { type: "object", properties: { msg: { type: "string" } } } }] } }) + "\\n");
  } else if (req.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { content: [{ type: "text", text: "ok:" + (req.params?.arguments?.msg ?? "") }] } }) + "\\n");
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "Not found" } }) + "\\n");
  }
});
`
    );

    const report = await benchmarkStdioMcpServer(process.execPath, [mockServer], {
      iterations: 4,
      callTool: "echo",
      callArgs: { msg: "hello" },
      concurrency: 5,
    });
    expect(report.toolCallBench?.calls).toBe(4);
    expect(report.toolCallBench?.errors).toBe(0);
    expect(report.concurrencyBurst?.succeeded).toBe(5);
    const html = renderHtmlReport(report);
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("tools/call (echo)");
  });
});
