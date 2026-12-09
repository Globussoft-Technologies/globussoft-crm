import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const leadsSource = readFileSync(resolve(process.cwd(), "src/pages/Leads.jsx"), "utf8");
const leadsCss = readFileSync(resolve(process.cwd(), "src/pages/Leads.css"), "utf8");

describe("Generic CRM Customize fields responsiveness", () => {
  it("uses Generic-only layout hooks for the viewport, list, and actions", () => {
    const pickerSource = leadsSource.slice(
      leadsSource.indexOf("function CreateLeadFieldsPicker"),
      leadsSource.indexOf("function normalizeLeadFieldIdentity"),
    );

    expect(pickerSource).toContain('className="create-lead-fields-picker-backdrop--generic"');
    expect(pickerSource).toContain('className="create-lead-fields-picker--generic"');
    expect(pickerSource).toContain('className="create-lead-fields-picker__list"');
    expect(pickerSource).toContain('className="create-lead-fields-picker__footer"');
    expect(pickerSource).toContain('className="create-lead-fields-picker__bulk-actions"');
    expect(pickerSource).toContain('className="create-lead-fields-picker__submit-actions"');
  });

  it("uses a Generic-only viewport sheet for the tag editor on constrained screens", () => {
    expect(leadsSource).toContain("genericCrm = false");
    expect(leadsSource).toContain("genericCrm={isGeneric}");
    expect(leadsSource).toContain('lead-tags-popover--generic');
    expect(leadsCss).toMatch(
      /@media\s*\(max-width:\s*640px\)[\s\S]*?\.lead-tags-popover--generic\s*\{[^}]*width:\s*min\(320px,\s*calc\(100vw - 1rem\)\)\s*!important[^}]*max-height:\s*calc\(100dvh - 1rem\)\s*!important/s,
    );
    expect(leadsCss).toMatch(
      /@media\s*\(max-height:\s*700px\)[\s\S]*?\.lead-tags-popover--generic\s*\{[^}]*max-height:\s*calc\(100dvh - 1rem\)\s*!important[^}]*overflow-y:\s*auto\s*!important/s,
    );
    expect(leadsCss).toMatch(
      /\.lead-tags-popover--generic\s+\.lead-tags-search-row\s+\.input-field\s*\{[^}]*min-height:\s*2rem[^}]*font-size:\s*0\.76rem/s,
    );
    expect(leadsCss).toMatch(
      /\.lead-tags-popover--generic\s+\.lead-tags-input-row\s+\.input-field\s*\{[^}]*min-height:\s*2rem[^}]*font-size:\s*0\.76rem/s,
    );
    expect(leadsCss).toMatch(
      /\.lead-tags-popover--generic\s+\.lead-tags-color-picker\s*,[\s\S]*?\.lead-tags-popover--generic\s+\.lead-tags-add-button\s*\{[^}]*width:\s*2rem[^}]*height:\s*2rem/s,
    );
  });

  it("keeps the Generic tag editor compact on large screens", () => {
    expect(leadsSource).toContain("const preferredWidth = genericCrm ? 320 : 360");
    expect(leadsCss).toMatch(
      /\.lead-tags-popover--generic\s*\{[^}]*width:\s*min\(320px,\s*calc\(100vw - 1rem\)\)\s*!important/s,
    );
    expect(leadsCss).toMatch(
      /\.lead-tags-popover--generic\s+\.lead-tags-mode-button\s*\{[^}]*min-height:\s*1\.875rem[^}]*font-size:\s*0\.72rem/s,
    );
    expect(leadsCss).toMatch(
      /\.lead-tags-popover--generic\s+\.lead-tags-search-row\s+\.input-field\s*\{[^}]*min-height:\s*2rem[^}]*font-size:\s*0\.76rem/s,
    );
  });

  it("fits narrow and short screens without moving scrolling to the page", () => {
    expect(leadsCss).toMatch(
      /@media\s*\(max-width:\s*640px\)[\s\S]*?\.create-lead-fields-picker-backdrop--generic\s*\{[^}]*padding:\s*0\.5rem\s*!important/s,
    );
    expect(leadsCss).toMatch(
      /@media\s*\(max-width:\s*640px\)[\s\S]*?\.create-lead-fields-picker--generic\s*\{[^}]*width:\s*100%\s*!important[^}]*max-height:\s*calc\(100dvh - 1rem\)\s*!important/s,
    );
    expect(leadsCss).toMatch(
      /@media\s*\(max-width:\s*640px\)[\s\S]*?\.create-lead-fields-picker__footer\s*\{[^}]*flex-direction:\s*column[^}]*align-items:\s*stretch/s,
    );
    expect(leadsCss).toMatch(
      /@media\s*\(max-height:\s*700px\)[\s\S]*?\.create-lead-fields-picker--generic\s*\{[^}]*max-height:\s*calc\(100dvh - 1rem\)\s*!important/s,
    );
    expect(leadsCss).toMatch(
      /\.create-lead-fields-picker__list\s*\{[^}]*min-height:\s*0[^}]*overflow-y:\s*auto[^}]*overscroll-behavior:\s*contain/s,
    );
  });

  it("keeps the Generic Customize fields dialog readable across desktop and laptop breakpoints", () => {
    expect(leadsCss).toMatch(
      /@media\s*\(min-width:\s*641px\)[\s\S]*?\.create-lead-fields-picker--generic\s*\{[^}]*width:\s*min\(560px,\s*calc\(100vw - 2rem\)\)\s*!important[^}]*max-height:\s*min\(620px,\s*calc\(100dvh - 2rem\)\)\s*!important/s,
    );
    expect(leadsCss).toMatch(
      /@media\s*\(min-width:\s*641px\)\s*and\s*\(max-width:\s*1100px\)[\s\S]*?\.create-lead-fields-picker--generic\s*\{[^}]*width:\s*min\(560px,\s*calc\(100vw - 2rem\)\)\s*!important/s,
    );
  });

  it("uses readable desktop type and switches to the compact scale at the laptop breakpoint", () => {
    expect(leadsCss).toMatch(
      /\.create-lead-fields-picker--generic\s*\{[^}]*font-size:\s*0\.9rem/s,
    );
    expect(leadsCss).toMatch(
      /\.create-lead-fields-picker--generic\s+\.create-lead-fields-picker__search\s+\.input-field\s*\{[^}]*min-height:\s*2\.125rem[^}]*font-size:\s*0\.85rem/s,
    );
    expect(leadsCss).toMatch(
      /\.create-lead-fields-picker--generic\s+\.create-lead-fields-picker__row\s*\{[^}]*font-size:\s*0\.85rem/s,
    );
    expect(leadsCss).toMatch(
      /\.create-lead-fields-picker--generic\s+\.btn-(?:primary|secondary)\s*\{[^}]*min-height:\s*2rem[^}]*font-size:\s*0\.8rem/s,
    );
    expect(leadsCss).toMatch(
      /\.create-lead-fields-picker--generic\s+\.create-lead-fields-picker__row\s*\{[^}]*padding:\s*0\.4rem\s+0\.15rem\s*!important/s,
    );
    expect(leadsCss).toMatch(
      /@media\s*\(min-width:\s*641px\)\s*and\s*\(max-width:\s*1100px\)[\s\S]*?\.create-lead-fields-picker__row\s+label,[\s\S]*?font-size:\s*0\.8rem\s*!important/s,
    );
  });

  it("keeps the Generic Create Lead modal stationary on hover", () => {
    expect(leadsCss).toMatch(
      /\.create-lead-modal--generic\.card\s*,\s*\.create-lead-modal--generic\.card:hover\s*\{[^}]*transform:\s*none\s*!important[^}]*transition:\s*none\s*!important/s,
    );
    expect(leadsCss).toMatch(
      /\.create-lead-modal--generic\.card::before\s*,\s*\.create-lead-modal--generic\.card:hover::before\s*\{[^}]*display:\s*none\s*!important[^}]*content:\s*none\s*!important/s,
    );
  });
});
