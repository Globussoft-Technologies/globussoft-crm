import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = fs.readFileSync(
  path.resolve(process.cwd(), 'src/components/settings/SettingsWorkspace.css'),
  'utf8',
);

describe('Generic CRM settings hover presentation', () => {
  it('keeps settings cards and integration tiles stationary without affecting other verticals', () => {
    expect(css).toMatch(
      /\.gs-page\[data-settings-vertical="generic"\]\s+\.gs-section\s*>\s*\.card:hover\s*\{[^}]*transform:\s*none\s*!important;[^}]*transition:\s*none\s*!important;/s,
    );
    expect(css).toMatch(
      /\.gs-page\[data-settings-vertical="generic"\]\s+\.gs-section\s*>\s*\.card:hover::before\s*\{[^}]*display:\s*none\s*!important;[^}]*content:\s*none\s*!important;/s,
    );
    expect(css).toMatch(
      /\.gs-page\[data-settings-vertical="generic"\]\s+\.gs-app:hover\s*\{[^}]*transform:\s*none\s*!important;[^}]*transition:\s*none\s*!important;/s,
    );
    expect(css).not.toMatch(/\.gs-page\[data-settings-vertical="wellness"\][^{]*\.gs-app:hover/);
    expect(css).not.toMatch(/\.gs-page\[data-settings-vertical="travel"\][^{]*\.gs-app:hover/);
  });
});
