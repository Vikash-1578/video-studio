import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { RenderPlanData } from './renderer';
import { renderFinalVideo } from './renderer';

function isRenderPlanData(value: unknown): value is RenderPlanData {
  return (
    typeof value === 'object' &&
    value !== null &&
    'scenes' in value &&
    Array.isArray(value.scenes) &&
    value.scenes.every(
      (scene) =>
        typeof scene === 'object' &&
        scene !== null &&
        'on_screen_text' in scene &&
        typeof scene.on_screen_text === 'string' &&
        'narration_text' in scene &&
        typeof scene.narration_text === 'string' &&
        'duration_seconds' in scene &&
        typeof scene.duration_seconds === 'number' &&
        Number.isFinite(scene.duration_seconds) &&
        scene.duration_seconds > 0 &&
        (!('layout_type' in scene) ||
          scene.layout_type === 'title_card' ||
          scene.layout_type === 'split_screen' ||
          scene.layout_type === 'bullet_points'),
    )
  );
}

async function main(): Promise<void> {
  const planPath = resolve(__dirname, '../../data/scene_plan.json');
  const planContents = await readFile(planPath, 'utf8');
  const plan: unknown = JSON.parse(planContents);

  if (!isRenderPlanData(plan)) {
    throw new Error(
      'The scene plan must contain scenes with on_screen_text, narration_text, and positive duration_seconds.',
    );
  }

  const outputPath = await renderFinalVideo(plan);
  console.log(`Rendered full video to ${outputPath}.`);
}

void main().catch((error: unknown) => {
  console.error('Failed to render the full video:', error);
  process.exitCode = 1;
});