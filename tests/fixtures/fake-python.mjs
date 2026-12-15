#!/usr/bin/env node
// Stands in for python/venv in tests/voiceStack.test.ts. It looks only at the
// worker's file name and its --manifest, so no GPU, model or Python is needed.
import fs from 'node:fs';
import path from 'node:path';

const [script, ...args] = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const scenario = process.env.FAKE_SCENARIO ?? 'retry-worse';
const log = process.env.FAKE_LOG;
const manifest = JSON.parse(fs.readFileSync(arg('--manifest'), 'utf8'));
const worker = path.basename(script);
if (log) fs.appendFileSync(log, JSON.stringify({ worker, manifest, args }) + '\n');

if (worker === 'tts_worker.py') {
  for (const item of manifest) {
    if (item.phoneme_override && scenario === 'retry-crash') {
      fs.writeFileSync(item.output, 'half-written');
      process.stderr.write('Layer 1 VoxCPM2 failed: CUDA out of memory');
      process.exit(1);
    }
    fs.writeFileSync(item.output, item.phoneme_override ? 'take:retry' : 'take:first');
  }
  process.exit(0);
}
if (worker === 'audio_enhancer.py') process.exit(0);

if (worker === 'qa_worker.py') {
  let failed = 0;
  const entries = manifest.map((item) => {
    const take = fs.readFileSync(item.output, 'utf8').replace('take:', '');
    let similarity = 99;
    if (path.basename(item.output) === 'scene_2.wav') {
      similarity = take === 'first' ? 82 : scenario === 'retry-better' ? 97 : 71;
    }
    const passed = similarity >= 95;
    if (!passed) failed += 1;
    // Written the way Python's json.dumps did for a short clip: bare NaN and -Infinity.
    return `{"output": ${JSON.stringify(path.resolve(item.output))}, "similarity": ${similarity}, "passed": ${passed}, ` +
      `"word_timings": [{"word": "${take}", "start_time": 0.0, "end_time": 0.5}], ` +
      `"earshot": {"lra": NaN, "lufs": -Infinity}}`;
  });
  fs.writeFileSync(arg('--report-out'), `[${entries.join(',\n')}]`);
  process.exit(failed > 0 ? 2 : 0);
}
process.exit(0);
