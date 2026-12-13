import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CaptionTreatmentSchema,
  ColorGradeSchema,
  PacingSchema,
  StyleHistorySchema,
  type StyleHistory,
} from '../schemas/contracts.js';
import { GRADE_FILTERS } from '../src/visual-engine/cinematicFinish.js';
import { PACING_PROFILES, pacingDirectives } from '../src/visual-engine/ghostEditorStyles.js';
import {
  buildSceneDirectives,
  pickStylePack,
  planSceneStyles,
} from '../src/visual-engine/stylePack.js';

function packs(count: number) {
  const history: StyleHistory = { entries: [] };
  for (let i = 0; i < count; i += 1) {
    const pack = pickStylePack({ videoId: `ghost-${i}`, history });
    history.entries.push({ video_id: `ghost-${i}`, created_at: new Date(0).toISOString(), pack });
  }
  return history.entries.map((e) => e.pack);
}

describe('Ghost Editor pacing and caption styles', () => {
  const all = packs(40);

  it('gives every pack a caption that suits its pacing', () => {
    for (const pack of all) {
      expect(PACING_PROFILES[pack.pacing].captions).toContain(pack.caption);
      for (const t of pack.transitions) expect(PACING_PROFILES[pack.pacing].transitions).toContain(t);
    }
  });

  it('uses every pacing and every new caption style across 40 videos', () => {
    const pacings = new Set(all.map((p) => p.pacing));
    expect(pacings.size).toBe(PacingSchema.options.length);
    const captions = new Set(all.map((p) => p.caption));
    for (const c of ['editorial_blur', 'serif_keyword', 'highlight_wipe', 'word_land'] as const) {
      expect(captions.has(c)).toBe(true);
    }
  });

  it('keeps Kinetic doc to hard cuts with a beat every 1.25 s', () => {
    const kinetic = all.find((p) => p.pacing === 'kinetic_doc');
    expect(kinetic).toBeDefined();
    const scenes = Array.from({ length: 10 }, (_, i) => ({ scene_id: i + 1, duration: 4 }));
    for (const s of planSceneStyles(kinetic!, scenes)) {
      expect(['cut', 'match_cut']).toContain(s.transition_in);
      expect(s.transition_seconds).toBe(0);
    }
    const d = buildSceneDirectives(kinetic!, planSceneStyles(kinetic!, scenes)[0]);
    expect(d.pacing).toEqual(pacingDirectives('kinetic_doc'));
    expect(d.pacing.beat).toBe(1.25);
  });

  it('reads an older history entry without pacing as steady', () => {
    const [pack] = packs(1);
    const { pacing: _drop, ...old } = pack;
    const parsed = StyleHistorySchema.parse({
      entries: [{ video_id: 'old', created_at: new Date(0).toISOString(), pack: old }],
    });
    expect(parsed.entries[0].pack.pacing).toBe('steady');
  });

  it('has a grade filter for every grade and a template class for every caption', () => {
    for (const g of ColorGradeSchema.options) expect(GRADE_FILTERS[g]).toBeTruthy();
    const html = readFileSync(
      path.resolve(process.cwd(), 'src/visual-engine/templates/scene.html'),
      'utf8',
    );
    for (const c of CaptionTreatmentSchema.options) expect(html).toContain(`${c}: 'cap-`);
    expect(html).toContain('function renderStyledCaption');
    expect(html).toContain('function punchAt');
  });
});
