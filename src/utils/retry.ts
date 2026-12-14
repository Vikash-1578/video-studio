import { logger } from './logger.js';

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxJitterMs?: number;
  operationName: string;
  getDelayMs?: (error: unknown, attempt: number, defaultDelayMs: number) => number;
  /** Return false to stop retrying at once (e.g. the network is down, so waiting will not help). */
  shouldRetry?: (error: unknown, attempt: number) => boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes an async operation with exponential backoff retries and optional jitter.
 */
export async function withRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const maxRetries = options.maxRetries ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 1000;
  const maxJitterMs = options.maxJitterMs ?? 0;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt === maxRetries) {
        break;
      }
      if (options.shouldRetry && !options.shouldRetry(error, attempt)) {
        break;
      }

      const expDelay = baseDelayMs * 2 ** (attempt - 1);
      const jitter = maxJitterMs > 0 ? Math.floor(Math.random() * maxJitterMs) : 0;
      const defaultDelayMs = expDelay + jitter;
      const delayMs = options.getDelayMs
        ? options.getDelayMs(error, attempt, defaultDelayMs)
        : defaultDelayMs;

      logger.warn(
        {
          operation: options.operationName,
          attempt,
          maxRetries,
          delayMs,
          err: error instanceof Error ? error.message : String(error),
        },
        `Retrying ${options.operationName} after failure...`,
      );
      await sleep(delayMs);
    }
  }

  logger.error(
    { operation: options.operationName, maxRetries, err: lastError },
    `${options.operationName} failed.`,
  );
  throw lastError;
}
