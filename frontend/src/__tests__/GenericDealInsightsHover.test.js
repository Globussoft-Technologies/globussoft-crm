import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const css = postcss.parse(readFileSync(resolve(process.cwd(), "src/index.css"), "utf8"));
const source = readFileSync(resolve(process.cwd(), "src/pages/DealInsights.jsx"), "utf8");

function normalized(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function declarationsFor(selector) {
  const wanted = normalized(selector);
  let match;
  css.walkRules((rule) => {
    if (normalized(rule.selector) !== wanted) return;
    match = Object.fromEntries(rule.nodes
      .filter((node) => node.type === "decl")
      .map((node) => [node.prop, `${node.value}${node.important ? " !important" : ""}`]));
  });
  return match;
}

describe("Generic CRM Deal Insights hover", () => {
  it("keeps insight group cards stationary without the shared shimmer", () => {
    expect(source).toContain('className="card deal-insights-group-card"');
    expect(declarationsFor('body[data-vertical="generic"] .deal-insights-group-card.card:hover'))
      .toMatchObject({ transform: "none", "border-color": "var(--border-color)" });
    expect(declarationsFor('body[data-vertical="generic"] .deal-insights-group-card.card:hover::before'))
      .toMatchObject({ display: "none", content: "none" });
  });

  it("keeps the controls fixed while only the insight results scroll", () => {
    expect(source).toContain('className="deal-insights-fixed-header"');
    expect(source).toContain('className="deal-insights-scroll-region"');
    expect(declarationsFor('body[data-vertical="generic"] .deal-insights-page'))
      .toMatchObject({ display: "flex", "flex-direction": "column", overflow: "hidden" });
    expect(declarationsFor('body[data-vertical="generic"] .deal-insights-fixed-header'))
      .toMatchObject({ flex: "0 0 auto" });
    expect(declarationsFor('body[data-vertical="generic"] .deal-insights-scroll-region'))
      .toMatchObject({ flex: "1 1 auto", "min-height": "0", "overflow-y": "auto" });
  });
});
