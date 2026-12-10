import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const fieldConfigCss = readFileSync(resolve(process.cwd(), "src/pages/settings/FieldConfig.css"), "utf8");

describe("Generic CRM Field Config layout", () => {
  afterEach(() => {
    delete document.body.dataset.vertical;
    document.body.replaceChildren();
  });

  it("uses the same single 1rem outer gutter as the Generic Leads page", () => {
    document.body.dataset.vertical = "generic";
    document.body.innerHTML = `
      <style>${fieldConfigCss}</style>
      <div class="app-main">
        <main class="generic-page-content">
          <section class="field-config-page">
            <div class="field-config-toolbar"></div>
            <div class="field-config-scroll-region">
              <div class="field-config-group">
                <div class="field-config-group-header"></div>
              </div>
              <div class="field-config-loading"></div>
            </div>
          </section>
        </main>
      </div>
    `;

    const main = document.querySelector("main");
    const page = document.querySelector(".field-config-page");
    const toolbar = document.querySelector(".field-config-toolbar");
    const scrollRegion = document.querySelector(".field-config-scroll-region");
    const group = document.querySelector(".field-config-group");
    const groupHeader = document.querySelector(".field-config-group-header");
    const loading = document.querySelector(".field-config-loading");

    expect(getComputedStyle(main).paddingLeft).toBe("1rem");
    expect(getComputedStyle(main).paddingRight).toBe("1rem");
    expect(getComputedStyle(page).paddingLeft).toBe("0px");
    expect(getComputedStyle(page).paddingRight).toBe("0px");
    expect(getComputedStyle(toolbar).marginBottom).toBe("0px");
    expect(getComputedStyle(page).overflow).toBe("hidden");
    expect(getComputedStyle(toolbar).flexShrink).toBe("0");
    expect(getComputedStyle(scrollRegion).overflowY).toBe("auto");
    expect(getComputedStyle(groupHeader).minHeight).toBe("36px");
    expect(getComputedStyle(toolbar).maxWidth).toBe("none");
    expect(getComputedStyle(group).maxWidth).toBe("none");
    expect(getComputedStyle(loading).maxWidth).toBe("none");
  });

  it("keeps the Generic CRM field dialog backdrop visually transparent", () => {
    document.body.dataset.vertical = "generic";
    document.body.innerHTML = `
      <style>${fieldConfigCss}</style>
      <div class="field-config-modal-backdrop">
        <section class="field-config-create" role="dialog"></section>
      </div>
    `;

    const backdrop = document.querySelector(".field-config-modal-backdrop");
    const dialog = document.querySelector(".field-config-create");

    expect(getComputedStyle(backdrop).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(dialog).boxShadow).toBe("none");
  });
});
