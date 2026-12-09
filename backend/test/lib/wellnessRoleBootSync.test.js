import { describe, expect, test, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { runWellnessRoleBootSync } = require('../../lib/wellnessRoleBootSync');

describe('runWellnessRoleBootSync', () => {
  test('completes role grants before returning and runs reverse after forward', async () => {
    const calls = [];
    const forward = vi.fn(async () => { calls.push('forward'); return { changed: 1 }; });
    const reverse = vi.fn(async () => { calls.push('reverse'); return { promoted: 1 }; });
    const log = { log: vi.fn(), error: vi.fn() };

    await runWellnessRoleBootSync({ forward, reverse, log });

    expect(calls).toEqual(['forward', 'reverse']);
    expect(log.error).not.toHaveBeenCalled();
  });

  test('still attempts reverse reconciliation after a forward failure', async () => {
    const reverse = vi.fn().mockResolvedValue({ promoted: 1 });
    const log = { log: vi.fn(), error: vi.fn() };

    await runWellnessRoleBootSync({
      forward: vi.fn().mockRejectedValue(new Error('database unavailable')),
      reverse,
      log,
    });

    expect(reverse).toHaveBeenCalledOnce();
    expect(log.error).toHaveBeenCalledWith(
      '[wellness-role-boot] forward non-fatal error:', 'database unavailable',
    );
  });
});
