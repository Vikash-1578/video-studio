#!/usr/bin/env node
// Installs Lemo-Opuscar (https://github.com/lemomo-ai/lemo-opuscar) into vendor/lemo-opuscar.
// Lemo-Opuscar's code is MIT; its docs are CC BY-NC 4.0 with a film-making exception.
// Films you render with it are yours, commercial use included.
//
// Usage:
//   npm run lemo:setup              # clone (shallow) + npm install
//   npm run lemo:setup -- --update  # git pull an existing checkout, then npm install
//   LEMO_OPUSCAR_PATH=D:\lemo-opuscar npm run lemo:setup   # install somewhere else
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO_URL = 'https://github.com/lemomo-ai/lemo-opuscar.git';
const target = path.resolve(process.env.LEMO_OPUSCAR_PATH || path.join('vendor', 'lemo-opuscar'));
const update = process.argv.includes('--update');
const isWin = process.platform === 'win32';

function run(cmd, args, cwd) {
  console.log(`> ${cmd} ${args.join(' ')}${cwd ? `   (in ${cwd})` : ''}`);
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: isWin });
  if (res.status !== 0) {
    console.error(`Command failed: ${cmd} ${args.join(' ')}`);
    process.exit(res.status ?? 1);
  }
}

const renderer = path.join(target, 'core', 'render', 'video.mjs');
if (!fs.existsSync(renderer)) {
  if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
    console.error(`${target} exists but is not a Lemo-Opuscar checkout. Move it away or set LEMO_OPUSCAR_PATH.`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  run('git', ['clone', '--depth', '1', REPO_URL, target]);
} else if (update) {
  run('git', ['pull', '--ff-only'], target);
} else {
  console.log(`Lemo-Opuscar already present at ${target}`);
}

// three + playwright-core. The browser comes from Puppeteer's Chrome (see lemoAdapter.ts).
run('npm', ['install', '--no-audit', '--no-fund'], target);

console.log(`\nLemo-Opuscar ready at ${target}`);
if (!target.endsWith(path.join('vendor', 'lemo-opuscar'))) {
  console.log(`Add LEMO_OPUSCAR_PATH=${target} to your .env so video-studio finds it.`);
}
console.log('On a VM or remote desktop without a real GPU, set LEMO_ANGLE=swiftshader.');
