const { withPrismaTransactionRetry } = require('../../lib/prismaTransactionRetry');

describe('withPrismaTransactionRetry', () => {
  test('retries a Prisma write-conflict transaction and returns the successful result', async () => {
    const deadlock = Object.assign(new Error('Transaction failed due to a write conflict or a deadlock'), { code: 'P2034' });
    const operation = vi.fn()
      .mockRejectedValueOnce(deadlock)
      .mockResolvedValue({ id: 42 });

    await expect(withPrismaTransactionRetry(operation, { delayMs: 0 })).resolves.toEqual({ id: 42 });
    expect(operation).toHaveBeenCalledTimes(2);
  });

  test('does not retry non-conflict failures', async () => {
    const failure = Object.assign(new Error('validation failed'), { code: 'P2000' });
    const operation = vi.fn().mockRejectedValue(failure);

    await expect(withPrismaTransactionRetry(operation, { delayMs: 0 })).rejects.toBe(failure);
    expect(operation).toHaveBeenCalledTimes(1);
  });
});
