import { benchmarkStdioMcpServer, buildDemoReport, renderTerminal } from "./bench.js";

function argVal(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    console.log(`mcpbench v0.1.0 — Local stdio MCP server latency profiler, schema validator & fuzzer

Usage:
  mcpbench --cmd "<command arg1 arg2>" [--iterations 10] [--json] [--min-score 80]
  mcpbench --demo [--json]`);
    return;
  }

  const isDemo = args.includes("--demo");
  const isJson = args.includes("--json");
  const cmdStr = argVal(args, "--cmd");
  const iterRaw = argVal(args, "--iterations") ?? argVal(args, "-n");
  const iterations = iterRaw && Number.isFinite(Number(iterRaw)) ? Number(iterRaw) : 5;
  const minScoreRaw = argVal(args, "--min-score");

  if (!isDemo && !cmdStr) {
    console.error('Error: provide --cmd "<mcp server command>" or --demo');
    process.exitCode = 2;
    return;
  }

  const report = isDemo
    ? buildDemoReport()
    : await (() => {
        const parts = cmdStr!.trim().split(/\s+/);
        return benchmarkStdioMcpServer(parts[0], parts.slice(1), { iterations });
      })();

  console.log(isJson ? JSON.stringify(report, null, 2) : renderTerminal(report));

  if (!isDemo && minScoreRaw && Number.isFinite(Number(minScoreRaw)) && report.score < Number(minScoreRaw)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 2;
});
