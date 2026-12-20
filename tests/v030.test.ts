import { describe, expect, it } from "vitest";
import { buildDemoReport, renderMarkdown } from "../src/bench.js";

describe("mcpbench v0.3.0 Markdown report", () => {
  it("renders a GitHub PR Markdown benchmark summary table", () => {
    const md = renderMarkdown(buildDemoReport());
    expect(md).toContain("### ⚡ mcpbench Report");
    expect(md).toContain("tools/list P50 / P95 / P99");
    expect(md).toContain("Fuzz Error Handling");
  });
});
