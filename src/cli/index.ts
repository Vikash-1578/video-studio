import path from 'node:path';
import { Command } from 'commander';
import fs from 'fs-extra';
import { validateScenePlan } from '../../schemas/contracts.js';
import { createAudioTask } from '../audio/audioTask.js';
import { createMuxTask } from '../audio/muxer.js';
import { DAGOrchestrator } from '../orchestrator/dag.js';
import { runPipeline } from '../orchestrator/runner.js';
import { PipelinePhase } from '../orchestrator/types.js';
import { createThumbnailTask } from '../publishing/thumbnailTask.js';
import { createYouTubeUploadTask } from '../publishing/youtubeService.js';
import { createResearchTask } from '../research/researchTask.js';
import { createScriptTask } from '../scripting/scriptTask.js';
import { registerChannelCommands } from './channelCommands.js';
import { parseRegions, planRunResearch, registerResearchCommands } from './researchCommands.js';
import { logger } from '../utils/logger.js';
import { runPreflightChecks } from '../utils/preflight.js';
import { setupGracefulShutdown } from '../utils/shutdown.js';
import type { PipelineState } from '../utils/stateManager.js';
import { createVisualTask } from '../visual-engine/visualTask.js';
import { profileTargets } from '../channel/audience.js';
import { CHANNEL_PROFILE_PATH, loadChannelProfile } from '../channel/profile.js';
import { formatLintIssue, lintScenePlan } from '../scripting/scriptLint.js';

setupGracefulShutdown();

const program = new Command();

program
  .name('video-studio')
  .description('Production-grade code-driven cinematic video generator CLI')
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
  .command('validate-script <filePath>')
  .description('Validate a scene_plan.json file against ScenePlanSchema, then run the retention checks')
  .option('--strict', 'Fail on retention warnings too, not only errors')
  .action(async (filePath: string, options: { strict?: boolean }) => {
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
      let profile = null;
      try {
        if (await fs.pathExists(CHANNEL_PROFILE_PATH)) profile = loadChannelProfile();
      } catch (error) {
        logger.warn(
          { err: error instanceof Error ? error.message : String(error) },
          'Could not read config/channel.json; skipping the length and description checks.',
        );
      }
      const lint = lintScenePlan(result.data, profile);
      for (const issue of lint.errors) logger.error(formatLintIssue(issue));
      for (const issue of lint.warnings) logger.warn(formatLintIssue(issue));

      const failed = lint.errors.length > 0 || (options.strict === true && lint.warnings.length > 0);
      const summary = {
        filePath: resolvedPath,
        video_id: result.data.video_id,
        format: lint.format,
        totalScenes: result.data.scenes.length,
        estimatedSeconds: lint.estimated_seconds,
        errors: lint.errors.length,
        warnings: lint.warnings.length,
      };
      if (failed) {
        logger.error(summary, 'Script matches the schema but fails the retention checks.');
        process.exitCode = 1;
      } else {
        logger.info(summary, `Script is valid! Total scenes: ${result.data.scenes.length}`);
        process.exitCode = 0;
      }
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

interface RunCommandOptions {
  script?: string;
  topic?: string;
  videoId?: string;
  demo?: boolean;
  publish?: boolean;
  category?: string;
  allowSilent?: boolean;
  previewSeconds?: string;
  skipResearch?: boolean;
  regions?: string;
}

program
  .command('run')
  .description('Run the full video production DAG pipeline (dry-run upload by default)')
  .option('-s, --script <filePath>', 'Path to a validated scene_plan.json file')
  .option('-t, --topic <query>', 'Research topic query (required with --demo; with --script defaults to the script topic)')
  .option('--video-id <id>', 'Explicit output video ID under data/')
  .option('--demo', 'Allow built-in demo script when --script is omitted', false)
  .option('--publish', 'Upload rendered video & thumbnail to YouTube as Private draft', false)
  .option('--category <id>', 'YouTube category ID (default: 27 Education)', '27')
  .option('--allow-silent', 'Allow silent audio fallback if TTS fails (blocks upload)', false)
  .option('--preview-seconds <n>', 'Render only the first N seconds (skips upload)')
  .option('--skip-research', 'Skip YouTube/Trends research when --script is supplied', false)
  .option('--regions <codes>', 'Research regions, e.g. US,GB (default: the target countries in config/channel.json)')
  .action(async (opts: RunCommandOptions) => {
    if (!opts.script && !opts.demo) {
      logger.error(
        'Provide --script <path/to/scene_plan.json> (or pass --demo with --topic for a demo run).',
      );
      process.exitCode = 1;
      return;
    }

    const previewSeconds = opts.previewSeconds ? Number(opts.previewSeconds) : undefined;
    if (previewSeconds !== undefined && (!Number.isFinite(previewSeconds) || previewSeconds <= 0)) {
      logger.error('--preview-seconds must be a positive number.');
      process.exitCode = 1;
      return;
    }

    const videoId = opts.videoId ?? `vid_${Date.now()}`;
    const research = await planRunResearch(opts);
    const shouldRunResearch = research.query !== null;
    const shouldPublish = Boolean(opts.publish) && previewSeconds === undefined;

    let regions;
    try {
      regions = opts.regions ? parseRegions(opts.regions) : undefined;
    } catch (error) {
      logger.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
      return;
    }

    const orchestrator = new DAGOrchestrator();
    if (shouldRunResearch) {
      // With --script, research only adds context: a failure falls back to saved research or none.
      orchestrator.addTask(
        createResearchTask(research.query!, { optional: research.optional, regions, ...(regions ? {} : { targets: profileTargets() }) }),
      );
    }

    orchestrator.addTask(
      createScriptTask(videoId, {
        scriptPath: opts.script,
        allowDemoFallback: Boolean(opts.demo),
        requireResearch: shouldRunResearch,
      }),
    );
    orchestrator.addTask(
      createAudioTask(videoId, {
        allowSilentFallback: Boolean(opts.allowSilent),
      }),
    );
    orchestrator.addTask(
      createVisualTask(videoId, {
        previewSeconds,
      }),
    );
    orchestrator.addTask(createMuxTask(videoId));
    orchestrator.addTask(createThumbnailTask(videoId));
    orchestrator.addTask(
      createYouTubeUploadTask(videoId, {
        publish: shouldPublish,
        categoryId: opts.category ?? '27',
      }),
    );

    const initialState: PipelineState = {
      video_id: videoId,
      current_phase: shouldRunResearch ? PipelinePhase.RESEARCH : PipelinePhase.SCRIPTING,
      completed_scenes: [],
      completed_tasks: [],
      last_updated: Date.now(),
      status: 'running',
    };

    try {
      await runPipeline(orchestrator, initialState);
      logger.info(
        {
          videoId,
          outputVideo: path.resolve(process.cwd(), 'data', videoId, 'output', 'final_video_with_audio.mp4'),
          published: shouldPublish,
        },
        'Video Studio pipeline finished.',
      );
    } catch (error) {
      logger.error(
        { err: error instanceof Error ? error.message : String(error), videoId },
        'Pipeline execution failed.',
      );
      process.exitCode = 1;
    }
  });

registerResearchCommands(program);
registerChannelCommands(program);

await program.parseAsync(process.argv);
