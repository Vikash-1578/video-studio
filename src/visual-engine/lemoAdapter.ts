import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import fs from 'fs-extra';
import puppeteer from 'puppeteer';
import type { Scene } from '../../schemas/contracts.js';
import { logger } from '../utils/logger.js';
import { buildPaperCollageHtml, PAPER_COLLAGE_STYLE, type PaperCollageData } from './paperCollage.js';
import { findLemoStyle, loadLemoStyleCatalog, type LemoStyleEntry } from './lemoStyleCatalog.js';
import { buildLemoStylePageHtml, type LemoStylePageData } from './lemoStylePage.js';

export interface LemoRenderScene extends Pick<
  Scene,
  'scene_id' | 'on_screen_text' | 'narration_text' | 'director_notes'
> {
  duration_seconds?: number;
  lemo_style?: string;
  visual_type?: string;
  visual_data?: Record<string, unknown>;
  beats?: Scene['beats'];
  word_timings?: Scene['word_timings'];
}

/** Where `npm run lemo:setup` installs the library (git-ignored). */
export const VENDORED_LEMO_DIR = path.resolve(process.cwd(), 'vendor', 'lemo-opuscar');

const DEFAULT_LEMO_CANDIDATES = [
  VENDORED_LEMO_DIR,
  path.join(os.homedir(), 'lemo-opuscar'),
  path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', 'lemo-opuscar'),
];

/** The repo's own Lemo styles (style.json + STYLE.md), kept outside the library. */
export const REPO_LEMO_STYLES_DIR = path.resolve(process.cwd(), 'assets', 'lemo-styles');

/** Scenes drawn with the channel's paper-collage page instead of the generic Lemo scene. */
export function isPaperCollageScene(scene: Pick<LemoRenderScene, 'visual_type' | 'lemo_style'>): boolean {
  return (scene.visual_type ?? '').toLowerCase() === 'vox_collage' || scene.lemo_style === PAPER_COLLAGE_STYLE;
}

/** Default Lemo style for a scene that names none. */
export function defaultLemoStyle(scene: Pick<LemoRenderScene, 'visual_type' | 'lemo_style'>): string {
  if (scene.lemo_style) return scene.lemo_style;
  return isPaperCollageScene(scene) ? PAPER_COLLAGE_STYLE : 'satellite-briefing';
}

async function readStyleMeta(lemoDir: string, slug: string): Promise<{ slug: string; en?: string; category_en?: string }> {
  for (const candidate of [path.join(REPO_LEMO_STYLES_DIR, slug, 'style.json'), path.join(lemoDir, 'styles', slug, 'style.json')]) {
    if (!(await fs.pathExists(candidate))) continue;
    try {
      return { slug, ...(await fs.readJson(candidate)) };
    } catch {
      // Fall back to the slug if style.json cannot be read
    }
  }
  return { slug };
}

/**
 * Writes a paper-collage film into `filmDir`: copies the hero image next to the page
 * (Lemo serves the film folder, so the page loads it by file name) and writes index.html.
 */
export async function writePaperCollageFilm(
  scene: LemoRenderScene,
  durationSeconds: number,
  filmDir: string,
  size: { width: number; height: number } = { width: 1920, height: 1080 },
): Promise<string> {
  await fs.ensureDir(filmDir);
  const vd = (scene.visual_data ?? {}) as Record<string, unknown>;
  const data: PaperCollageData = { ...(vd as PaperCollageData) };
  const heroImage = typeof vd.heroImage === 'string' ? vd.heroImage.trim() : '';
  if (heroImage) {
    const src = path.resolve(heroImage);
    if (await fs.pathExists(src)) {
      const heroFile = `hero${path.extname(src).toLowerCase() || '.png'}`;
      await fs.copy(src, path.join(filmDir, heroFile));
      data.heroFile = heroFile;
    } else {
      logger.warn({ sceneId: scene.scene_id, heroImage }, 'Hero image not found; drawing the paper card without it.');
    }
  }
  const html = buildPaperCollageHtml(data, durationSeconds, { ...size, seed: 23 + Number(scene.scene_id || 0) });
  const indexPath = path.join(filmDir, 'index.html');
  await fs.writeFile(indexPath, html, 'utf8');
  return indexPath;
}

/**
 * The catalog entry a scene is drawn with on the style page, or undefined when the
 * scene is paper collage or names a style the catalog does not know (those keep the
 * older generic Lemo scene).
 */
