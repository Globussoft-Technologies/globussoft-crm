import { readFileSync } from 'node:fs';

const legalPages = [
  ['Privacy Policy', new URL('../../public/privacy-policy.html', import.meta.url)],
  ['Terms and Conditions', new URL('../../public/terms-and-conditions.html', import.meta.url)],
];

describe('public legal pages use the landing page chrome', () => {
  it.each(legalPages)('%s has the landing header and footer', (_title, url) => {
    const html = readFileSync(url, 'utf8');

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
