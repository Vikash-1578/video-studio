import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { analyzeTopic, type Idea } from './analyzer';

interface StoredIdea extends Idea {
  status: 'pending';
  id: string;
}

async function main(): Promise<void> {
  const keyword = process.argv[2]?.trim();
  if (!keyword) {
    throw new Error('Provide a topic, for example: npx tsx src/research/hunter.ts "AI tools".');
  }

  const idea = await analyzeTopic(keyword);
  const storedIdea: StoredIdea = {
    ...idea,
    status: 'pending',
    id: `idea_${Date.now()}`,
  };

  const bankPath = resolve(__dirname, '../../data/bank.json');
  await mkdir(dirname(bankPath), { recursive: true });

  const contents = await readFile(bankPath, 'utf8');
  const parsed: unknown = JSON.parse(contents);
  if (!Array.isArray(parsed)) {
    throw new Error('The idea bank must contain a JSON array.');
  }

  parsed.push(storedIdea);
  await writeFile(bankPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');

  const risingQueries =
    idea.topRisingQueries.map(({ query }) => query).join(', ') || 'None';
  console.log(
    `Idea saved. Final Score: ${idea.finalScore.toFixed(2)}. Top Rising Queries: ${risingQueries}`,
  );
}

void main().catch((error: unknown) => {
  console.error('Failed to save the analyzed idea:', error);
  process.exitCode = 1;
});
