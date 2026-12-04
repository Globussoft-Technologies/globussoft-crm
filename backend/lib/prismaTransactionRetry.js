const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function withPrismaTransactionRetry(operation, { maxAttempts = 3, delayMs = 25 } = {}) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (error?.code !== 'P2034' || attempt === maxAttempts) throw error;
      if (delayMs > 0) await wait(delayMs * attempt);
    }
  }

  throw new Error('Transaction retry attempts exhausted');
}

module.exports = { withPrismaTransactionRetry };
