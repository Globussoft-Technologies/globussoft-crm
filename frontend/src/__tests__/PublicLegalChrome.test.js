import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const legalPages = [
  ['Privacy Policy', 'privacy-policy.html'],
  ['Terms and Conditions', 'terms-and-conditions.html'],
];

describe('public legal pages use the landing page chrome', () => {
  it.each(legalPages)('%s has the landing header and footer', (_title, filename) => {
    const html = readFileSync(resolve(process.cwd(), 'public', filename), 'utf8');

    expect(html).toContain('class="legal-marketing-header"');
    expect(html).toContain('aria-label="Main navigation"');
    expect(html).toContain('Get Started Free');
    expect(html).toContain('class="legal-marketing-footer"');
    expect(html).toContain('<h5>Product</h5>');
    expect(html).toContain('<h5>Account</h5>');
    expect(html).toContain('<h5>Legal</h5>');
    expect(html).toContain('href="/landing-site-chrome.css"');
    expect(html).toContain('src="/landing-site-chrome.js"');
  });
});
