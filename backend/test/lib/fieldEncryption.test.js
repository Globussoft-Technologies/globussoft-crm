// Unit tests for backend/lib/fieldEncryption.js
//
// The module reads WELLNESS_FIELD_KEY env once and caches the result. Because
// vitest runs all tests in this file in one process, we set a valid key
// BEFORE importing the SUT to lock in the "enabled" path. The disabled path
// reloads the module after changing the key so each branch gets a fresh cache.
import { describe, test, expect, vi } from 'vitest';

// 32-byte (64 hex char) key — set BEFORE import so getKey() caches the buffer.
process.env.WELLNESS_FIELD_KEY = 'a'.repeat(64);

// fieldEncryption is a CJS module — vitest's ESM bridge gives us the
// commonJS exports object as the default of the namespace.
const fieldEncryption = await import('../../lib/fieldEncryption.js');
const { encrypt, decrypt, isEncrypted } = fieldEncryption.default || fieldEncryption;

// Re-import with a fresh module cache so key caching is tested without a
// child process or shell dependency (which also keeps this suite portable).
async function withFreshFieldEncryption(key, callback) {
  const originalKey = process.env.WELLNESS_FIELD_KEY;
  if (key === undefined) delete process.env.WELLNESS_FIELD_KEY;
  else process.env.WELLNESS_FIELD_KEY = key;
  vi.resetModules();
  try {
    const loaded = await import('../../lib/fieldEncryption.js');
    return await callback(loaded.default || loaded);
  } finally {
    if (originalKey === undefined) delete process.env.WELLNESS_FIELD_KEY;
    else process.env.WELLNESS_FIELD_KEY = originalKey;
    vi.resetModules();
  }
}

describe('lib/fieldEncryption — module shape', () => {
  test('exports encrypt, decrypt, isEncrypted', () => {
    expect(typeof encrypt).toBe('function');
    expect(typeof decrypt).toBe('function');
    expect(typeof isEncrypted).toBe('function');
  });
});

describe('lib/fieldEncryption — isEncrypted', () => {
  test('detects ENC:v1: prefix', () => {
    expect(isEncrypted('ENC:v1:abc:def:ghi')).toBe(true);
  });

  test('rejects plain strings', () => {
    expect(isEncrypted('hello')).toBe(false);
    expect(isEncrypted('plain text content')).toBe(false);
  });

  test('rejects null/undefined/non-string', () => {
    expect(isEncrypted(null)).toBe(false);
    expect(isEncrypted(undefined)).toBe(false);
    expect(isEncrypted(123)).toBe(false);
    expect(isEncrypted({})).toBe(false);
    expect(isEncrypted([])).toBe(false);
  });

  test('rejects empty string', () => {
    expect(isEncrypted('')).toBe(false);
  });

  test('rejects partial prefix matches', () => {
    expect(isEncrypted('ENC:')).toBe(false);
    expect(isEncrypted('ENC:v2:foo')).toBe(false);
  });
});

describe('lib/fieldEncryption — encrypt', () => {
  test('returns null/empty unchanged', () => {
    expect(encrypt(null)).toBeNull();
    expect(encrypt('')).toBe('');
    expect(encrypt(undefined)).toBeUndefined();
  });

  test('encrypts plaintext to ENC:v1: format', () => {
    const out = encrypt('Patient is allergic to penicillin');
    expect(out).toMatch(/^ENC:v1:[a-f0-9]+:[a-f0-9]+:[a-f0-9]+$/);
  });

  test('produces different ciphertext for same plaintext (random IV)', () => {
    const a = encrypt('hello world');
    const b = encrypt('hello world');
    expect(a).not.toBe(b);
  });

  test('does not re-encrypt already-encrypted values', () => {
    const once = encrypt('secret');
    const twice = encrypt(once);
    expect(twice).toBe(once);
  });

  test('JSON-stringifies non-string inputs', () => {
    const out = encrypt({ x: 1 });
    expect(isEncrypted(out)).toBe(true);
    expect(decrypt(out)).toBe('{"x":1}');
  });

  test('handles numbers via JSON.stringify', () => {
    const out = encrypt(42);
    expect(isEncrypted(out)).toBe(true);
    expect(decrypt(out)).toBe('42');
  });
});

describe('lib/fieldEncryption — decrypt', () => {
  test('returns plaintext unchanged when input not encrypted', () => {
    expect(decrypt('plain string')).toBe('plain string');
    expect(decrypt(null)).toBeNull();
    expect(decrypt('')).toBe('');
    expect(decrypt(123)).toBe(123);
  });

  test('round-trips a basic ASCII string', () => {
    const cipher = encrypt('hello');
    expect(decrypt(cipher)).toBe('hello');
  });

  test('round-trips a long string', () => {
    const long = 'x'.repeat(5000);
    expect(decrypt(encrypt(long))).toBe(long);
  });

  test('round-trips Unicode (Devanagari + emoji)', () => {
    const text = 'नमस्ते दुनिया 🌍';
    expect(decrypt(encrypt(text))).toBe(text);
  });

  test('round-trips medical text with newlines', () => {
    const note = 'Allergies:\n- Penicillin\n- Latex\n\nHistory: prior surgery 2024.';
    expect(decrypt(encrypt(note))).toBe(note);
  });

  test('returns ciphertext unchanged when GCM tag mismatch (tampering)', () => {
    const c = encrypt('original');
    // Flip a hex char in the ciphertext segment
    const parts = c.split(':');
    const last = parts[parts.length - 1];
    const tampered = parts.slice(0, -1).join(':') + ':' + (last[0] === '0' ? '1' : '0') + last.slice(1);
    const out = decrypt(tampered);
    expect(out).toBe(tampered); // graceful fallback
  });

  test('returns ciphertext unchanged on malformed input', () => {
    const bad = 'ENC:v1:bad:format:notrealhex';
    const out = decrypt(bad);
    expect(out).toBe(bad);
  });
});

describe('lib/fieldEncryption — disabled path (no key)', () => {
  test('encrypt is no-op when key missing', async () => {
    await withFreshFieldEncryption(undefined, ({ encrypt, isEncrypted }) => {
      const out = encrypt('hello');
      expect(out).toBe('hello');
      expect(isEncrypted(out)).toBe(false);
    });
  });

  test('decrypt of plaintext is no-op when key missing', async () => {
    await withFreshFieldEncryption(undefined, ({ decrypt }) => {
      expect(decrypt('plaintext')).toBe('plaintext');
    });
  });

  test('decrypt of ciphertext returns ciphertext unchanged when key missing', async () => {
    await withFreshFieldEncryption(undefined, ({ decrypt }) => {
      expect(decrypt('ENC:v1:aa:bb:cc')).toBe('ENC:v1:aa:bb:cc');
    });
  });

  test('disables when key has wrong length (warns + falls through)', async () => {
    await withFreshFieldEncryption('tooshort', ({ encrypt }) => {
      // Warning goes to stderr; encryption falls through to plaintext.
      expect(encrypt('hello')).toBe('hello');
    });
  });
});
