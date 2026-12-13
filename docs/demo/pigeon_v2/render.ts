// Renders the multi-engine Pigeon demo and muxes the existing narration.
// Usage: npx tsx docs/demo/pigeon_v2/render.ts   (expects data/demo_project_pigeon_30s_v2/{scene_plan.json,audio,assets})
import fs from 'fs-extra';
import path from 'node:path';
import { renderVideo } from '../../../src/visual-engine/renderer.js';
import { muxVideoAndAudio } from '../../../src/audio/muxer.js';

const id = 'demo_project_pigeon_30s_v2';
const plan = await fs.readJson(path.resolve('data', id, 'scene_plan.json'));
await renderVideo(id, plan);
const out = await muxVideoAndAudio(id);
const dest = path.resolve('data', 'demo_project_pigeon_30s', 'output', 'final_v2.mp4');
await fs.ensureDir(path.dirname(dest));
await fs.copy(out, dest);
console.log('final_v2 ->', dest);
