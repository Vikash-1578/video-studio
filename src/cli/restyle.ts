/**
 * Re-picks the Lemo style of every styled scene in an existing scene plan.
 *
 *   npm run restyle -- plans/veriova-wow-signal/scene_plan.json            (prints the picks)
 *   npm run restyle -- plans/veriova-wow-signal/scene_plan.json --write    (saves them into the plan)
 *   npm run restyle -- <plan> --config my-styles.json                      (another style list)
 *
 * The style list and the rules (main style, 3-5 styles a video, weights) live in
 * config/lemo-styles.json. A scene with "lemo_style_locked": true keeps its style.
 */
import path from 'node:path';
import fs from 'fs-extra';
import { validateScenePlan } from '../../schemas/contracts.js';
import { assignLemoStylesToPlan } from '../scripting/styleDirector.js';
import { LEMO_STYLE_CATALOG_PATH, loadLemoStyleCatalog } from '../visual-engine/lemoStyleCatalog.js';

async function main() {
  const args = process.argv.slice(2);
  const planPath = args.find((a) => !a.startsWith('--'));
  if (!planPath) {
    console.error('Usage: npm run restyle -- <scene_plan.json> [--write] [--config <lemo-styles.json>]');
    process.exit(1);
  }
  const configIdx = args.indexOf('--config');
  const configPath = configIdx >= 0 && args[configIdx + 1] ? path.resolve(args[configIdx + 1]) : LEMO_STYLE_CATALOG_PATH;
  const parsed = validateScenePlan(await fs.readJson(path.resolve(planPath)));
  if (!parsed.success) {
    console.error('The scene plan is not valid:', JSON.stringify(parsed.error.issues, null, 2));
    process.exit(1);
  }
  const { plan, report } = assignLemoStylesToPlan(parsed.data, loadLemoStyleCatalog(configPath));
  console.log(`Main style: ${report.main_style}`);
  console.log(`Accent styles: ${report.accent_styles.join(', ') || '(none)'}`);
  for (const d of report.decisions) console.log(`  scene ${String(d.scene_id).padStart(2)}  ${d.style.padEnd(28)} ${d.reason}`);
  if (args.includes('--write')) {
    const check = validateScenePlan(plan);
    if (!check.success) throw new Error('Restyled plan failed validation.');
    await fs.writeJson(path.resolve(planPath), check.data, { spaces: 2 });
    console.log(`Saved to ${planPath}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
