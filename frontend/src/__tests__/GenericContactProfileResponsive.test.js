import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const profileCss = readFileSync(resolve(process.cwd(), "src/components/contact/ContactProfile.css"), "utf8");
const detailsCss = readFileSync(resolve(process.cwd(), "src/components/contact/ContactDetailsDrawer.css"), "utf8");

describe("Generic CRM contact profile responsiveness", () => {
  it("reflows the identity header before laptop and zoomed layouts clip", () => {
    expect(profileCss).toMatch(
      /@container\s*\(max-width:\s*980px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cp-header\s*\{[^}]*grid-template-columns:\s*64px\s+minmax\(0,\s*1fr\)/s,
    );
    expect(profileCss).toMatch(
      /@container\s*\(max-width:\s*980px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cp-header-right\s*\{[^}]*flex-wrap:\s*wrap/s,
    );
  });

  it("turns the Generic section rail into scrollable labeled tabs on narrow screens", () => {
    expect(profileCss).toMatch(
      /@container\s*\(max-width:\s*768px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cp-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)[^}]*grid-template-rows:\s*auto\s+minmax\(0,\s*1fr\)/s,
    );
    expect(profileCss).toMatch(
      /@container\s*\(max-width:\s*768px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cp-side\s*\{[^}]*overflow-x:\s*auto/s,
    );
    expect(profileCss).toMatch(
      /@container\s*\(max-width:\s*768px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cp-nav-label\s*\{[^}]*position:\s*static[^}]*width:\s*auto/s,
    );
  });

  it("keeps mobile actions and tab content inside the profile viewport", () => {
    expect(profileCss).toMatch(
      /@container\s*\(max-width:\s*560px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cp-actions-bar\s*\{[^}]*overflow-x:\s*auto[^}]*flex-wrap:\s*nowrap/s,
    );
    expect(profileCss).toMatch(
      /@container\s*\(max-width:\s*560px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cp-msg\s*\{[^}]*max-width:\s*100%/s,
    );
  });

  it("uses the compact Generic CRM text scale consistently", () => {
    expect(profileCss).toMatch(
      /body\[data-vertical="generic"\]\s+\.cp-profile-fixed--generic\s*\{[^}]*font-size:\s*0\.85rem/s,
    );
    expect(profileCss).toMatch(
      /body\[data-vertical="generic"\]\s+\.cp-profile-fixed--generic\s+\.cp-name\s*\{[^}]*font-size:\s*1\.2rem/s,
    );
    expect(profileCss).toMatch(
      /body\[data-vertical="generic"\]\s+\.cp-profile-fixed--generic\s+\.cp-nav-item\s*\{[^}]*font-size:\s*0\.82rem/s,
    );
    expect(profileCss).toMatch(
      /body\[data-vertical="generic"\]\s+\.cp-profile-fixed--generic\s+\.cp-ov-head\s+h2\s*\{[^}]*font-size:\s*0\.9rem/s,
    );
  });

  it("themes Generic CRM profile surfaces and action dialogs with semantic tokens", () => {
    expect(profileCss).toMatch(
      /body\[data-vertical="generic"\]\s+:is\(\s*\.cp-header,[\s\S]*?\.cp-ov-card[\s\S]*?\)\s*\{[^}]*background:\s*var\(--surface-color,[^}]*color:\s*var\(--text-primary\)/s,
    );
    expect(profileCss).toMatch(
      /body\[data-vertical="generic"\]\s+:is\(\s*\.cp-note-composer,[\s\S]*?\.cf-panel[\s\S]*?\)\s*\{[^}]*background:\s*var\(--modal-bg,[^}]*color:\s*var\(--text-primary\)/s,
    );
    expect(profileCss).toMatch(
      /body\[data-vertical="generic"\]\s+:is\(\.cp-meeting-footer,\s*\.cf-footer\)\s*\{[^}]*background:\s*var\(--modal-bg,[^}]*border-color:\s*var\(--border-color\)/s,
    );
    expect(profileCss).toMatch(
      /body\[data-vertical="generic"\]\s+\.cp-profile-fixed--generic\s+\.cp-main\s*\{[^}]*scrollbar-color:\s*var\(--scrollbar-thumb\)\s+var\(--subtle-bg\)/s,
    );
    expect(profileCss).toMatch(
      /body\[data-vertical="generic"\]\s+\.cp-profile-fixed--generic\s+\.cp-main::-webkit-scrollbar-thumb:hover\s*\{[^}]*background:\s*var\(--scrollbar-thumb-hover\)/s,
    );
    expect(profileCss).toMatch(/\.cp-filter:not\(\.active\)/);
    expect(profileCss).toMatch(/\.cp-step:not\(\.done\):not\(\.current\)/);
    expect(profileCss).toMatch(
      /:where\(body\[data-vertical="generic"\]\)\s+\.cf-row\s*\{[^}]*background:\s*var\(--surface-color,[^}]*color:\s*var\(--text-primary\)[^}]*\}/s,
    );
  });

  it("steps typography down at the zoomed laptop breakpoint without changing desktop type", () => {
    expect(profileCss).toMatch(
      /@container\s*\(max-width:\s*1200px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cp-profile-fixed--generic\s*\{[^}]*font-size:\s*0\.8rem/s,
    );
    expect(profileCss).toMatch(
      /@container\s*\(max-width:\s*1200px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cp-profile-fixed--generic\s+\.cp-name\s*\{[^}]*font-size:\s*1rem/s,
    );
    expect(profileCss).toMatch(
      /@container\s*\(max-width:\s*1200px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cp-profile-fixed--generic\s+\.cp-action-btn[^}]*font-size:\s*0\.76rem/s,
    );
  });

  it("makes Contact details tabs and fields responsive only for Generic CRM", () => {
    expect(detailsCss).toMatch(
      /@container\s*\(max-width:\s*900px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cd-tabs\s*\{[^}]*overflow-x:\s*auto[^}]*flex-wrap:\s*nowrap/s,
    );
    expect(detailsCss).toMatch(
      /@container\s*\(max-width:\s*760px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cd-basic-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s,
    );
    expect(detailsCss).toMatch(
      /@container\s*\(max-width:\s*480px\)[\s\S]*?body\[data-vertical="generic"\]\s+\.cd-basic-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s,
    );
  });
});