export function resolveSceneStyleEntry(
  scene: Pick<LemoRenderScene, 'visual_type' | 'lemo_style'>,
): LemoStyleEntry | undefined {
  if (isPaperCollageScene(scene)) return undefined;
  return findLemoStyle(loadLemoStyleCatalog(), defaultLemoStyle(scene));
}

/**
 * Writes a style-page film into `filmDir` for any catalog style: copies the hero image
 * next to the page and writes index.html with the style's treatment and palette.
 */
export async function writeLemoStyleFilm(
  scene: LemoRenderScene,
  style: LemoStyleEntry,
  durationSeconds: number,
  filmDir: string,
  size: { width: number; height: number } = { width: 1920, height: 1080 },
): Promise<string> {
  await fs.ensureDir(filmDir);
  const vd = (scene.visual_data ?? {}) as Record<string, unknown>;
  const data: LemoStylePageData = {
    caption: typeof vd.caption === 'string' && vd.caption.trim() ? vd.caption : scene.on_screen_text ?? '',
    subcaption: typeof vd.subcaption === 'string' ? vd.subcaption : undefined,
    credit: typeof vd.credit === 'string' ? vd.credit : undefined,
    accentColor: typeof vd.styleAccent === 'string' ? vd.styleAccent : undefined,
    animateSeconds: typeof vd.animateSeconds === 'number' ? vd.animateSeconds : undefined,
  };
  const heroImage = typeof vd.heroImage === 'string' ? vd.heroImage.trim() : '';
  if (heroImage) {
    const src = path.resolve(heroImage);
    if (await fs.pathExists(src)) {
      const heroFile = `hero${path.extname(src).toLowerCase() || '.png'}`;
      await fs.copy(src, path.join(filmDir, heroFile));
      data.heroFile = heroFile;
    } else {
      logger.warn({ sceneId: scene.scene_id, heroImage }, 'Hero image not found; drawing the style page without it.');
    }
  }
  const html = buildLemoStylePageHtml(style, data, durationSeconds, { ...size, seed: 31 + Number(scene.scene_id || 0) });
  const indexPath = path.join(filmDir, 'index.html');
  await fs.writeFile(indexPath, html, 'utf8');
  return indexPath;
}

function hasLemoRenderer(dir: string): Promise<boolean> {
  return fs.pathExists(path.join(dir, 'core', 'render', 'video.mjs'));
}

/**
 * Finds a local Lemo-Opuscar checkout (https://github.com/lemomo-ai/lemo-opuscar).
 * Order: LEMO_OPUSCAR_PATH, LEMO_OPUSCAR_DIR (older name), vendor/lemo-opuscar,
 * ~/lemo-opuscar, then the old scratch folder. Returns null when none is found.
 */
export async function findLemoOpuscarDir(): Promise<string | null> {
  for (const envName of ['LEMO_OPUSCAR_PATH', 'LEMO_OPUSCAR_DIR'] as const) {
    const envDir = process.env[envName];
    if (!envDir) continue;
    if (await hasLemoRenderer(envDir)) return path.resolve(envDir);
    logger.warn({ envName, envDir }, 'Lemo-Opuscar path is set but core/render/video.mjs is missing there.');
  }

  for (const candidate of DEFAULT_LEMO_CANDIDATES) {
    if (await hasLemoRenderer(candidate)) return candidate;
  }
  return null;
}

