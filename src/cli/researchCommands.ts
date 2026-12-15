import path from 'node:path';
import type { Command } from 'commander';
import fs from 'fs-extra';
import {
  BrowserResultsError,
  createBrowserResearchBrief,
  ingestBrowserResearch,
  type BrowserBriefOutput,
  type IngestResult,
} from '../research/browserResearch.js';
import { quotaTrackerFromConfig } from '../research/quotaTracker.js';
import { loadResearchConfig, type ResearchDepth } from '../research/researchConfig.js';
import { RESEARCH_BRIEF_MD_PATH } from '../research/researchBrief.js';
import { createResearchTask, estimateRunUnits, type ResearchData } from '../research/researchTask.js';
import { hasYouTubeApiKey } from '../research/youtubeKey.js';
import { addCoveredTopic, loadTopicHistory } from '../research/topicHistory.js';
import { suggestTopics, writeTopicSuggestions, type TopicSuggestionReport } from '../research/topicSuggest.js';
import type { RegionSetting } from '../research/youtubeService.js';
import { logger } from '../utils/logger.js';
import { profileTargets } from '../channel/audience.js';

/** Parses "US,GB" into region settings, keeping each region's language from config/research.json (default en). */
export function parseRegions(value: string): RegionSetting[] {
  const configured = new Map(loadResearchConfig().regions.map((r) => [r.code, r.language]));
  const codes = value
    .split(',')
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  if (codes.length === 0) throw new Error('--regions needs at least one 2-letter country code, e.g. US,GB.');
  return codes.map((code) => {
    if (!/^[A-Z]{2}$/.test(code)) {
      throw new Error(`"${code}" is not a 2-letter country code (use e.g. US,GB).`);
    }
    return { code, language: configured.get(code) ?? 'en' };
  });
}

/** Browser research when asked for, or when no YouTube key is set; otherwise the API. */
export function chooseResearchMode(input: { browser?: boolean; hasKey: boolean }): 'api' | 'browser' {
  return input.browser || !input.hasKey ? 'browser' : 'api';
}

export function parseDepth(value: string | undefined): ResearchDepth | undefined {
  if (value === undefined) return undefined;
  const depth = value.trim().toLowerCase();
  if (depth === 'quick' || depth === 'standard' || depth === 'deep') return depth;
  throw new Error(`--depth must be quick, standard or deep (got "${value}").`);
}

export interface RunResearchInput {
  script?: string;
  topic?: string;
  demo?: boolean;
  skipResearch?: boolean;
}

/**
 * Decides what the `run` command researches. A demo run needs research and
 * fails without it. With --script, research is extra context: it uses --topic
 * or else the script's own topic, and a research failure does not stop the run.
 */
export async function planRunResearch(input: RunResearchInput): Promise<{ query: string | null; optional: boolean }> {
  const optional = Boolean(input.script);
  if (input.skipResearch) return { query: null, optional };
  if (input.topic) return { query: input.topic, optional };
  if (!input.script) return { query: null, optional };

  const scriptPath = path.resolve(process.cwd(), input.script);
  try {
    const plan = (await fs.readJson(scriptPath)) as { topic?: unknown };
    if (typeof plan.topic === 'string' && plan.topic.trim()) {
      return { query: plan.topic.trim(), optional: true };
    }
  } catch {
    // The script task reports a missing or broken script file itself.
  }
  return { query: null, optional: true };
}

