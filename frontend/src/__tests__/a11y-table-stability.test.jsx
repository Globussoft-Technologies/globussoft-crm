/**
 * a11y-table-stability.test.jsx — pinning #632 (icon-only buttons need
 * aria-label) + #633 (table column widths must not jump on row hover).
 *
 * #632 — Screen readers announce icon-only buttons as just "button" with no
 * action context. The sweep added aria-label to row-action buttons (delete,
 * edit), modal close-X buttons, and node-reorder controls across canonical
 * pages. This spec asserts a representative subset of those buttons RENDER
 * with non-empty aria-label, by static-grepping the JSX source — vitest's
 * jsdom can't reliably mount these pages without booting the full data
 * fetcher, so a source-level grep is the deterministic regression pin.
 *
 * #633 — Tables that aren't pinned with table-layout=fixed reflow column
 * widths every time a row hover-state adds inline content (icons revealed,
 * font-weight bumped, padding bumped). The sweep added a `.stable-table`
 * utility class to index.css that pins tableLayout=fixed AND explicitly
 * INHERITS padding/border-width/font-weight on hover (the inherit values
 * stop the row from reflowing on cursor-over). This spec reads index.css
 * directly and asserts the rule is present + the dangerous declarations
 * are absent.
 *
 * Why source-level grep instead of DOM measurement:
 *   - vitest.config.js sets `css: false`, so no real CSS is applied in the
 *     jsdom render — getComputedStyle would return empty strings.
 *   - The contract being pinned is "the CSS rule exists and doesn't
 *     introduce reflow-causing properties on :hover" — that's a static
 *     property of the file, verifiable without a layout engine.
 *   - For the aria-label sweep, mounting the canonical pages requires
 *     mocking AuthContext + fetchApi + 5+ data shapes per page. A source
 *     grep is a strict superset assertion at zero setup cost.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, "..");

function readSrc(...rel) {
  return readFileSync(path.join(SRC_ROOT, ...rel), "utf8");
}

// ── #632 — aria-label on icon-only buttons ──────────────────────────────────
// Each row pins a specific button site that was bare pre-fix. Deliberately
// over-sampled (10 sites) so a future refactor that drops aria-label on any
// of them flips this test red rather than silently regressing screen-reader
// announcement.
const ICON_BUTTON_SITES = [
  // Contacts — row delete + 2 modal close-X
  {
    file: ["pages", "Contacts.jsx"],
    substr: "aria-label={`Delete contact ${contact.name",
  },
  {
    file: ["pages", "Contacts.jsx"],
    substr: 'aria-label="Close import dialog"',
  },
  {
    file: ["pages", "Contacts.jsx"],
    substr: 'aria-label="Close duplicates dialog"',
  },
  // Pipeline — kanban card icons + modal close
  {
    file: ["pages", "Pipeline.jsx"],
    substr: "aria-label={`Generate deal score for",
  },
  {
    file: ["pages", "Pipeline.jsx"],
    substr: "aria-label={`Delete deal ${displayName}`}",
  },
  {
    file: ["pages", "Pipeline.jsx"],
    substr: 'aria-label="Close"',
  },
  // Invoices — payment modal X
  {
    file: ["pages", "Invoices.jsx"],
    substr: 'aria-label="Close payment dialog"',
  },
  // AbTests — both modal close-X
  {
    file: ["pages", "AbTests.jsx"],
    substr: 'aria-label="Close create A/B test dialog"',
  },
  {
    file: ["pages", "AbTests.jsx"],
    substr: 'aria-label="Close A/B test details"',
  },
  // Currencies — add-currency modal X
  {
    file: ["pages", "Currencies.jsx"],
    substr: 'aria-label="Close add currency dialog"',
  },
  // Territories — territory modal X
  {
    file: ["pages", "Territories.jsx"],
    substr: 'aria-label="Close territory dialog"',
  },
  // LeadRouting — routing rule modal X
  {
    file: ["pages", "LeadRouting.jsx"],
    substr: 'aria-label="Close routing rule dialog"',
  },
  // Chatbots — node-reorder controls (move up/down/remove)
  {
    file: ["pages", "Chatbots.jsx"],
    substr: "aria-label={`Move node ${idx + 1} up`}",
  },
  {
    file: ["pages", "Chatbots.jsx"],
    substr: "aria-label={`Move node ${idx + 1} down`}",
  },
  {
    file: ["pages", "Chatbots.jsx"],
    substr: "aria-label={`Remove node ${idx + 1}`}",
  },
  // CustomReports — filter remove + save modal close
  {
    file: ["pages", "CustomReports.jsx"],
    substr: "aria-label={`Remove filter ${i + 1}`}",
  },
  {
    file: ["pages", "CustomReports.jsx"],
    substr: 'aria-label="Close save report dialog"',
  },
  // Dashboards — widget-remove + generic modal close
  { file: ["pages", "Dashboards.jsx"], substr: 'aria-label="Remove widget"' },
  {
    file: ["pages", "Dashboards.jsx"],
    substr: "aria-label={`Close ${title} dialog`}",
  },
  // wellness/Services — service edit + deactivate. The 815a8783 refactor split
  // Services.jsx into services/*.jsx subcomponents; the per-row edit/deactivate
  // buttons (and their aria-labels) now live in services/ServiceCard.jsx.
  {
    file: ["pages", "wellness", "services", "ServiceCard.jsx"],
    substr: "aria-label={`Edit service ${service.name}`}",
  },
  {
    file: ["pages", "wellness", "services", "ServiceCard.jsx"],
    substr: "aria-label={`Deactivate service ${service.name}`}",
  },
  // #632 follow-up — Surveys + Loyalty (skipped from original sweep due to
  // peer-agent file contention; closed by the wave1-a-aria-632 dispatch).
  // Surveys — send-survey modal X, list-card delete X (per-survey context),
  // create-survey modal X.
  {
    file: ["pages", "Surveys.jsx"],
    substr: 'aria-label="Close send survey dialog"',
  },
  {
    file: ["pages", "Surveys.jsx"],
    substr: "aria-label={`Delete survey ${s.name}`}",
  },
  {
    file: ["pages", "Surveys.jsx"],
    substr: 'aria-label="Close create survey dialog"',
  },
  // wellness/Loyalty — patient-search submit (icon-only Search button).
  {
    file: ["pages", "wellness", "Loyalty.jsx"],
    substr: 'aria-label="Search patients"',
  },
];

describe("#632 — icon-only buttons have aria-label", () => {
  for (const { file, substr } of ICON_BUTTON_SITES) {
    it(`${file.join("/")} — ${substr.slice(0, 60)}…`, () => {
      const src = readSrc(...file);
      expect(src).toContain(substr);
    });
  }

  it('aria-label values are non-empty (no aria-label="" stubs)', () => {
    // Sweep across pages/ for empty-string aria-labels that would defeat
    // screen-reader exposure entirely. Empty aria-label is treated as no
    // accessible name by NVDA/JAWS — this catches the regression where
    // someone added aria-label='' to silence a lint rule.
    for (const { file } of ICON_BUTTON_SITES) {
      const src = readSrc(...file);
      // Match aria-label="" or aria-label={''} or aria-label={``}
      expect(src).not.toMatch(
        /aria-label=(?:""|'\s*'|\{\s*['"`]\s*['"`]\s*\})/,
      );
    }
  });
});

// ── #633 — table-layout fixed + hover-stability CSS rule ────────────────────
describe("#633 — .stable-table CSS contract", () => {
  const css = readSrc("index.css");

  it("declares the .stable-table utility with table-layout: fixed", () => {
    // Use a regex that tolerates whitespace + any property order.
    expect(css).toMatch(/table\.stable-table\s*\{[^}]*table-layout:\s*fixed/);
  });

  it("hover state changes background-color but NOT padding/border-width/font-weight", () => {
    // Extract every rule whose selector contains `.stable-table` AND `:hover`,
    // then assert each rule body uses only safe properties (background,
    // background-color, color, box-shadow, transition) — never the
    // reflow-causing trio.
    const HOVER_RULE_RE = /(table\.stable-table[^{]*:hover[^{]*)\{([^}]*)\}/g;
    const rules = [...css.matchAll(HOVER_RULE_RE)];
    expect(rules.length).toBeGreaterThan(0);

    // For each forbidden property, build a regex that captures the
    // declaration's value and verifies it equals `inherit` (the only
    // safe non-omitted value — anything else reflows the row on hover).
    // Single-line `\s` excludes newlines so we don't accidentally span
    // multiple declarations.
    const FORBIDDEN_HOVER_DECLS = [
      /(?<![\w-])padding[ \t]*:[ \t]*([^;\r\n]+)/g,
      /(?<![\w-])border(?:-(?:top|bottom|left|right))?-width[ \t]*:[ \t]*([^;\r\n]+)/g,
      /(?<![\w-])font-weight[ \t]*:[ \t]*([^;\r\n]+)/g,
      /(?<![\w-])font-size[ \t]*:[ \t]*([^;\r\n]+)/g,
    ];

    for (const [, selector, body] of rules) {
      // Strip CSS comments so the "padding / border-width" mention in the
      // hover-rule's explanatory comment doesn't trip the regex.
      const noComments = body.replace(/\/\*[\s\S]*?\*\//g, "");
      for (const forbidden of FORBIDDEN_HOVER_DECLS) {
        for (const m of noComments.matchAll(forbidden)) {
          const value = m[1].trim();
          expect(
            value,
            `selector "${selector.trim()}" sets ${m[0].split(":")[0].trim()} to "${value}" — must be omitted or "inherit" (reflow-causing on hover)`,
          ).toBe("inherit");
        }
      }
    }
  });

  it("hover transition list excludes width/padding (transition only background/color/shadow)", () => {
    // The transition declaration on .stable-table tbody tr must enumerate
    // properties that don't reflow. A future edit to "transition: all" would
    // re-introduce smooth-but-reflowing animation on hover; pin it out.
    const TR_RULE_RE = /table\.stable-table\s+tbody\s+tr\s*\{([^}]*)\}/;
    const m = css.match(TR_RULE_RE);
    expect(m).not.toBeNull();
    const body = m[1];
    expect(body).toMatch(/transition:[^;]*background-color/);
    expect(body).not.toMatch(/transition:\s*all\b/);
    // padding/border-width/font-weight are not in the transition list
    expect(body).not.toMatch(/transition:[^;]*\bpadding\b/);
    expect(body).not.toMatch(/transition:[^;]*\bborder-width\b/);
    expect(body).not.toMatch(/transition:[^;]*\bfont-weight\b/);
  });
});

describe("Leads split-table surface contract", () => {
  const css = readSrc("index.css");

  it("keeps one modest outer inset only on the Generic CRM Leads page", () => {
    const baseline = document.createElement("style");
    baseline.textContent = ".app-main > main.generic-page-content { padding: 32px; }";
    document.head.appendChild(baseline);
    const style = document.createElement("style");
    // The page roots in this fixture have no <style> siblings. Use the equivalent selector
    // here because jsdom misapplies the filtered :nth-child rule to the main pane.
    style.textContent = css.replace(
      ".app-main > main.generic-page-content > :nth-child(1 of :not(style))",
      ".app-main > main.generic-page-content > :first-child",
    );
    document.head.appendChild(style);
    document.body.dataset.vertical = "generic";
    const fixture = document.createElement("div");
    fixture.innerHTML = `
      <div class="app-main">
        <main class="generic-page-content">
          <div class="leads-page-root leads-page-root--generic"></div>
        </main>
        <main class="generic-page-content">
          <div></div>
        </main>
        <main class="wellness-page-content" style="padding: 32px">
          <div class="leads-page-root leads-page-root--wellness" style="padding: 2rem"></div>
        </main>
      </div>
    `;
    document.body.appendChild(fixture);

    try {
      const [genericMain, otherGenericMain, wellnessMain] = fixture.querySelectorAll("main");
      const genericRoot = genericMain.querySelector(".leads-page-root--generic");
      const wellnessRoot = wellnessMain.querySelector(".leads-page-root--wellness");

      expect(getComputedStyle(genericMain).padding).toBe("1rem");
      expect(getComputedStyle(genericMain).overflowY).toBe("hidden");
      expect(getComputedStyle(genericRoot).padding).toBe("0px");
      expect(getComputedStyle(otherGenericMain).padding).toBe("32px");

      document.body.dataset.vertical = "wellness";
      expect(getComputedStyle(genericMain).padding).toBe("32px");
      expect(getComputedStyle(wellnessMain).padding).toBe("32px");
      expect(getComputedStyle(wellnessRoot).padding).toBe("2rem");
    } finally {
      document.body.removeAttribute("data-vertical");
      fixture.remove();
      style.remove();
      baseline.remove();
    }
  }, 20000); // CSS style recalculation can exceed the default timeout in full CI shards.

  it("keeps large-screen density across the Generic CRM 150% desktop range", () => {
    expect(css).toMatch(
      /@media\s*\(min-width:\s*900px\)\s*and\s*\(max-width:\s*1599px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.leads-page-root--generic\s*\{[^}]*--list-title-size:\s*1\.5rem\s*!important[^}]*--list-text-size:\s*0\.875rem\s*!important[^}]*zoom:\s*0\.85[^}]*width:\s*100%/s,
    );
    expect(css).toMatch(
      /@media\s*\(min-width:\s*900px\)\s*and\s*\(max-width:\s*1599px\)[\s\S]*?\.leads-page-root--generic\s+\.leads-split-table--no-topbar:not\(\.leads-split-table--compact-count\)\s*\{[^}]*height:\s*calc\(117\.6471dvh - 19rem\)\s*!important[^}]*max-height:\s*none\s*!important/s,
    );
    expect(css).toMatch(
      /@media\s*\(min-width:\s*900px\)\s*and\s*\(max-width:\s*1599px\)[\s\S]*?\.leads-page-root--generic\s+\.leads-toolbar-shell\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+max-content/s,
    );
    expect(css).toMatch(
      /@media\s*\(min-width:\s*900px\)\s*and\s*\(max-width:\s*1599px\)[\s\S]*?\.leads-page-root--generic\s+\.leads-actions-toolbar\s*\{[^}]*flex-wrap:\s*wrap\s*!important[^}]*justify-content:\s*flex-end/s,
    );
  });

  it("keeps the Generic CRM horizontal scrollbar attached to the records viewport", () => {
    expect(css).toMatch(
      /\.leads-page-root--generic\s+\.leads-table-scroll-pane\s+\.top-scroll-sync__sticky-bottom\s*\{[^}]*position:\s*sticky\s*!important[^}]*bottom:\s*0\s*!important[^}]*overflow-x:\s*scroll\s*!important/s,
    );
  });

  it("uses the card surface token instead of the page background token", () => {
    expect(css).toMatch(/\.leads-split-table\s*\{[^}]*background:\s*var\(--surface-color\)/s);
    expect(css).toMatch(/\.leads-split-table\s*\{[^}]*max-height:\s*calc\(100vh - 24rem\)/s);
    expect(css).toMatch(/\.leads-split-table\s*\{[^}]*overflow-y:\s*auto/s);
    expect(css).toMatch(/\.leads-table-frozen-pane\s*\{[^}]*background:\s*var\(--surface-color\)/s);
    expect(css).toMatch(/\.leads-table-frozen-spacer\s*\{[^}]*background:\s*var\(--surface-color\)/s);
    expect(css).toMatch(/\.leads-table-scroll-pane\s*\{[^}]*overflow:\s*visible/s);
    expect(css).toMatch(/table\.leads-table thead th\s*\{[^}]*position:\s*sticky/s);
    expect(css).toMatch(/table\.leads-table thead th\s*\{[^}]*top:\s*16px/s);
    expect(css).toMatch(/table\.leads-table\s*\{[^}]*background-color:\s*var\(--surface-color\)/s);
    expect(css).toMatch(/table\.leads-table\s+th,\s*table\.leads-table\s+td\s*\{[^}]*background-color:\s*var\(--surface-color\)/s);
  });

  it("bounds only the Generic CRM records viewport and keeps its column headers fixed", () => {
    expect(css).toMatch(
      /\.leads-page-root--generic\s+\.leads-split-table--no-topbar\s*\{[^}]*height:\s*calc\(100dvh - 19rem\)[^}]*max-height:\s*none\s*!important[^}]*overflow-y:\s*auto\s*!important/s,
    );
    expect(css).toMatch(
      /\.leads-page-root--generic\s+\.leads-table-frozen-pane\s+table\.leads-table\s+thead,\s*\.leads-page-root--generic\s+\.leads-table-scroll-pane\s+table\.leads-table\s+thead\s*\{[^}]*position:\s*sticky[^}]*top:\s*0/s,
    );
    expect(css).toMatch(
      /@media\s*\(max-width:\s*899px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.leads-page-root--generic\s+\.leads-split-table--no-topbar:not\(\.leads-split-table--compact-count\)\s*\{[^}]*height:\s*clamp\(300px,\s*calc\(100dvh - 19rem\),\s*640px\)\s*!important[^}]*overflow-y:\s*auto\s*!important/s,
    );
    expect(css).toMatch(
      /\.leads-page-root--generic\s+\.leads-split-table--compact-count\s*\{[^}]*height:\s*auto[^}]*min-height:\s*0[^}]*max-height:\s*calc\(100dvh - 19rem\)\s*!important[^}]*overflow-y:\s*auto\s*!important/s,
    );
  });

  it("keeps Overall status actions visible in compact density", () => {
    expect(css).toMatch(
      /\.leads-page-root--generic\s+\.leads-split-table--density-compact\s+\.generic-overall-status-cell\s*\{[^}]*overflow:\s*visible\s*!important/s,
    );
    expect(css).toMatch(
      /\.leads-page-root--generic\s+\.leads-split-table--density-compact\s+\.generic-overall-status-content\s*\{[^}]*display:\s*grid[^}]*grid-template-areas:\s*"status action"[^}]*overflow:\s*visible/s,
    );
    expect(css).toMatch(
      /\.leads-page-root--generic\s+\.leads-split-table--density-compact\s+\.generic-overall-status-action\s*\{[^}]*grid-area:\s*action/s,
    );
  });

  it("does not clip Generic CRM Leads toolbar button highlights", () => {
    expect(css).toMatch(
      /\.leads-page-root--generic\s+\.leads-actions-toolbar\s+\.btn-secondary,\s*\.leads-page-root--generic\s+\.leads-toolbar-shell\s+\.btn-secondary,\s*\.leads-page-root--generic\s+\.leads-page-header__actions\s+\.leads-transfer-host\s+\.btn-secondary\s*\{[^}]*clip-path:\s*none/s,
    );
  });

  it("allows Generic CRM split rows to stay aligned at every density", () => {
    const compactRowRule = css.match(
      /\.leads-page-root--generic\s+\.leads-split-table--density-compact\s+table\.leads-table\s+tbody\s+tr\s*\{([^}]*)\}/s,
    );
    const comfortableRowRule = css.match(
      /\.leads-page-root--generic\s+\.leads-split-table--density-comfortable\s+table\.leads-table\s+tbody\s+tr\s*\{([^}]*)\}/s,
    );

    expect(compactRowRule).not.toBeNull();
    expect(comfortableRowRule).not.toBeNull();
    expect(compactRowRule[1]).toMatch(/height:\s*40px\s*;/);
    expect(compactRowRule[1]).not.toMatch(/height:\s*40px\s*!important/);
    expect(comfortableRowRule[1]).not.toMatch(/height:[^;]*!important/);
  });
});

describe("Generic CRM Leads filter drawer density contract", () => {
  const css = readSrc("components", "FilterPanel.css");
  const pageCss = readSrc("index.css");
  const columnPicker = readSrc("components", "ColumnPicker.jsx");

  it("keeps the drawer responsive without changing its control typography", () => {
    expect(css).toMatch(
      /\.filter-panel-drawer--freshsales\.filter-panel-generic\s*\{[^}]*width:\s*clamp\(360px,\s*24vw,\s*420px\)\s*!important[^}]*font-size:\s*0\.875rem/s,
    );
    expect(css).toMatch(
      /\.filter-panel-drawer--freshsales\.filter-panel-generic\s+\.filter-panel-header\s+strong\s*\{[^}]*font-size:\s*1rem\s*!important/s,
    );
    expect(css).toMatch(
      /\.filter-panel-drawer--freshsales\.filter-panel-generic\s+\.filter-panel-empty-state-art\s*\{[^}]*width:\s*116px[^}]*height:\s*116px/s,
    );
    expect(css).toMatch(
      /@media\s*\(max-width:\s*600px\)[\s\S]*?\.filter-panel-drawer--freshsales\.filter-panel-generic\s*\{[^}]*width:\s*min\(100vw,\s*420px\)\s*!important/s,
    );
  });

  it("applies the same Generic Leads desktop density compensation to the portal drawer", () => {
    expect(css).toMatch(
      /@media\s*\(min-width:\s*900px\)\s*and\s*\(max-width:\s*1599px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.filter-panel-drawer--freshsales\.filter-panel-generic\s*\{[^}]*zoom:\s*0\.85/s,
    );
  });

  it("marks and bounds the Generic Leads column picker portal", () => {
    expect(columnPicker).toContain(
      'column-picker-popover column-picker-popover--generic-leads',
    );
    expect(pageCss).toMatch(
      /body\[data-vertical="generic"\]\s+\.column-picker-popover--generic-leads\s*\{[^}]*width:\s*min\(320px,\s*calc\(100vw - 1\.5rem\)\)\s*!important[^}]*bottom:\s*0\.75rem\s*!important[^}]*font-size:\s*0\.875rem/s,
    );
    expect(pageCss).toMatch(
      /@media\s*\(min-width:\s*900px\)\s*and\s*\(max-width:\s*1599px\)[\s\S]*?\.column-picker-popover--generic-leads\s*\{[^}]*transform:\s*scale\(0\.85\)[^}]*transform-origin:\s*top right/s,
    );
  });

  it("keeps the Generic Leads import wizard inside every viewport", () => {
    expect(pageCss).toMatch(
      /body\[data-vertical="generic"\]\s+\.generic-import-modal-backdrop\s+\.generic-import-wizard--step-1\s*\{[^}]*width:\s*min\(620px,\s*calc\(100vw - 2rem\)\)\s*!important[^}]*height:\s*min\(540px,\s*calc\(100dvh - 2rem\)\)\s*!important/s,
    );
    expect(pageCss).toMatch(
      /@media\s*\(max-width:\s*600px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.generic-import-modal-backdrop\s*\{[^}]*padding:\s*0\.75rem/s,
    );
    expect(pageCss).toMatch(
      /body\[data-vertical="generic"\][\s\S]*?\.generic-import-wizard\s*\{[^}]*scrollbar-width:\s*none/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-3\s*\{[^}]*overflow:\s*hidden\s*!important/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-3\s+\.generic-import-step-overlay\s*\{[^}]*overflow:\s*hidden\s*!important/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-4\s*\{[^}]*height:\s*min\(900px,\s*calc\(100dvh - 2rem\)\)\s*!important[^}]*padding-bottom:\s*5\.5rem\s*!important[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*overflow:\s*hidden\s*!important/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-4\s+\.generic-import-preview-section\s*\{[^}]*display:\s*flex[^}]*flex:\s*1\s+1\s+220px[^}]*min-height:\s*0/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-4\s+\[data-testid="generic-import-preview-scroll"\]\s*\{[^}]*height:\s*auto\s*!important[^}]*flex:\s*1\s+1\s+auto[^}]*min-height:\s*0[^}]*overflow-x:\s*scroll\s*!important/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-4\s+\.generic-import-actions\s*\{[^}]*position:\s*absolute[^}]*left:\s*clamp\(1rem,\s*2\.5vw,\s*2rem\)[^}]*right:\s*clamp\(1rem,\s*2\.5vw,\s*2rem\)[^}]*bottom:\s*clamp\(1rem,\s*2\.5vw,\s*2rem\)[^}]*z-index:\s*3[^}]*background:\s*var\(--modal-bg,\s*#ffffff\)/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-4\s+\.generic-import-result-section\s*\{[^}]*flex:\s*1\s+1\s+auto[^}]*min-height:\s*0[^}]*overflow:\s*auto/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-4\s+\[data-testid="generic-import-preview-scroll"\]\s+th\s*\{[^}]*white-space:\s*nowrap/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-4\s+\[data-testid="generic-import-preview-scroll"\]\s+td\s*\{[^}]*padding:\s*0\.35rem\s+0\.65rem\s*!important[^}]*white-space:\s*nowrap/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-4\s+\[data-testid="generic-import-preview-scroll"\]\s+tbody\s+tr\s*\{[^}]*height:\s*36px/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-4\s*\{[^}]*font-size:\s*0\.8125rem/s,
    );
    expect(pageCss).toMatch(
      /\.generic-import-wizard--step-4\s+\[data-testid="generic-import-preview-scroll"\]\s+table\s*\{[^}]*width:\s*var\(--generic-import-preview-table-width,\s*max-content\)\s*!important[^}]*min-width:\s*100%[^}]*font-size:\s*0\.8125rem\s*!important/s,
    );
  });

  it("keeps the Generic Leads Add Field modal centered and viewport-bound", () => {
    const leads = readSrc("pages", "Leads.jsx");
    const addFieldModal = leads.slice(
      leads.indexOf("function LeadFieldCreateModal"),
      leads.indexOf("const Leads ="),
    );

    expect(addFieldModal).toContain(
      'className="lead-field-create-backdrop--generic"',
    );
    expect(addFieldModal).toContain(
      'className="lead-field-create-dialog--generic"',
    );
    expect(pageCss).toMatch(
      /body\[data-vertical="generic"\]\s+\.lead-field-create-dialog--generic\s*\{[^}]*width:\s*min\(560px,\s*calc\(100vw - 2rem\)\)\s*!important[^}]*max-height:\s*calc\(100dvh - 2rem\)\s*!important[^}]*overflow-y:\s*auto\s*!important/s,
    );
    expect(pageCss).toMatch(
      /@media\s*\(min-width:\s*900px\)\s*and\s*\(max-width:\s*1599px\)[\s\S]*?\.lead-field-create-dialog--generic\s*\{[^}]*zoom:\s*0\.85/s,
    );
    expect(pageCss).toMatch(
      /@media\s*\(max-width:\s*600px\)[\s\S]*?\.lead-field-create-backdrop--generic\s*\{[^}]*padding:\s*0\.75rem/s,
    );
    expect(pageCss).toMatch(
      /@media\s*\(max-width:\s*600px\)[\s\S]*?\.lead-field-create-dialog--generic\s*\{[^}]*width:\s*100%\s*!important[^}]*max-height:\s*calc\(100dvh - 1\.5rem\)\s*!important/s,
    );
  });
});

describe("#633 — canonical tables adopt .stable-table className", () => {
  // Pin the class onto a representative subset of canonical list pages so
  // a future "tableLayout: auto" regression on any of them is caught.
  const TABLES = [
    {
      file: ["pages", "Contacts.jsx"],
      pattern: /<table\s+className="[^"]*\bstable-table\b[^"]*"/s,
    },
    {
      file: ["pages", "Tickets.jsx"],
      // Tickets keeps its page-specific class alongside the shared utility.
      pattern: /<table\s+className="[^\"]*\bstable-table\b[^\"]*"/s,
    },
    {
      file: ["pages", "Invoices.jsx"],
      // Invoices.jsx adds a page-specific class alongside stable-table.
      pattern: /<table\s+className="[^"]*\bstable-table\b[^"]*"/s,
    },
    {
      file: ["pages", "Currencies.jsx"],
      pattern: /<table\s+className="[^"]*\bstable-table\b[^"]*"/s,
    },
    {
      file: ["pages", "Territories.jsx"],
      pattern: /<table\s+className="stable-table"/,
    },
    {
      file: ["pages", "wellness", "Patients.jsx"],
      // Patients adds a page-specific class after the shared utility class.
      pattern: /className="[^\"]*\bstable-table\b[^\"]*"/s,
    },
  ];
  for (const { file, pattern } of TABLES) {
    it(`${file.join("/")} adopts stable-table`, () => {
      const src = readSrc(...file);
      expect(src).toMatch(pattern);
    });
  }
});
