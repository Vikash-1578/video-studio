import { logger } from './logger.js';
import { waitForPendingStateWrites } from './stateManager.js';

let initialized = false;
let shuttingDown = false;

/**
 * Registers SIGINT and SIGTERM handlers to flush pending state writes before exiting.
 */
export function setupGracefulShutdown(): void {
  if (initialized) {
    return;
  }
  initialized = true;

  const handleSignal = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    logger.warn({ signal }, 'Graceful shutdown initiated. Saving state...');
    try {
      await waitForPendingStateWrites();
      logger.info('Pending state writes flushed. Exiting cleanly.');
      process.exit(0);
    } catch (error) {
      logger.error({ err: error }, 'Error during graceful shutdown.');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void handleSignal('SIGINT');
  });

  process.on('SIGTERM', () => {
    void handleSignal('SIGTERM');
  });
}