export async function resolveLemoOpuscarDir(): Promise<string> {
  const dir = await findLemoOpuscarDir();
  if (dir) return dir;
  throw new Error(
    'Lemo-Opuscar library not found. Run `npm run lemo:setup`, or set LEMO_OPUSCAR_PATH to a lemo-opuscar checkout.',
  );
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type LemoFamily = 'lighttable' | 'satellite' | 'editorial' | 'cyber3d';

function resolveLemoFamily(slug: string): LemoFamily {
  const s = slug.toLowerCase();
  if (s.includes('lighttable') || s.includes('blueprint') || s.includes('archive') || s.includes('dossier')) {
    return 'lighttable';
  }
  if (s.includes('satellite') || s.includes('briefing') || s.includes('radar') || s.includes('orbit')) {
    return 'satellite';
  }
  if (s.includes('watercolor') || s.includes('paper') || s.includes('ink') || s.includes('editorial') || s.includes('chalk')) {
    return 'editorial';
  }
  return 'cyber3d';
}

function resolveTimedBeats(scene: LemoRenderScene, durationSeconds: number) {
  const beats = Array.isArray(scene.beats) ? scene.beats : [];
  const timings = Array.isArray(scene.word_timings) ? scene.word_timings : [];
  if (beats.length === 0) {
    return [
      { t: 0, callout: scene.on_screen_text, action: 'camera_shift' },
      { t: Number((durationSeconds * 0.45).toFixed(2)), callout: 'LIVE CODE TELEMETRY', action: 'zoom_punch' },
      { t: Number((durationSeconds * 0.78).toFixed(2)), callout: '1080P DETERMINISTIC', action: 'highlight_callout' },
    ];
  }

  return beats.map((b, idx) => {
    let t = typeof b.at_second === 'number' ? b.at_second : (idx / beats.length) * durationSeconds;
    if (b.trigger_word && timings.length > 0) {
      const needle = b.trigger_word.toLowerCase().replace(/[^a-z0-9]/g, '');
      const hit = timings.find((w) => {
        const clean = w.word.toLowerCase().replace(/[^a-z0-9]/g, '');
        return clean === needle || (needle.length >= 4 && clean.includes(needle));
      });
      if (hit) t = hit.start_time;
    }
    return {
      t: Number(Math.min(durationSeconds - 0.3, Math.max(0, t)).toFixed(2)),
      callout: b.callout || scene.on_screen_text,
      action: b.visual_action,
    };
  });
}

function buildLemoSceneHtml(
  scene: LemoRenderScene,
  durationSeconds: number,
  styleMeta: { slug: string; en?: string; category_en?: string },
): string {
  const family = resolveLemoFamily(styleMeta.slug);
  const heading = escapeHtml(
    String(scene.visual_data?.heading ?? scene.on_screen_text ?? 'LEMO-OPUSCAR'),
  );
  const subtitle = escapeHtml(
    String(scene.visual_data?.subtitle ?? scene.narration_text ?? ''),
  );
  const badge = escapeHtml(`${styleMeta.en ?? styleMeta.slug} • ${styleMeta.category_en ?? 'CODE FILM'}`);
  const beatsJson = JSON.stringify(resolveTimedBeats(scene, durationSeconds));
  const timingsJson = JSON.stringify(scene.word_timings ?? []);
  const narrationJson = JSON.stringify(scene.narration_text ?? '');

  const palette =
    family === 'editorial'
      ? { bg: '#f3efe4', fg: '#15171a', accent: '#c2410c', sub: '#475569', plate: 'rgba(255,255,255,0.86)' }
      : family === 'lighttable'
        ? { bg: '#0b111c', fg: '#f8fafc', accent: '#ff5a1f', sub: '#94a3b8', plate: 'rgba(15,23,42,0.88)' }
        : { bg: '#050912', fg: '#f8fafc', accent: '#38bdf8', sub: '#94a3b8', plate: 'rgba(10,16,30,0.84)' };

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${heading}</title>
    <style>
      * { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        width: 1920px;
        height: 1080px;
        overflow: hidden;
        background: ${palette.bg};
        color: ${palette.fg};
        font-family: 'Inter', system-ui, -apple-system, sans-serif;
      }
      canvas {
        position: absolute;
        inset: 0;
        width: 1920px;
        height: 1080px;
      }
      #canvas-2d { z-index: 2; pointer-events: none; }
      #hud {
        position: relative;
        z-index: 4;
        width: 100%;
        height: 100%;
        padding: 64px 96px 136px 96px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
      }
      .top-bar {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .pill {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        padding: 10px 22px;
        border-radius: 999px;
        border: 1.5px solid ${palette.accent};
        color: ${palette.accent};
        font-family: 'JetBrains Mono', monospace;
        font-size: 18px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        background: ${palette.plate};
      }
      .beat-pill {
        padding: 10px 20px;
        border-radius: 10px;
        background: ${palette.plate};
        border-left: 4px solid ${palette.accent};
        font-family: 'JetBrains Mono', monospace;
        font-size: 18px;
        font-weight: 700;
        color: ${palette.fg};
        letter-spacing: 0.06em;
      }
      .center {
        max-width: 980px;
        padding: 36px 42px;
        border-radius: 20px;
        background: ${family === 'editorial' ? 'rgba(255,255,255,0.72)' : 'rgba(8,14,26,0.68)'};
        border: 1px solid ${family === 'editorial' ? 'rgba(21,23,26,0.14)' : 'rgba(148,163,184,0.22)'};
        backdrop-filter: blur(8px);
      }
      h1 {
        margin: 0 0 18px 0;
        font-size: 74px;
        font-weight: 900;
        line-height: 1.06;
        letter-spacing: -0.03em;
      }
      .accent-rule {
        height: 4px;
        width: 140px;
        background: ${palette.accent};
        margin-bottom: 20px;
        border-radius: 4px;
      }
      p {
        margin: 0;
        font-size: 29px;
        line-height: 1.42;
        color: ${palette.sub};
      }
      .meta-row {
        display: flex;
        justify-content: space-between;
        font-family: 'JetBrains Mono', monospace;
        font-size: 17px;
        color: ${palette.sub};
        letter-spacing: 0.1em;
      }
      #caption-strip {
        position: absolute;
        left: 50%;
        bottom: 42px;
        transform: translateX(-50%);
        z-index: 6;
        padding: 12px 26px;
        border-radius: 12px;
        background: rgba(6, 9, 15, 0.88);
        border: 1px solid rgba(255,255,255,0.15);
        font-size: 27px;
        font-weight: 700;
        color: #cbd5e1;
        white-space: nowrap;
      }
      .cw { margin: 0 6px; display: inline-block; }
      .cw.on { color: #fbbf24; transform: scale(1.06); }
    </style>
  </head>
  <body>
    <canvas id="gl"></canvas>
    <canvas id="canvas-2d" width="1920" height="1080"></canvas>
    <div id="hud">
      <div class="top-bar">
        <div class="pill">${badge}</div>
        <div class="beat-pill" id="beat-badge">${escapeHtml(scene.on_screen_text)}</div>
      </div>
      <div class="center" id="copy">
        <h1>${heading}</h1>
        <div class="accent-rule" id="accent-bar"></div>
        <p>${subtitle}</p>
      </div>
      <div class="meta-row">
        <span id="telemetry-left">LEMO ENGINE // ${family.toUpperCase()}</span>
        <span id="telemetry-right">FRAME 0000 • 1920x1080</span>
      </div>
    </div>
    <div id="caption-strip"></div>

    <script type="importmap">
      {
        "imports": {
          "three": "/node_modules/three/build/three.module.js",
          "three/addons/": "/node_modules/three/examples/jsm/"
        }
      }
    </script>
    <script type="module">
      import * as THREE from 'three';
      import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

      const DUR = ${durationSeconds};
      const FAMILY = ${JSON.stringify(family)};
      const BEATS = ${beatsJson};
      const TIMINGS = ${timingsJson};
      const NARRATION = ${narrationJson};
      const ACCENT = '${palette.accent}';

      const canvas = document.getElementById('gl');
      const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
      renderer.setSize(1920, 1080, false);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(42, 1920 / 1080, 0.1, 120);
      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environmentIntensity = FAMILY === 'cyber3d' ? 0.45 : 0.25;

      // Lighting rig (3dviz-pro-max studio ratio)
      const key = new THREE.DirectionalLight(0xffffff, 2.4);
      key.position.set(5, 7, 6);
      const rim = new THREE.DirectionalLight(ACCENT, 1.9);
      rim.position.set(-6, 4, -5);
      scene.add(key, rim, new THREE.AmbientLight(0xffffff, 0.45));

      const worldGroup = new THREE.Group();
      worldGroup.position.set(2.35, -0.1, -0.6);
      scene.add(worldGroup);

      const cyberPillars = [];
      let globeMesh = null;
      let reticleRing = null;

      if (FAMILY === 'satellite') {
        const globeGeo = new THREE.SphereGeometry(1.55, 36, 28);
        const globeMat = new THREE.MeshStandardMaterial({
          color: 0x0f172a,
          roughness: 0.35,
          metalness: 0.7,
        });
        globeMesh = new THREE.Mesh(globeGeo, globeMat);
        const wire = new THREE.LineSegments(
          new THREE.WireframeGeometry(new THREE.SphereGeometry(1.57, 24, 16)),
          new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.48 }),
        );
        globeMesh.add(wire);
        worldGroup.add(globeMesh);

        reticleRing = new THREE.Mesh(
          new THREE.TorusGeometry(2.15, 0.03, 16, 120),
          new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.75 }),
        );
        worldGroup.add(reticleRing);
      } else if (FAMILY === 'cyber3d') {
        const boxGeo = new THREE.BoxGeometry(0.28, 1.0, 0.28);
        for (let gx = -3; gx <= 3; gx++) {
          for (let gz = -3; gz <= 3; gz++) {
            const dist = Math.hypot(gx, gz);
            const h = 0.4 + Math.max(0, 3.8 - dist) * 0.65;
            const mat = new THREE.MeshStandardMaterial({
              color: (gx + gz) % 2 === 0 ? 0x0f172a : 0x1e293b,
              metalness: 0.82,
              roughness: 0.2,
              emissive: dist < 1.8 ? 0x38bdf8 : 0x0ea5e9,
              emissiveIntensity: dist < 1.8 ? 0.55 : 0.15,
            });
            const m = new THREE.Mesh(boxGeo, mat);
            m.position.set(gx * 0.46, -0.9 + h * 0.5, gz * 0.46);
            m.scale.y = h;
            worldGroup.add(m);
            cyberPillars.push({ mesh: m, baseH: h, phase: gx * 0.7 + gz * 0.9 });
          }
        }
        reticleRing = new THREE.Mesh(
          new THREE.TorusGeometry(2.35, 0.025, 16, 120),
          new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.6 }),
        );
        reticleRing.rotation.x = Math.PI * 0.48;
        worldGroup.add(reticleRing);
      } else {
        // Lighttable / Editorial subtle spatial geometry
        const slab = new THREE.Mesh(
          new THREE.BoxGeometry(2.8, 1.8, 0.08),
          new THREE.MeshStandardMaterial({
            color: FAMILY === 'editorial' ? 0xe7dfd1 : 0x131d2f,
            roughness: 0.4,
            metalness: 0.35,
          }),
        );
        worldGroup.add(slab);
      }

      const ctx2d = document.getElementById('canvas-2d').getContext('2d');
      const copyEl = document.getElementById('copy');
      const beatBadge = document.getElementById('beat-badge');
      const accentBar = document.getElementById('accent-bar');
      const telLeft = document.getElementById('telemetry-left');
      const telRight = document.getElementById('telemetry-right');
      const capEl = document.getElementById('caption-strip');

      const words = NARRATION.trim().split(/\\s+/).filter(Boolean);
      const segSize = 5;

      function renderCaptions(t) {
        if (!words.length) { capEl.style.display = 'none'; return; }
        capEl.style.display = 'block';
        const useReal = TIMINGS.length >= words.length && TIMINGS.length > 0;
        let activeIdx = Math.min(words.length - 1, Math.floor((t / DUR) * words.length));
        if (useReal) {
          const found = TIMINGS.findIndex((w) => t >= w.start_time && t <= w.end_time);
          if (found >= 0) activeIdx = found;
          else {
            const past = TIMINGS.filter((w) => t >= w.start_time).length;
            activeIdx = Math.max(0, Math.min(words.length - 1, past - 1));
          }
        }
        const chunkStart = Math.floor(activeIdx / segSize) * segSize;
        const slice = words.slice(chunkStart, chunkStart + segSize);
        capEl.innerHTML = slice.map((w, k) => {
          const isOn = chunkStart + k === activeIdx;
          return '<span class="cw' + (isOn ? ' on' : '') + '">' + w.replace(/</g, '&lt;') + '</span>';
        }).join('');
      }

      function draw2DOverlay(t, beatIdx, beatProgress) {
        ctx2d.clearRect(0, 0, 1920, 1080);
        // Subtle lighttable / editorial glow so backdrop isn't completely empty at t=0
        if (FAMILY === 'lighttable') {
          ctx2d.strokeStyle = 'rgba(148, 163, 184, 0.08)';
          ctx2d.lineWidth = 1;
          for (let gx = 120; gx < 1920; gx += 120) {
            ctx2d.beginPath(); ctx2d.moveTo(gx, 0); ctx2d.lineTo(gx, 1080); ctx2d.stroke();
          }
          for (let gy = 120; gy < 1080; gy += 120) {
            ctx2d.beginPath(); ctx2d.moveTo(0, gy); ctx2d.lineTo(1920, gy); ctx2d.stroke();
          }
        }
        if (FAMILY === 'lighttable') {
          const lx = 1150 + Math.sin(t * 0.7) * 210;
          const ly = 480 + Math.cos(t * 0.55) * 140;
          ctx2d.strokeStyle = 'rgba(255, 90, 31, 0.85)';
          ctx2d.lineWidth = 3;
          ctx2d.beginPath();
          ctx2d.arc(lx, ly, 128, 0, Math.PI * 2);
          ctx2d.stroke();
          ctx2d.strokeStyle = 'rgba(255, 90, 31, 0.35)';
          ctx2d.lineWidth = 1.5;
          ctx2d.beginPath();
          ctx2d.moveTo(lx - 170, ly); ctx2d.lineTo(lx + 170, ly);
          ctx2d.moveTo(lx, ly - 170); ctx2d.lineTo(lx, ly + 170);
          ctx2d.stroke();
        } else if (FAMILY === 'satellite') {
          const rx = 1360 + Math.sin(t * 0.65) * 90;
          const ry = 510 + Math.cos(t * 0.8) * 70;
          ctx2d.strokeStyle = 'rgba(245, 158, 11, 0.85)';
          ctx2d.lineWidth = 2;
          ctx2d.strokeRect(rx - 70, ry - 70, 140, 140);
          ctx2d.beginPath();
          ctx2d.moveTo(920, 520);
          ctx2d.lineTo(rx - 70, ry);
          ctx2d.stroke();
        } else if (FAMILY === 'editorial') {
          ctx2d.strokeStyle = 'rgba(194, 65, 12, 0.32)';
          ctx2d.lineWidth = 2;
          const sweepX = (t / DUR) * 1820;
          ctx2d.beginPath();
          ctx2d.moveTo(60, 910);
          ctx2d.lineTo(60 + sweepX, 910);
          ctx2d.stroke();
        }
        // Subtle beat flash ring on frame transition
        if (beatProgress < 0.35) {
          const alpha = (1 - beatProgress / 0.35) * 0.25;
          ctx2d.strokeStyle = ACCENT;
          ctx2d.globalAlpha = alpha;
          ctx2d.lineWidth = 3;
          ctx2d.strokeRect(36, 36, 1848, 1008);
          ctx2d.globalAlpha = 1;
        }
      }

      window.DUR = DUR;
      window.render = (t) => {
        const p = Math.min(1, Math.max(0, t / DUR));
        let beatIdx = 0;
        for (let i = 0; i < BEATS.length; i++) {
          if (t >= BEATS[i].t) beatIdx = i;
        }
        const activeBeat = BEATS[beatIdx] || { t: 0, callout: '', action: 'camera_shift' };
        const beatProgress = Math.max(0, t - activeBeat.t);

        beatBadge.textContent = String(activeBeat.callout || 'LIVE BEAT').slice(0, 38);
        accentBar.style.width = (120 + Math.min(220, beatProgress * 110)) + 'px';

        // Multi-beat zoom punch envelope
        const punch = beatProgress < 0.45 ? Math.sin((beatProgress / 0.45) * Math.PI) * 0.24 : 0;
        camera.position.set(
          Math.sin(p * Math.PI * 0.8 + beatIdx * 0.4) * 0.55,
          0.75 + Math.cos(p * Math.PI * 0.6) * 0.25,
          5.6 - p * 0.75 - punch,
        );
        camera.lookAt(1.3, 0.0, -0.3);

        if (globeMesh) {
          globeMesh.rotation.y = p * Math.PI * 1.4;
          globeMesh.rotation.x = 0.22 + Math.sin(p * Math.PI) * 0.14;
        }
        if (reticleRing) {
          reticleRing.rotation.z = p * Math.PI * 2.0;
          reticleRing.rotation.y = Math.sin(p * Math.PI * 1.5) * 0.45;
        }
        for (const item of cyberPillars) {
          const wave = 0.75 + 0.35 * Math.sin(t * 2.1 + item.phase);
          item.mesh.scale.y = item.baseH * wave;
          item.mesh.position.y = -0.9 + item.mesh.scale.y * 0.5;
        }
        worldGroup.rotation.y = p * 0.55 + beatIdx * 0.18;

        const fadeIn = Math.min(1, t / 0.45);
        const fadeOut = Math.min(1, (DUR - t) / 0.3);
        const scaleCard = 1 + (beatProgress < 0.35 ? Math.sin((beatProgress / 0.35) * Math.PI) * 0.018 : 0);
        copyEl.style.opacity = String(Math.max(0, Math.min(fadeIn, fadeOut)));
        copyEl.style.transform = \`translateY(\${(1 - fadeIn) * 18}px) scale(\${scaleCard})\`;

        telLeft.textContent = \`BEAT \${beatIdx + 1}/\${BEATS.length} • \${String(activeBeat.action).toUpperCase()}\`;
        telRight.textContent = \`\${t.toFixed(2)}s / \${DUR.toFixed(2)}s • 1920x1080\`;

        renderCaptions(t);
        draw2DOverlay(t, beatIdx, beatProgress);
        renderer.render(scene, camera);
      };

      window.render(0);
      window.READY = true;
    </script>
  </body>
</html>`;
}

