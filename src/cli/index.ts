import path from 'node:path';
import { Command } from 'commander';
import fs from 'fs-extra';
import {
  AudioLicenseProfileSchema,
  validateScenePlan,
} from '../../schemas/contracts.js';
import { searchOpenverseAudio } from '../audio/openverseService.js';
import { logger } from '../utils/logger.js';
import { runPreflightChecks } from '../utils/preflight.js';
import { setupGracefulShutdown } from '../utils/shutdown.js';

setupGracefulShutdown();

const program = new Command();

program
  .name('video-studio')
  .description('Production-grade cinematic video generator CLI')
  .version('1.0.0');

program
  .command('check')
  .description('Run pre-flight environment, FFmpeg, and filesystem checks')
  .action(async () => {
    const ok = await runPreflightChecks();
    if (ok) {
      logger.info('All pre-flight checks passed.');
      process.exitCode = 0;
    } else {
      logger.error('One or more pre-flight checks failed.');
      process.exitCode = 1;
    }
  });

program
  .command('search-audio <query>')
  .description('Search Openverse audio and save a license-provenance catalog')
  .option(
    '--license-profile <profile>',
    'License profile: monetized or non-commercial',
    'monetized',
  )
  .option('--output <filePath>', 'Output JSON path', 'data/audio_sources.json')
  .action(async (query: string, options: { licenseProfile: string; output: string }) => {
    const profile = AudioLicenseProfileSchema.safeParse(options.licenseProfile);
    if (!profile.success) {
      logger.error(
        { suppliedProfile: options.licenseProfile },
        'Invalid license profile. Choose monetized or non-commercial.',
      );
      process.exitCode = 1;
      return;
    }

    const catalog = await searchOpenverseAudio(query, profile.data);
    const outputPath = path.resolve(process.cwd(), options.output);
    await fs.ensureDir(path.dirname(outputPath));
    await fs.writeJson(outputPath, catalog, { spaces: 2 });
    logger.info(
      {
        outputPath,
        profile: catalog.license_profile,
        resultCount: catalog.results.length,
        excludedCount: catalog.excluded_count,
      },
      'Openverse audio catalog saved.',
    );
  });

program
  .command('validate-script <filePath>')
  .description('Validate a scene_plan.json file against ScenePlanSchema')
  .action(async (filePath: string) => {
    const resolvedPath = path.resolve(process.cwd(), filePath);

    if (!(await fs.pathExists(resolvedPath))) {
      logger.error({ filePath: resolvedPath }, 'Script file not found.');
      process.exitCode = 1;
      return;
    }

    let rawData: unknown;
    try {
      rawData = await fs.readJson(resolvedPath);
    } catch (error) {
      logger.error(
        {
          filePath: resolvedPath,
          err: error instanceof Error ? error.message : String(error),
        },
        'Failed to parse script file as JSON.',
      );
      process.exitCode = 1;
      return;
    }

    const result = validateScenePlan(rawData);
    if (result.success) {
      logger.info(
        {
          filePath: resolvedPath,
          video_id: result.data.video_id,
          totalScenes: result.data.scenes.length,
        },
        `Script is valid! Total scenes: ${result.data.scenes.length}`,
      );
      process.exitCode = 0;
      return;
    }

    const formattedErrors = result.error.issues.map((issue) => {
      const pathParts = issue.path;
      if (pathParts[0] === 'scenes' && typeof pathParts[1] === 'number') {
        const sceneNum = pathParts[1] + 1;
        const field = pathParts.slice(2).join('.') || 'scene';
        return `Scene ${sceneNum} (${field}): ${issue.message}`;
      }
      const fieldPath = pathParts.join('.') || 'root';
      return `${fieldPath}: ${issue.message}`;
    });

    logger.error(
      { filePath: resolvedPath, errors: formattedErrors },
      'Script validation failed.',
    );
    process.exitCode = 1;
  });

await program.parseAsync(process.argv);
