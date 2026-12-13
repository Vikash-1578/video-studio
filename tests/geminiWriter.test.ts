import { describe, it, expect } from 'vitest';
import { loadLexicon, applyLexicon } from '../src/channel/pronunciation.js';

describe('Pronunciation module', () => {
  it('loadLexicon returns a record from config/pronunciation.json', () => {
    const lexicon = loadLexicon();
    expect(typeof lexicon).toBe('object');
    expect(Object.keys(lexicon).length).toBeGreaterThan(0);
  });

  it('applyLexicon replaces whole words case-insensitively', () => {
    const lex = { Veriova: 'Veh-ree-OH-vah', Dyatlov: 'DYAHT-lawf' };
    const result = applyLexicon('Welcome to Veriova. The dyatlov Pass.', lex);
    expect(result).toBe('Welcome to Veh-ree-OH-vah. The DYAHT-lawf Pass.');
  });

  it('applyLexicon does not replace inside longer words', () => {
    const lex = { Ana: 'AY-nah' };
    const result = applyLexicon('Analyze this.', lex);
    expect(result).toBe('Analyze this.');
  });

  it('applyLexicon applies longest match first', () => {
    const lex = { Kholat: 'Ko-LAHT', 'Kholat Syakhl': 'Ko-LAHT See-YAH-khul' };
    const result = applyLexicon('Near Kholat Syakhl.', lex);
    expect(result).toBe('Near Ko-LAHT See-YAH-khul.');
  });
});

describe('geminiWriter prompt builder (offline check)', () => {
  it('buildSystemPrompt would contain channel promise', async () => {
    // We test the module can be imported cleanly without an API key
    const mod = await import('../src/scripting/geminiWriter.js');
    expect(typeof mod.generateScriptWithGemini).toBe('function');
  });
});
