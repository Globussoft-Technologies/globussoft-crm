import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const root = postcss.parse(readFileSync(resolve(process.cwd(), "src/index.css"), "utf8"));

function normalized(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function declarationsFor(selector) {
  const wanted = normalized(selector);
  let match;
  root.walkRules((rule) => {
    if (normalized(rule.selector) !== wanted) return;
    match = Object.fromEntries(rule.nodes
      .filter((node) => node.type === "decl")
      .map((node) => [node.prop, `${node.value}${node.important ? " !important" : ""}`]));
  });
  return match;
}

describe("Generic CRM Inbox modal layout", () => {
  it("keeps modal headers and footers outside the scrolling form body", () => {
    expect(declarationsFor(".inbox-modal--generic")).toMatchObject({
      display: "flex",
      "flex-direction": "column",
      overflow: "hidden !important",
    });
    expect(declarationsFor(".inbox-modal--generic > .inbox-modal__header"))
      .toMatchObject({ flex: "0 0 auto" });
    expect(declarationsFor(".inbox-modal--generic .inbox-modal__form"))
      .toMatchObject({ flex: "1 1 auto", "min-height": "0", overflow: "hidden" });
    expect(declarationsFor(".inbox-modal--generic .inbox-modal__body"))
      .toMatchObject({ flex: "1 1 auto", "min-height": "0", "overflow-y": "auto" });
    expect(declarationsFor(".inbox-modal--generic .inbox-modal__footer"))
      .toMatchObject({ flex: "0 0 auto" });
  });
});