function printResearch(data: ResearchData): void {
  const s = data.scores;
  const lines = [
    `Research: "${data.query}" (${data.settings.regions.map((r) => r.code).join(' + ')}, recent = last ${data.settings.recentWindowDays} days)`,
    `  Gap score ${s.gapScore} / 10  (demand ${s.demandScore}, competition ${s.competitionScore}, trend ${s.trendScore}, recency ${s.recencyScore}, small-channel wins ${s.outlierScore})`,
  ];
  if (data.repeatCheck.isRepeat) {
    lines.push(
      `  Already covered: looks like "${data.repeatCheck.matches[0]?.title}". Score cut to ${Math.round(s.repeatPenalty * 100)}%.`,
    );
  }
  if (data.outliers.length > 0) {
    lines.push('  Small channels that won on this topic:');
    for (const v of data.outliers.slice(0, 5)) {
      lines.push(`    - ${v.title} (${(v.viewCount ?? 0).toLocaleString('en-US')} views, ${(v.viewToSubRatio ?? 0).toFixed(1)}x subscribers)`);
    }
  }
  if (data.trends.topRisingQueries.length > 0) {
    lines.push(`  Rising searches: ${data.trends.topRisingQueries.map((q) => q.query).join(', ')}`);
  }
  for (const gap of data.dataGaps) lines.push(`  Note: ${gap}`);
  if (data.source) {
    const c = data.source.completeness;
    lines.push(`  Data: ${data.source.mode}${c ? `, ${c.percent}% complete (${c.level})` : ''}${data.source.quotaUnitsUsed ? `, ${data.source.quotaUnitsUsed} quota units used` : ''}`);
  }
  lines.push(`  Brief for the script agent: ${path.relative(process.cwd(), RESEARCH_BRIEF_MD_PATH)}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printBrowserBrief(out: BrowserBriefOutput, reason: string): void {
  const rel = (p: string) => path.relative(process.cwd(), p);
  const lines = [
    `Browser research for "${out.plan.query}" (${reason}).`,
    `  1. Open ${rel(out.checklistPath)} and follow it: ${out.plan.searches.length} searches, ${out.plan.trends.length} Trends pages.`,
    `  2. Fill ${rel(out.templatePath)} (shape: ${rel(out.schemaPath)}).`,
    `  3. Run: npm run cli -- research ingest "${rel(out.templatePath)}"`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function printIngest(result: IngestResult): void {
  printResearch(result.data);
  if (result.followupPath) {
    process.stdout.write(
      `  ${result.completeness.missing.length} thing(s) still missing. Fill ${path.relative(process.cwd(), result.followupPath)} and ingest again.\n`,
    );
  }
}

function printSuggestions(report: TopicSuggestionReport, outputPath: string): void {
  const lines = [`Topic ideas for the channel (${report.settings.regions.map((r) => r.code).join(' + ')}):`];
  report.suggestions.forEach((s, i) => {
    const deep = s.deepResearch ? `, full research gap ${s.deepResearch.gapScore}` : '';
    lines.push(`  ${i + 1}. ${s.topic}  [score ${s.score}, ${s.regions.join('+') || 'no region'}, from ${s.sources.join(' + ')}${deep}]`);
    if (s.evidence[0]) lines.push(`       ${s.evidence[0]}`);
  });
  if (report.skippedCovered.length > 0) {
    lines.push(`  Left out as already covered: ${report.skippedCovered.map((s) => s.topic).slice(0, 5).join('; ')}`);
  }
  for (const gap of report.dataGaps) lines.push(`  Note: ${gap}`);
  lines.push(`  Saved to ${path.relative(process.cwd(), outputPath)}`);
  process.stdout.write(`${lines.join('\n')}\n`);
}

function toPositiveInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${flag} must be a whole number (0 or more).`);
  return n;
}

interface ResearchCommandOptions {
  topic?: string;
  suggest?: boolean;
  limit?: string;
  deep?: string;
  seed?: string[];
  regions?: string;
  recentDays?: string;
  cache?: boolean;
  browser?: boolean;
  depth?: string;
  refresh?: boolean;
}

