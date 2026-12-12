import path from 'node:path';
import fs from 'fs-extra';
import { logger } from './logger.js';

export interface AssetPaths {
  rootDir: string;
  audioDir: string;
  framesDir: string;
  sfxDir: string;
  outputDir: string;
}

/**
 * Initializes the per-video directory structure under data/{videoId}/
 * and returns the resolved folder paths.
 */
export async function initializeAssetFolders(videoId: string): Promise<AssetPaths> {
  const sanitizedId = videoId.trim();
  if (!sanitizedId || sanitizedId.includes('..') || /[/\\]/.test(sanitizedId)) {
    throw new Error(`Invalid videoId for asset folder initialization: "${videoId}".`);
  }

  const rootDir = path.resolve(process.cwd(), 'data', sanitizedId);
  const paths: AssetPaths = {
    rootDir,
    audioDir: path.join(rootDir, 'audio'),
    framesDir: path.join(rootDir, 'frames'),
    sfxDir: path.join(rootDir, 'sfx'),
    outputDir: path.join(rootDir, 'output'),
  };

  await Promise.all([
    fs.ensureDir(paths.audioDir),
    fs.ensureDir(paths.framesDir),
    fs.ensureDir(paths.sfxDir),
    fs.ensureDir(paths.outputDir),
  ]);

  logger.info({ videoId: sanitizedId, rootDir }, 'Initialized video asset folders.');
  return paths;
}
