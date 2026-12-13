import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import fs from 'fs-extra';
import { HIGH_RPM_ENGLISH, normalizeCountries } from '../channel/audience.js';
import {
  looksLikeGoogleApiKey,
  maskKey,
  readYouTubeApiKey,
  validateYouTubeKey,
  type KeyCheckResult,
} from '../research/youtubeKey.js';

/**
 * First-time setup: asks for a YouTube Data API key, checks it with one cheap
 * API call and saves it to .env (which is gitignored). Skipping is fine:
 * research then runs in browser mode, done by the coding agent.
 *
 *   npm run setup                      ask in the terminal
 *   npm run setup -- --key <KEY>       non-interactive (coding agents)
 *   npm run setup -- --skip            no key, use browser research
 *   npm run setup -- --check           only check the saved key
 *   npm run setup -- --channel <link>  also read the channel and build its profile
 *   (add --niche "facts, history, mystery" and --targets US,GB,CA,AU to skip those questions;
 *    --timezone <zone> overrides the upload time zone, which otherwise follows the first target country)
 */

export const KEY_HELP = [
  'How to get a free YouTube Data API key (about 5 minutes):',
  '  1. Open https://console.cloud.google.com/ and create a project (or pick one).',
  '  2. Go to APIs & Services > Library, search "YouTube Data API v3" and click Enable.',
  '  3. Go to APIs & Services > Credentials > Create credentials > API key.',
  '  4. Optional but safer: Edit the key > API restrictions > allow only "YouTube Data API v3".',
  '  5. Copy the key (it starts with "AIza").',
  'The free quota is 10,000 units a day; one research run uses about 400.',
].join('\n');

const BROWSER_MODE_NOTE =
  'Without a key, research still works in browser research mode: `npm run cli -- research --topic "<topic>"` writes a brief that your coding agent (Claude Code, Codex, Antigravity) fills by browsing YouTube and Google Trends, then `npm run cli -- research ingest <results.json>` scores it. See AGENTS.md.';

/** Sets KEY=value in .env text: replaces the first KEY= line, or appends one. Other lines are kept as they are. */
export function upsertEnvValue(text: string, key: string, value: string): string {
  const lines = text.length > 0 ? text.split(/\r?\n/) : [];
  const trailingNewline = text.length === 0 || /\r?\n$/.test(text);
  if (trailingNewline && lines[lines.length - 1] === '') lines.pop();
  const pattern = new RegExp(`^\\s*(export\\s+)?${key}\\s*=`);
  const index = lines.findIndex((line) => pattern.test(line));
  if (index >= 0) lines[index] = `${key}=${value}`;
  else lines.push(`${key}=${value}`);
  return `${lines.join('\n')}\n`;
}

