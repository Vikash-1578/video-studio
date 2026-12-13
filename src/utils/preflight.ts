import { exec } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import fs from 'fs-extra';
import { getConfig } from './config.js';
import { logger } from './logger.js';

const execAsync = promisify(exec);

/**
 * Runs startup pre-flight checks: environment config, FFmpeg availability, and data directory.
 */
export async function runPreflightChecks(): Promise<boolean> {
  let allPassed = true;

  // Check 1: Validate environment variables via config.ts
  try {
    getConfig({ reload: true });
    logger.info('Check 1/3 passed: Environment configuration is valid.');
  } catch (error) {
    logger.error({ err: error }, 'Check 1/3 failed: Environment configuration error.');
    allPassed = false;
  }

  // Check 2: Verify ffmpeg is installed and accessible in PATH
  try {
    const { stdout } = await execAsync('ffmpeg -version');
    const firstLine = stdout.split(/\r?\n/)[0]?.trim() ?? 'ffmpeg detected';
    logger.info({ version: firstLine }, 'Check 2/3 passed: FFmpeg is available.');
  } catch (error) {
    logger.error(
      { err: error },
      'Check 2/3 failed: FFmpeg is not installed or not available in PATH.',
    );
    allPassed = false;
  }

  // Check 3: Ensure data/ directory exists
  try {
    const dataDir = path.resolve(process.cwd(), 'data');
    await fs.ensureDir(dataDir);
    logger.info({ dataDir }, 'Check 3/3 passed: Data directory is ready.');
  } catch (error) {
    logger.error({ err: error }, 'Check 3/3 failed: Could not ensure data/ directory.');
    allPassed = false;
  }

  return allPassed;
}