/** Adds `research` and `topics` commands to the CLI. */
export function registerResearchCommands(program: Command): void {
  const research = program
    .command('research')
    .description('Research one topic (--topic) or suggest new topics for the channel (--suggest)')
    .option('-t, --topic <query>', 'Topic to research')
    .option('--suggest', 'Suggest and rank topic ideas for the channel niche', false)
    .option('--limit <n>', 'How many suggestions to show (default from config/research.json)')
    .option('--deep <n>', 'Run full research on the top N suggestions (uses YouTube quota)', '0')
    .option('--seed <phrase...>', 'Seed phrases for --suggest (default from config/research.json)')
    .option('--regions <codes>', 'Comma-separated country codes, e.g. US,GB (default: the target countries in config/channel.json)')
    .option('--recent-days <n>', 'Size of the "recent" window in days (default from config)')
    .option('--no-cache', 'Ignore cached research and cached searches')
    .option('--browser', 'Research in the browser without the YouTube API (writes a brief for the coding agent)', false)
    .option('--depth <level>', 'quick, standard or deep (default from config/research.json)')
    .option('--refresh', 'With --browser: browse again even if fresh browser results are cached', false)
    .action(async (opts: ResearchCommandOptions) => {
      try {
        const regions = opts.regions ? parseRegions(opts.regions) : undefined;
        // Without --regions, research runs in the channel's target countries (config/channel.json).
        const targets = regions ? undefined : profileTargets();
        const recentWindowDays = toPositiveInt(opts.recentDays, '--recent-days') || undefined;
        const depth = parseDepth(opts.depth);
        const hasKey = hasYouTubeApiKey();

        if (opts.suggest) {
          const report = await suggestTopics({
            seeds: opts.seed,
            regions,
            targets,
            recentWindowDays,
            limit: toPositiveInt(opts.limit, '--limit') || undefined,
            deep: toPositiveInt(opts.deep, '--deep'),
          });
          const outputPath = await writeTopicSuggestions(report);
          printSuggestions(report, outputPath);
          if (!hasKey) {
            process.stdout.write(
              '  No YouTube key, so these come from autocomplete and Trends. For small-channel evidence on one idea, run: research --topic "<idea>" --browser\n',
            );
          }
          return;
        }

        if (!opts.topic) {
          logger.error('Pass --topic "<topic>" to research one topic, or --suggest for topic ideas.');
          process.exitCode = 1;
          return;
        }
        const mode = chooseResearchMode({ browser: opts.browser, hasKey });
        if (mode === 'browser') {
          const out = await createBrowserResearchBrief(opts.topic, { regions, targets, recentWindowDays, depth });
          if (out.cachedResults && !opts.refresh && opts.cache !== false) {
            process.stdout.write('Fresh browser results for this topic are cached; scoring them again (pass --refresh to browse again).\n');
            printIngest(await ingestBrowserResearch(out.cachedResults, { regions, targets, recentWindowDays, depth, followupDir: out.dir }));
            return;
          }
          printBrowserBrief(out, opts.browser ? 'asked for' : 'no YouTube API key is set; run npm run setup to add one');
          return;
        }

        const tracker = quotaTrackerFromConfig();
        const check = tracker.check(estimateRunUnits(opts.topic, { regions, targets, recentWindowDays, depth, noCache: opts.cache === false }));
        process.stdout.write(`${check.message}\n`);
        const data = (await createResearchTask(opts.topic, {
          regions,
          targets,
          recentWindowDays,
          depth,
          tracker,
          noCache: opts.cache === false,
          cacheTtlMs: opts.cache === false ? 0 : undefined,
        }).execute()) as ResearchData;
        printResearch(data);
      } catch (error) {
        logger.error({ err: error instanceof Error ? error.message : String(error) }, 'Research failed.');
        process.exitCode = 1;
      }
    });

  research
    .command('ingest <results>')
    .description('Score browser research from a filled results.json (see research --browser)')
    .option('--regions <codes>', 'Comma-separated country codes, e.g. US,GB (default: the target countries in config/channel.json)')
    .option('--recent-days <n>', 'Size of the "recent" window in days (default from config)')
    .option('--depth <level>', 'quick, standard or deep (default from config/research.json)')
    .option('--no-enrich', 'Skip the RSS and caption checks')
    .action(async (results: string, opts: { regions?: string; recentDays?: string; depth?: string; enrich?: boolean }) => {
      try {
        printIngest(
          await ingestBrowserResearch(results, {
            regions: opts.regions ? parseRegions(opts.regions) : undefined,
            targets: opts.regions ? undefined : profileTargets(),
            recentWindowDays: toPositiveInt(opts.recentDays, '--recent-days') || undefined,
            depth: parseDepth(opts.depth),
            enrich: opts.enrich !== false,
          }),
        );
      } catch (error) {
        if (error instanceof BrowserResultsError) {
          process.stderr.write(`${error.message}\nFix these fields in the results file and run the same command again.\n`);
        } else {
          logger.error({ err: error instanceof Error ? error.message : String(error) }, 'Ingest failed.');
        }
        process.exitCode = 1;
      }
    });

  research
    .command('quota')
    .description("Show today's YouTube API quota use (resets at midnight Pacific time)")
    .action(() => {
      const tracker = quotaTrackerFromConfig();
      const byOp = Object.entries(tracker.todayByOp())
        .map(([op, units]) => `${op} ${units}`)
        .join(', ');
      process.stdout.write(
        `YouTube quota today: ${tracker.usedToday()} of ${tracker.settings.dailyLimit} used, ${tracker.remainingToday()} left. Max per run: ${tracker.settings.maxUnitsPerRun}.${byOp ? `\n  By call: ${byOp}` : ''}\n`,
      );
    });

  const topics = program.command('topics').description("Manage the channel's list of covered topics (config/topic_history.json)");

  topics
    .command('list')
    .description('Show topics the channel already covered')
    .action(() => {
      const history = loadTopicHistory();
      const lines = history.topics.map(
        (t, i) => `  ${i + 1}. ${t.title}${t.covered_on ? ` (${t.covered_on})` : ''}${t.keywords?.length ? `  [${t.keywords.join(', ')}]` : ''}`,
      );
      process.stdout.write(`Covered topics (${history.topics.length}):\n${lines.join('\n')}\n`);
    });

  topics
    .command('add <title>')
    .description('Record a topic as covered so research flags repeats of it')
    .option('--keywords <list>', 'Comma-separated phrases that mean the same topic')
    .option('--date <yyyy-mm-dd>', 'When the video went out')
    .option('--url <url>', 'Link to the video')
    .action(async (title: string, opts: { keywords?: string; date?: string; url?: string }) => {
      const added = await addCoveredTopic(title, {
        keywords: opts.keywords?.split(',').map((k) => k.trim()).filter(Boolean),
        coveredOn: opts.date,
        videoUrl: opts.url,
      });
      if (added) {
        logger.info({ title }, 'Added to covered topics.');
      } else {
        logger.warn({ title }, 'That topic is already in the covered list.');
      }
    });
}