function readEnvValue(text: string, key: string): string | undefined {
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*)$`);
  for (const line of text.split(/\r?\n/)) {
    const match = pattern.exec(line);
    if (match) return match[1].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return undefined;
}

export type SetupStatus = 'saved' | 'already_set' | 'skipped' | 'needs_key' | 'not_saved' | 'checked';

export interface SetupOptions {
  key?: string;
  skip?: boolean;
  /** Save even when the key could not be confirmed. */
  force?: boolean;
  /** Only check the saved key; change nothing. */
  check?: boolean;
  cwd?: string;
  isTTY?: boolean;
  out?: (line: string) => void;
  fetchImpl?: typeof fetch;
  /** Asks a question in the terminal (hidden input when secret). */
  ask?: (question: string, secret?: boolean) => Promise<string>;
  /** Channel or video link to onboard after the key step. */
  channel?: string;
  /** What the channel makes videos about, in one line (asked in a terminal when not given). */
  niche?: string;
  /** Upload time zone (IANA); default is the first target country's. */
  timezone?: string;
  /** Countries the videos are made for, e.g. US, GB (asked in a terminal when not given). */
  targets?: string[];
  /** Runs channel onboarding (injected in tests). */
  onboard?: (link: string, extra: OnboardExtra) => Promise<void>;
}

export interface SetupResult {
  status: SetupStatus;
  check?: KeyCheckResult;
  envPath: string;
}

async function ensureEnvFile(cwd: string, out: (line: string) => void): Promise<string> {
  const envPath = path.join(cwd, '.env');
  if (!(await fs.pathExists(envPath))) {
    const example = path.join(cwd, '.env.example');
    if (await fs.pathExists(example)) {
      await fs.copy(example, envPath);
      out('Created .env from .env.example.');
    } else {
      await fs.writeFile(envPath, '');
      out('Created an empty .env.');
    }
  }
  const gitignore = path.join(cwd, '.gitignore');
  const ignored =
    (await fs.pathExists(gitignore)) &&
    (await fs.readFile(gitignore, 'utf8')).split(/\r?\n/).some((l) => /^\/?\.env\s*$/.test(l.trim()));
  if (!ignored) out('Warning: .env is not listed in .gitignore. Add it before committing, so the key never reaches git.');
  return envPath;
}

function defaultAsk(question: string, secret = false): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (secret) {
    // Hide what is typed: print the question once, then swallow echoed characters.
    const rlAny = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    let asked = false;
    rlAny._writeToOutput = (s: string) => {
      if (!asked) {
        rlAny.output.write(s);
        asked = true;
      } else if (s.includes('\n')) {
        rlAny.output.write('\n');
      }
    };
  }
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function saveKey(envPath: string, key: string): Promise<void> {
  const text = await fs.readFile(envPath, 'utf8');
  await fs.writeFile(envPath, upsertEnvValue(text, 'YOUTUBE_API_KEY', key));
}

export interface OnboardExtra {
  niche?: string;
  timezone?: string;
  targets?: string[];
}

/** "us, gb" or "US GB" -> ['US', 'GB']. */
export function parseCountryList(value: string): string[] {
  return normalizeCountries(value.split(/[\s,;]+/));
}

async function defaultOnboard(link: string, extra: OnboardExtra): Promise<void> {
  const { runChannelOnboard } = await import('./channelCommands.js');
  await runChannelOnboard(link, { updateProfile: true, ...extra });
}

/**
 * Runs setup: the key step, then channel onboarding (with --channel, or when
 * asked in a terminal). Never prints the key, only its first and last 4 characters.
 */
export async function runSetup(options: SetupOptions = {}): Promise<SetupResult> {
  const result = await runKeyStep(options);
  if (options.check || result.status === 'not_saved') return result;

  const out = options.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const onboard = options.onboard ?? defaultOnboard;
  const ask = options.ask ?? defaultAsk;
  let link = options.channel?.trim();
  if (!link && isTTY) {
    link = (await ask('Paste your YouTube channel link or any video link from it, to set up your channel profile (Enter to skip): ')).trim();
  }
  let niche = options.niche?.trim();
  if (link && !niche && isTTY) {
    niche = (
      await ask('In one line, what does your channel make videos about? (e.g. facts, history, mystery, science mysteries; Enter to skip): ')
    ).trim();
  }
  let targets = options.targets?.length ? normalizeCountries(options.targets) : undefined;
  if (link && !targets && isTTY) {
    const answer = (
      await ask(
        `Which countries do you want viewers from? Your channel's country is only where you live. Enter for ${HIGH_RPM_ENGLISH.join(', ')} (English markets with high ad pay), or type codes like US,GB: `,
      )
    ).trim();
    if (answer) targets = parseCountryList(answer);
  }
  if (!link) {
    out('Channel profile: run  npm run setup -- --channel <your channel or video link>  any time (or: npm run cli -- channel onboard --url <link>).');
    return result;
  }
  out('');
  out('Setting up the channel profile...');
  try {
    const extra: OnboardExtra = {};
    if (niche) extra.niche = niche;
    if (options.timezone) extra.timezone = options.timezone;
    if (targets?.length) extra.targets = targets;
    await onboard(link, extra);
  } catch (error) {
    out(`Channel onboarding did not finish: ${error instanceof Error ? error.message : String(error)}`);
    out('The key step above is saved. Try again with: npm run cli -- channel onboard --url <link>');
  }
  return result;
}

