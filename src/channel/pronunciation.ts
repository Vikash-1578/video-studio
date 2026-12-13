import path from 'node:path';
import fs from 'fs-extra';

export const PRONUNCIATION_PATH = path.resolve(process.cwd(), 'config', 'pronunciation.json');

export function loadLexicon(lexiconPath: string = PRONUNCIATION_PATH): Record<string, string> {
  if (!fs.pathExistsSync(lexiconPath)) return {};
  return fs.readJsonSync(lexiconPath) as Record<string, string>;
}

export function applyLexicon(text: string, lexicon: Record<string, string>): string {
  const entries = Object.entries(lexicon).sort((a, b) => b[0].length - a[0].length);
  let result = text;
  for (const [word, pronunciation] of entries) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), pronunciation);
  }
  return result;
}
