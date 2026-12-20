import fs from "node:fs";
import path from "node:path";
import { benchmarkStdioMcpServer, buildDemoReport, renderHtmlReport, renderMarkdown, renderTerminal } from "./bench.js";

function argVal(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    console.log(`mcpbench v0.3.0 — Local stdio MCP server latency profiler, schema validator & fuzzer

Usage:
  mcpbench --cmd "<command arg1 arg2>" [--iterations 10] [--concurrency 4]
           [--call <toolName> --args '{"k":"v"}'] [--format table|markdown|json|html] [--out <file>] [--min-score 80]
  mcpbench --demo [--format table|markdown|json|html] [--out bench.html]`);
    return;
  }

  const isDemo = args.includes("--demo");
  const format = (
    argVal(args, "--format") ??
    (args.includes("--json") ? "json" : args.includes("--html") ? "html" : args.includes("--markdown") ? "markdown" : "table")
  ).toLowerCase();
  const outPath = argVal(args, "--out") ?? argVal(args, "--output");
  const cmdStr = argVal(args, "--cmd");
  const callTool = argVal(args, "--call");
  const callArgsRaw = argVal(args, "--args");
  const callArgs = callArgsRaw ? (JSON.parse(callArgsRaw) as Record<string, unknown>) : undefined;
  const iterRaw = argVal(args, "--iterations") ?? argVal(args, "-n");
  const iterations = iterRaw && Number.isFinite(Number(iterRaw)) ? Number(iterRaw) : 5;
  const concRaw = argVal(args, "--concurrency") ?? argVal(args, "-c");
  const concurrency = concRaw && Number.isFinite(Number(concRaw)) ? Number(concRaw) : undefined;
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
        return benchmarkStdioMcpServer(parts[0], parts.slice(1), { iterations, callTool, callArgs, concurrency });
      })();

  const rendered =
    format === "html"
      ? renderHtmlReport(report)
      : format === "json"
        ? JSON.stringify(report, null, 2)
        : format === "markdown"
          ? renderMarkdown(report)
          : renderTerminal(report);

  if (outPath) {
    const dest = path.resolve(outPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, rendered + "\n", "utf8");
    console.log(`Wrote ${format} benchmark report to ${outPath}`);
  } else {
    console.log(rendered);
  }

  if (!isDemo && minScoreRaw && Number.isFinite(Number(minScoreRaw)) && report.score < Number(minScoreRaw)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 2;
});
