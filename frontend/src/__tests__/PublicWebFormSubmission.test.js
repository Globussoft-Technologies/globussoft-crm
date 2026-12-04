import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const embedHtml = readFileSync(
  resolve(process.cwd(), 'public/embed/web-form.html'),
  'utf8',
);

describe('public web-form submission feedback', () => {
  it('validates email syntax and the backend-compatible length and double-dot rules', () => {
    expect(embedHtml).toContain('value.length > 254');
    expect(embedHtml).toContain('value.includes("..")');
    expect(embedHtml).toContain('Enter a valid email address.');
  });

  it('shows the duplicate email as an inline validation error before generic errors or redirects', () => {
    const duplicateBranch = embedHtml.indexOf('if (json.code === "EMAIL_ALREADY_REGISTERED") {');
    const genericErrorBranch = embedHtml.indexOf('if (!res.ok)', duplicateBranch);
    const redirectBranch = embedHtml.indexOf('var configuredRedirectUrl', duplicateBranch);

    expect(duplicateBranch).toBeGreaterThan(-1);
    expect(genericErrorBranch).toBeGreaterThan(duplicateBranch);
    expect(redirectBranch).toBeGreaterThan(duplicateBranch);
    expect(embedHtml.slice(duplicateBranch, genericErrorBranch)).toContain('already been submitted');
    expect(embedHtml.slice(duplicateBranch, genericErrorBranch)).toContain('showFieldErrors({ email: duplicateEmailMessage })');
  });
});
