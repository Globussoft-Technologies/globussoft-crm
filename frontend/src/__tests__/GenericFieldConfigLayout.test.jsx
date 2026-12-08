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
            <div class="field-config-group"></div>
            <div class="field-config-loading"></div>
          </section>
        </main>
      </div>
    `;

    const main = document.querySelector("main");
    const page = document.querySelector(".field-config-page");
    const toolbar = document.querySelector(".field-config-toolbar");
    const group = document.querySelector(".field-config-group");
    const loading = document.querySelector(".field-config-loading");

    expect(getComputedStyle(main).paddingLeft).toBe("1rem");
    expect(getComputedStyle(main).paddingRight).toBe("1rem");
    expect(getComputedStyle(page).paddingLeft).toBe("0px");
    expect(getComputedStyle(page).paddingRight).toBe("0px");
    expect(getComputedStyle(toolbar).maxWidth).toBe("none");
    expect(getComputedStyle(group).maxWidth).toBe("none");
    expect(getComputedStyle(loading).maxWidth).toBe("none");
  });
});