function runNodeProcess(
  command: string,
  args: string[],
  cwd: string,
  envExtra: Record<string, string>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...envExtra },
    });

    let stderr = '';
    child.stderr.on('data', (c: Buffer) => {
      stderr += c.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Process exited with code ${code}: ${stderr.slice(-600)}`));
    });
  });
}

/**
 * Renders a scene using the local Lemo-Opuscar WebGL/Three.js renderer (`core/render/video.mjs`).
 */
export async function renderLemoSceneClip(
  videoId: string,
  scene: LemoRenderScene,
  durationSeconds: number,
  outputClipPath: string,
): Promise<string> {
  const lemoDir = await resolveLemoOpuscarDir();
  const styleEntry = resolveSceneStyleEntry(scene);
  // The paper-collage page and the style page are plain canvas 2D; only the generic Lemo scene needs three.js.
  if (
    !isPaperCollageScene(scene) &&
    !styleEntry &&
    !(await fs.pathExists(path.join(lemoDir, 'node_modules', 'three', 'build', 'three.module.js')))
  ) {
    throw new Error(
      `Lemo-Opuscar at ${lemoDir} has no node_modules/three. Run \`npm install\` inside it (or \`npm run lemo:setup\`).`,
    );
  }
  const customFilmDir =
    typeof scene.visual_data?.filmDir === 'string'
      ? path.resolve(scene.visual_data.filmDir)
      : null;

  let targetFilmDir = customFilmDir;
  if (!targetFilmDir) {
    targetFilmDir = path.resolve(
      process.cwd(),
      'data',
      videoId,
      'clips',
      `lemo_scene_${scene.scene_id}`,
    );
    await fs.ensureDir(targetFilmDir);

    if (isPaperCollageScene(scene)) {
      await writePaperCollageFilm(scene, durationSeconds, targetFilmDir);
    } else if (styleEntry) {
      await writeLemoStyleFilm(scene, styleEntry, durationSeconds, targetFilmDir);
    } else {
      const styleMeta = await readStyleMeta(lemoDir, defaultLemoStyle(scene));
      const html = buildLemoSceneHtml(scene, durationSeconds, styleMeta);
      await fs.writeFile(path.join(targetFilmDir, 'index.html'), html, 'utf8');
    }
  }

  await fs.ensureDir(path.dirname(outputClipPath));
  const renderScript = path.join(lemoDir, 'core', 'render', 'video.mjs');
  const ffmpegDir =
    typeof ffmpegPath === 'string' && ffmpegPath ? path.dirname(ffmpegPath) : '';
  let chromeExe = process.env.PLAYWRIGHT_CHROME;
  if (!chromeExe) {
    try {
      const candidate = await Promise.resolve(puppeteer.executablePath());
      if (typeof candidate === 'string' && candidate && (await fs.pathExists(candidate))) {
        chromeExe = candidate;
      }
    } catch {
      // Let Playwright resolve its default browser if Puppeteer executable is unavailable
    }
  }

  logger.info(
    { videoId, sceneId: scene.scene_id, lemoStyle: defaultLemoStyle(scene), durationSeconds },
    'Rendering scene with Lemo-Opuscar WebGL engine...',
  );

  await runNodeProcess(
    process.execPath,
    [
      renderScript,
      targetFilmDir,
      '--fps',
      '30',
      '--workers',
      '1',
      '--size',
      '1920x1080',
      '--out',
      outputClipPath,
    ],
    lemoDir,
    {
      ...(ffmpegDir ? { PATH: `${ffmpegDir}${path.delimiter}${process.env.PATH ?? ''}` } : {}),
      ...(chromeExe ? { PLAYWRIGHT_CHROME: chromeExe } : {}),
    },
  );

  return outputClipPath;
}
