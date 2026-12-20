import { spawn } from "node:child_process";
import readline from "node:readline";

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface SchemaIssue {
  tool: string;
  rule: string;
  severity: "high" | "medium" | "low";
  message: string;
}

export interface LatencyStats {
  samples: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

export interface ToolCallBenchResult {
  toolName: string;
  calls: number;
  errors: number;
  latency: LatencyStats;
  avgResponseBytes: number;
}

export interface BenchReport {
  command: string;
  initializeMs: number;
  toolsCount: number;
  estimatedSchemaTokens: number;
  toolsListLatency: LatencyStats;
  toolCallBench?: ToolCallBenchResult;
  concurrencyBurst?: { concurrency: number; succeeded: number; totalWallMs: number };
  fuzzInvalidMethodHandled: boolean;
  schemaIssues: SchemaIssue[];
  score: number;
  grade: "A" | "B" | "C" | "D" | "F";
}

export function computeLatencyStats(values: number[]): LatencyStats {
  if (values.length === 0) return { samples: 0, minMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const pct = (p: number) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return Number(sorted[idx].toFixed(2));
  };
  return {
    samples: sorted.length,
    minMs: Number(sorted[0].toFixed(2)),
    p50Ms: pct(50),
    p95Ms: pct(95),
    p99Ms: pct(99),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

export function auditToolSchemas(tools: McpToolDef[]): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  for (const t of tools) {
    if (!t.description || t.description.trim().length < 8) {
      issues.push({
        tool: t.name,
        rule: "MCPB001-MISSING-TOOL-DESCRIPTION",
        severity: "medium",
        message: `Tool "${t.name}" has an empty or overly terse description (hurts LLM tool-selection accuracy).`,
      });
    }
    const schema = t.inputSchema;
    if (!schema || typeof schema !== "object") {
      issues.push({
        tool: t.name,
        rule: "MCPB002-MISSING-INPUT-SCHEMA",
        severity: "high",
        message: `Tool "${t.name}" omits inputSchema.`,
      });
      continue;
    }
    if (schema.type !== "object") {
      issues.push({
        tool: t.name,
        rule: "MCPB003-NON-OBJECT-ROOT-SCHEMA",
        severity: "high",
        message: `Tool "${t.name}" inputSchema root type is "${String(schema.type ?? "undefined")}" instead of "object".`,
      });
    }
    const rawSize = JSON.stringify(schema).length;
    if (rawSize > 4000) {
      issues.push({
        tool: t.name,
        rule: "MCPB004-BLOATED-TOOL-SCHEMA",
        severity: "medium",
        message: `Tool "${t.name}" inputSchema is ${rawSize} bytes (~${Math.ceil(rawSize / 3.8)} tokens), bloating every LLM turn.`,
      });
    }
  }
  return issues;
}

export function scoreBenchReport(
  initializeMs: number,
  toolsListLatency: LatencyStats,
  fuzzInvalidMethodHandled: boolean,
  schemaIssues: SchemaIssue[]
): { score: number; grade: BenchReport["grade"] } {
  let penalty = 0;
  if (initializeMs > 1500) penalty += 15;
  if (toolsListLatency.p95Ms > 500) penalty += 15;
  if (!fuzzInvalidMethodHandled) penalty += 25;
  for (const i of schemaIssues) {
    penalty += i.severity === "high" ? 15 : i.severity === "medium" ? 8 : 3;
  }
  const score = Math.max(0, 100 - penalty);
  const grade: BenchReport["grade"] = score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : score >= 40 ? "D" : "F";
  return { score, grade };
}

export async function benchmarkStdioMcpServer(
  command: string,
  args: string[] = [],
  options: {
    iterations?: number;
    timeoutMs?: number;
    callTool?: string;
    callArgs?: Record<string, unknown>;
    concurrency?: number;
  } = {}
): Promise<BenchReport> {
  const iterations = Math.max(1, options.iterations ?? 5);
  const timeoutMs = options.timeoutMs ?? 8000;

  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  let nextId = 1;

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed) as Record<string, unknown>;
      const id = typeof msg.id === "number" ? msg.id : -1;
      const entry = pending.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.resolve(msg);
      }
    } catch {
      // ignore non-JSON stdout
    }
  });

  const rpc = (method: string, params: Record<string, unknown> = {}): Promise<{ ms: number; res: Record<string, unknown> }> => {
    const id = nextId++;
    const start = performance.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`RPC timeout (${timeoutMs}ms) for ${method}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (res) => resolve({ ms: performance.now() - start, res }),
        reject,
        timer,
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  };

  try {
    const init = await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "mcpbench", version: "0.1.0" },
    });
    const initializeMs = Number(init.ms.toFixed(2));

    const listLatencies: number[] = [];
    let tools: McpToolDef[] = [];
    for (let i = 0; i < iterations; i++) {
      const r = await rpc("tools/list", {});
      listLatencies.push(r.ms);
      const resultObj = r.res.result as { tools?: McpToolDef[] } | undefined;
      if (Array.isArray(resultObj?.tools)) tools = resultObj.tools;
    }

    let toolCallBench: ToolCallBenchResult | undefined;
    if (options.callTool) {
      const callLatencies: number[] = [];
      let callErrors = 0;
      let totalBytes = 0;
      for (let i = 0; i < iterations; i++) {
        const r = await rpc("tools/call", { name: options.callTool, arguments: options.callArgs ?? {} });
        callLatencies.push(r.ms);
        const resObj = r.res.result as { isError?: boolean } | undefined;
        if (r.res.error || resObj?.isError) callErrors++;
        totalBytes += Buffer.byteLength(JSON.stringify(r.res), "utf8");
      }
      toolCallBench = {
        toolName: options.callTool,
        calls: iterations,
        errors: callErrors,
        latency: computeLatencyStats(callLatencies),
        avgResponseBytes: Math.round(totalBytes / iterations),
      };
    }

    let concurrencyBurst: { concurrency: number; succeeded: number; totalWallMs: number } | undefined;
    if (options.concurrency && options.concurrency > 1) {
      const burstStart = performance.now();
      const results = await Promise.allSettled(
        Array.from({ length: options.concurrency }, () => rpc("tools/list", {}))
      );
      const succeeded = results.filter((r) => r.status === "fulfilled").length;
      concurrencyBurst = {
        concurrency: options.concurrency,
        succeeded,
        totalWallMs: Number((performance.now() - burstStart).toFixed(2)),
      };
    }

    let fuzzInvalidMethodHandled = false;
    try {
      const fuzz = await rpc("mcpbench/__nonexistent_fuzz_method__", { bad: [null, 123] });
      fuzzInvalidMethodHandled = Boolean(fuzz.res.error);
    } catch {
      fuzzInvalidMethodHandled = false;
    }

    const toolsListLatency = computeLatencyStats(listLatencies);
    const schemaIssues = auditToolSchemas(tools);
    const estimatedSchemaTokens = Math.ceil(JSON.stringify(tools).length / 3.8);
    const { score, grade } = scoreBenchReport(initializeMs, toolsListLatency, fuzzInvalidMethodHandled, schemaIssues);

    return {
      command: [command, ...args].join(" "),
      initializeMs,
      toolsCount: tools.length,
      estimatedSchemaTokens,
      toolsListLatency,
      toolCallBench,
      concurrencyBurst,
      fuzzInvalidMethodHandled,
      schemaIssues,
      score,
      grade,
    };
  } finally {
    rl.close();
    child.kill("SIGTERM");
  }
}

export function buildDemoReport(): BenchReport {
  const demoTools: McpToolDef[] = [
    { name: "search_issues", description: "Search GitHub issues by query string", inputSchema: { type: "object", properties: { q: { type: "string" } } } },
    { name: "raw_exec", description: "run", inputSchema: { type: "string" } },
  ];
  const lat = computeLatencyStats([18.4, 21.2, 24.8, 19.7, 62.1]);
  const issues = auditToolSchemas(demoTools);
  const { score, grade } = scoreBenchReport(142.5, lat, true, issues);
  return {
    command: "demo-mcp-server (synthetic)",
    initializeMs: 142.5,
    toolsCount: demoTools.length,
    estimatedSchemaTokens: Math.ceil(JSON.stringify(demoTools).length / 3.8),
    toolsListLatency: lat,
    fuzzInvalidMethodHandled: true,
    schemaIssues: issues,
    score,
    grade,
  };
}

export function renderHtmlReport(report: BenchReport): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const issuesHtml =
    report.schemaIssues.length === 0
      ? `<div class="card ok">All ${report.toolsCount} tool schemas passed validation.</div>`
      : report.schemaIssues
          .map((i) => `<div class="card ${i.severity}"><strong>[${i.severity.toUpperCase()}] ${esc(i.rule)}</strong> (${esc(i.tool)}) — ${esc(i.message)}</div>`)
          .join("\n");
  const callHtml = report.toolCallBench
    ? `<div class="pill">tools/call (${esc(report.toolCallBench.toolName)}): p50=${report.toolCallBench.latency.p50Ms}ms · p95=${report.toolCallBench.latency.p95Ms}ms · err=${report.toolCallBench.errors}</div>`
    : "";
  const burstHtml = report.concurrencyBurst
    ? `<div class="pill">Concurrency (${report.concurrencyBurst.concurrency}x): ${report.concurrencyBurst.succeeded}/${report.concurrencyBurst.concurrency} ok in ${report.concurrencyBurst.totalWallMs}ms</div>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><title>mcpbench — ${esc(report.command)}</title>
<style>
  body { font-family: ui-sans-serif, system-ui, sans-serif; background:#0b1120; color:#e2e8f0; padding:24px; }
  .meta { display:flex; gap:12px; flex-wrap:wrap; margin:16px 0; font-size:13px; }
  .pill { background:#1e293b; padding:8px 12px; border-radius:8px; }
  .card { background:#1e293b; padding:12px; border-radius:8px; margin-bottom:8px; border-left:4px solid #38bdf8; font-size:13px; }
  .card.high { border-color:#ef4444; } .card.medium { border-color:#f59e0b; } .card.ok { border-color:#22c55e; }
</style></head>
<body>
  <h1>mcpbench — Score ${report.score}/100 (Grade ${report.grade})</h1>
  <div class="meta">
    <div class="pill">Command: ${esc(report.command)}</div>
    <div class="pill">Initialize: ${report.initializeMs}ms</div>
    <div class="pill">tools/list: p50=${report.toolsListLatency.p50Ms}ms · p95=${report.toolsListLatency.p95Ms}ms · p99=${report.toolsListLatency.p99Ms}ms</div>
    <div class="pill">Tools: ${report.toolsCount} (~${report.estimatedSchemaTokens} tok)</div>
    <div class="pill">Fuzz Resilience: ${report.fuzzInvalidMethodHandled ? "PASS" : "FAIL"}</div>
    ${callHtml}${burstHtml}
  </div>
  ${issuesHtml}
</body></html>`;
}

export function renderTerminal(report: BenchReport): string {
  const lines = [
    `mcpbench — Score: ${report.score}/100 (Grade ${report.grade}) | ${report.command}`,
    `  initialize: ${report.initializeMs}ms · tools: ${report.toolsCount} (~${report.estimatedSchemaTokens.toLocaleString()} tok) · fuzz error-handling: ${report.fuzzInvalidMethodHandled ? "PASS" : "FAIL"}`,
    `  tools/list latency (${report.toolsListLatency.samples} runs): min=${report.toolsListLatency.minMs}ms  p50=${report.toolsListLatency.p50Ms}ms  p95=${report.toolsListLatency.p95Ms}ms  p99=${report.toolsListLatency.p99Ms}ms`,
  ];
  if (report.toolCallBench) {
    lines.push(
      `  tools/call "${report.toolCallBench.toolName}" (${report.toolCallBench.calls} runs): p50=${report.toolCallBench.latency.p50Ms}ms  p95=${report.toolCallBench.latency.p95Ms}ms  err=${report.toolCallBench.errors}  avgBytes=${report.toolCallBench.avgResponseBytes}`
    );
  }
  if (report.concurrencyBurst) {
    lines.push(
      `  concurrency burst (${report.concurrencyBurst.concurrency}x): ${report.concurrencyBurst.succeeded}/${report.concurrencyBurst.concurrency} succeeded in ${report.concurrencyBurst.totalWallMs}ms`
    );
  }
  if (report.schemaIssues.length === 0) {
    lines.push("  ✓ All tool schemas passed validation.");
  } else {
    lines.push("");
    lines.push(`  Schema Issues (${report.schemaIssues.length}):`);
    for (const i of report.schemaIssues) {
      lines.push(`  [${i.severity.toUpperCase().padEnd(6)}] ${i.rule} (${i.tool}) — ${i.message}`);
    }
  }
  return lines.join("\n");
}

export function renderMarkdown(report: BenchReport): string {
  const lines = [
    `### ⚡ mcpbench Report — **${report.score}/100 (Grade ${report.grade})**`,
    "",
    `| Metric | Value |`,
    `| :--- | ---: |`,
    `| **Command** | \`${report.command}\` |`,
    `| **Initialize** | ${report.initializeMs}ms |`,
    `| **Tools / Schema Tokens** | ${report.toolsCount} / ~${report.estimatedSchemaTokens.toLocaleString()} tok |`,
    `| **tools/list P50 / P95 / P99** | ${report.toolsListLatency.p50Ms} / ${report.toolsListLatency.p95Ms} / ${report.toolsListLatency.p99Ms}ms |`,
    `| **Fuzz Error Handling** | ${report.fuzzInvalidMethodHandled ? "✅ PASS" : "❌ FAIL"} |`,
  ];
  if (report.toolCallBench) {
    lines.push(
      `| **tools/call \`${report.toolCallBench.toolName}\`** | P50 ${report.toolCallBench.latency.p50Ms}ms · P95 ${report.toolCallBench.latency.p95Ms}ms · ${report.toolCallBench.errors} err |`
    );
  }
  if (report.concurrencyBurst) {
    lines.push(
      `| **Concurrency Burst (${report.concurrencyBurst.concurrency}x)** | ${report.concurrencyBurst.succeeded}/${report.concurrencyBurst.concurrency} in ${report.concurrencyBurst.totalWallMs}ms |`
    );
  }
  if (report.schemaIssues.length > 0) {
    lines.push("", "| Severity | Rule | Tool | Issue |", "| :---: | :--- | :--- | :--- |");
    for (const i of report.schemaIssues) {
      lines.push(`| \`${i.severity.toUpperCase()}\` | \`${i.rule}\` | \`${i.tool}\` | ${i.message} |`);
    }
  }
  return lines.join("\n");
}