async function runKeyStep(options: SetupOptions): Promise<SetupResult> {
  const cwd = options.cwd ?? process.cwd();
  const out = options.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const ask = options.ask ?? defaultAsk;
  const fetchImpl = options.fetchImpl ?? fetch;

  const envPath = await ensureEnvFile(cwd, out);
  const existing = readYouTubeApiKey({ YOUTUBE_API_KEY: readEnvValue(await fs.readFile(envPath, 'utf8'), 'YOUTUBE_API_KEY') });

  if (options.check) {
    if (!existing) {
      out('No YouTube API key is saved. Research will run in browser research mode.');
      return { status: 'checked', envPath };
    }
    const check = await validateYouTubeKey(existing, fetchImpl);
    out(`Saved key ${maskKey(existing)}: ${check.message}`);
    return { status: 'checked', check, envPath };
  }

  if (options.skip) {
    out('Skipped the YouTube API key.');
    out(BROWSER_MODE_NOTE);
    out('You can add a key later with: npm run setup');
    return { status: 'skipped', envPath };
  }

  let key = options.key?.trim();
  if (!key && existing) {
    const check = await validateYouTubeKey(existing, fetchImpl);
    if (check.status === 'valid' || check.status === 'valid_quota_exhausted') {
      out(`A YouTube API key is already saved (${maskKey(existing)}). ${check.message}`);
      return { status: 'already_set', check, envPath };
    }
    out(`The saved key ${maskKey(existing)} has a problem: ${check.message}`);
  }

  if (!key) {
    if (!isTTY) {
      out('YouTube Data API key needed for API research (optional).');
      out(KEY_HELP);
      out('Then run:  npm run setup -- --key <YOUR_KEY>');
      out('Or, to go without a key:  npm run setup -- --skip');
      out(BROWSER_MODE_NOTE);
      return { status: 'needs_key', envPath };
    }
    out(KEY_HELP);
    key = await ask('Paste your YouTube Data API key (input hidden), or press Enter to skip: ', true);
    if (!key) {
      out('Skipped the YouTube API key.');
      out(BROWSER_MODE_NOTE);
      return { status: 'skipped', envPath };
    }
  }

  if (!looksLikeGoogleApiKey(key)) {
    out('Note: that does not look like a Google API key (they start with "AIza" and are 39 characters). Checking it anyway.');
  }
  const check = await validateYouTubeKey(key, fetchImpl);
  out(`Key ${maskKey(key)}: ${check.message}`);

  if (!check.saveable && !options.force) {
    out('The key was NOT saved. Fix the problem above and run setup again, or add --force to save it anyway.');
    if (check.status === 'network_error') out('(Use --force if you are offline and sure the key is right.)');
    return { status: 'not_saved', check, envPath };
  }

  await saveKey(envPath, key);
  // So channel onboarding in this same run can use the new key.
  process.env.YOUTUBE_API_KEY = key;
  out(`Saved YOUTUBE_API_KEY to ${path.relative(cwd, envPath) || '.env'} (gitignored, never commit it).`);
  out('Next: npm run cli -- research --suggest   or   npm run cli -- research --topic "<topic>"');
  return { status: 'saved', check, envPath };
}

export function parseSetupArgs(argv: string[]): SetupOptions {
  const options: SetupOptions = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--skip') options.skip = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--check') options.check = true;
    else if (arg === '--key') options.key = argv[++i];
    else if (arg.startsWith('--key=')) options.key = arg.slice('--key='.length);
    else if (arg === '--channel') options.channel = argv[++i];
    else if (arg.startsWith('--channel=')) options.channel = arg.slice('--channel='.length);
    else if (arg === '--niche') options.niche = argv[++i];
    else if (arg.startsWith('--niche=')) options.niche = arg.slice('--niche='.length);
    else if (arg === '--timezone') options.timezone = argv[++i];
    else if (arg.startsWith('--timezone=')) options.timezone = arg.slice('--timezone='.length);
    else if (arg === '--targets') options.targets = parseCountryList(argv[++i] ?? '');
    else if (arg.startsWith('--targets=')) options.targets = parseCountryList(arg.slice('--targets='.length));
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        'Usage: npm run setup [-- --key <KEY> | --skip | --check] [--force] [--channel <channel or video link>] [--niche "<one line>"] [--targets <codes, e.g. US,GB,CA,AU>] [--timezone <zone, e.g. America/New_York>]\n\n' + KEY_HELP + '\n',
      );
      process.exit(0);
    }
  }
  return options;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runSetup(parseSetupArgs(process.argv.slice(2)))
    .then((result) => {
      if (result.status === 'not_saved') process.exitCode = 1;
    })
    .catch((error) => {
      process.stderr.write(`Setup failed: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
