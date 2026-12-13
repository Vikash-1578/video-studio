import { describe, expect, it } from 'vitest';
import {
  GRADE_FILTERS,
  TORN_WIPE_EXPR,
  buildClipBodyArgs,
  buildFinishFilterGraph,
  buildPaperTextureArgs,
  buildTransitionSegmentArgs,
  transitionFrames,
  transitionNeedsSegment,
} from '../src/visual-engine/cinematicFinish.js';
import { pickStylePack } from '../src/visual-engine/stylePack.js';

describe('scene transitions', () => {
  it('passes cuts and match cuts straight through', () => {
    expect(transitionNeedsSegment('cut')).toBe(false);
    expect(transitionNeedsSegment('match_cut')).toBe(false);
    expect(transitionNeedsSegment('torn_wipe')).toBe(true);
    expect(transitionNeedsSegment('paper_push_left')).toBe(true);
  });

  it('keeps total length: segment frames + body frames = clip frames', () => {
    const fps = 30;
    const frames = transitionFrames(0.55, fps);
    expect(frames).toBe(17);
    const seg = buildTransitionSegmentArgs({
      lastFramePng: 'last.png',
      nextClip: 'next.mp4',
      transition: 'torn_wipe',
      frames,
      fps,
      outputPath: 'seg.mp4',
    });
    expect(seg[seg.indexOf('-frames:v') + 1]).toBe('17');
    const graph = seg[seg.indexOf('-filter_complex') + 1];
    expect(graph).toContain('xfade=transition=custom');
    expect(graph).toContain('offset=0');
    expect(graph).toContain(TORN_WIPE_EXPR);
    const body = buildClipBodyArgs({ clip: 'next.mp4', frames, fps, outputPath: 'body.mp4' });
    expect(body.join(' ')).toContain('trim=start_frame=17');
  });

  it('refuses to build a segment for a plain cut', () => {
    expect(() =>
      buildTransitionSegmentArgs({
        lastFramePng: 'a.png',
        nextClip: 'b.mp4',
        transition: 'cut',
        frames: 1,
        fps: 30,
        outputPath: 'c.mp4',
      }),
    ).toThrow();
  });
});

describe('finishing pass', () => {
  it('adds paper texture, the grade and seeded grain without RGB-split or glitch filters', () => {
    const pack = pickStylePack({ videoId: 'finish-test' });
    const graph = buildFinishFilterGraph(pack);
    expect(graph).toContain('blend=all_mode=softlight');
    expect(graph).toContain(GRADE_FILTERS[pack.grade]);
    expect(graph).toContain('[vout]');
    if (pack.grain > 0) expect(graph).toContain(`c0_seed=${pack.seed % 100000}`);
    expect(graph).not.toMatch(/rgbashift|chromashift|glitch/);
  });

  it('renders the texture from a seeded generator', () => {
    const args = buildPaperTextureArgs('fibre_paper', 1234, 'tex.png');
    expect(args).toContain('lavfi');
    expect(args.join(' ')).toContain('all_seed=1234');
    expect(args.at(-1)).toBe('tex.png');
  });
});

describe('frame-exact timing', () => {
  it('re-times trimmed bodies and the finished video by frame count', () => {
    const body = buildClipBodyArgs({ clip: 'c.mp4', frames: 15, fps: 30, outputPath: 'b.mp4' }).join(' ');
    expect(body).toContain('setpts=N/(30*TB)');
    const graph = buildFinishFilterGraph(pickStylePack({ videoId: 'timing' }), 30);
    expect(graph.startsWith('[0:v]setpts=N/(30*TB)')).toBe(true);
  });
});
