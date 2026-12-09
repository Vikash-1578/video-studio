import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Idea } from '../research/analyzer';
import { generateScript } from './writer';

function isIdea(value: unknown): value is Idea {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'title' in value &&
    typeof value.title === 'string' &&
    'keyword' in value &&
    typeof value.keyword === 'string' &&
    'demandScore' in value &&
    typeof value.demandScore === 'number' &&
    'competitionScore' in value &&
    typeof value.competitionScore === 'number' &&
    'trendScore' in value &&
    typeof value.trendScore === 'number' &&
    'finalScore' in value &&
    typeof value.finalScore === 'number' &&
    'topRisingQueries' in value &&
    Array.isArray(value.topRisingQueries) &&
    value.topRisingQueries.every(
      (query) =>
        typeof query === 'object' &&
        query !== null &&
        'query' in query &&
        typeof query.query === 'string' &&
        'value' in query &&
        typeof query.value === 'number' &&
        'formattedValue' in query &&
        typeof query.formattedValue === 'string',
    )
  );
}

async function main(): Promise<void> {
  const bankPath = resolve(__dirname, '../../data/bank.json');
  const scenePlanPath = resolve(__dirname, '../../data/scene_plan.json');
  const contents = await readFile(bankPath, 'utf8');
  const bank: unknown = JSON.parse(contents);

  if (!Array.isArray(bank) || bank.length === 0) {
    throw new Error('The idea bank must contain at least one idea.');
  }

  const idea: unknown = bank[0];
  if (!isIdea(idea)) {
    throw new Error('The first entry in the idea bank is not a valid idea.');
  }

  const script = await generateScript(idea);
  await writeFile(scenePlanPath, `${JSON.stringify(script, null, 2)}\n`, 'utf8');
  console.log(
    `Generated ${script.scenes.length} scenes and saved them to ${scenePlanPath}.`,
  );
}

void main().catch((error: unknown) => {
  console.error('Failed to generate the scene plan:', error);
  process.exitCode = 1;
});
