import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');

describe('Generic CRM integration pages hover presentation', () => {
  it.each(['zapier-page', 'developer-page'])(
    'keeps every %s div and card stationary',
    (pageClass) => {
      expect(css).toContain(`body[data-vertical="generic"] .${pageClass} div:hover`);
      expect(css).toContain(`body[data-vertical="generic"] .${pageClass} .card:hover`);
      expect(css).toContain(`body[data-vertical="generic"] .${pageClass} .card:hover::before`);
    },
  );
});
