/**
 * The channel's paper-collage look (`vox_collage`), drawn as a Lemo-Opuscar film page.
 *
 * This replaces the old Blender renderer. The page is plain canvas 2D, so it needs
 * no WebGL and no 3D: Lemo-Opuscar's `core/render/video.mjs` opens it, calls
 * `window.render(t)` for every frame and pipes the frames to ffmpeg.
 *
 * Four hard rules, all enforced here (same as before):
 *  1. exactly ONE hero element, ~70% of frame height
 *  2. heavy negative space around it
 *  3. monochrome paper base + a SINGLE accent colour
 *  4. locked camera: only elements animate, then the frame holds still
 *
 * The style's written rules live in assets/lemo-styles/veriova-paper-collage/STYLE.md.
 */

export const PAPER_COLLAGE_STYLE = 'veriova-paper-collage';

export const PAPER_SURFACES: Record<string, string> = {
  paper_cream: '#EFE6D2',
  paper_newsprint: '#D9D4C5',
  paper_kraft: '#C8B08A',
  ink: '#141210',
};

export type HeroAnchor = 'center' | 'left' | 'right' | 'lower-left' | 'lower-right';

export interface PaperCollageData {
  /** File name of the hero image inside the film folder (copied there by the adapter). */
  heroFile?: string;
  surface?: string;
  heroAnchor?: string;
  heroScale?: number;
  caption?: string;
  credit?: string;
  accentColor?: string;
  animateSeconds?: number;
  tornEdge?: number;
}

export interface PaperCollageOptions {
  width?: number;
  height?: number;
  /** Seed for the torn edge and paper grain, so the same scene renders the same way. */
  seed?: number;
}

const ANCHORS: HeroAnchor[] = ['center', 'left', 'right', 'lower-left', 'lower-right'];

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function isHexColour(value: unknown): value is string {
  return typeof value === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim());
}

/** Normalises scene `visual_data` into the settings the page draws with. */
export function resolvePaperCollageSettings(vd: PaperCollageData) {
  const surface = typeof vd.surface === 'string' && vd.surface in PAPER_SURFACES ? vd.surface : 'paper_cream';
  const anchor = ANCHORS.includes(String(vd.heroAnchor) as HeroAnchor) ? (vd.heroAnchor as HeroAnchor) : 'center';
  return {
    surface,
    base: PAPER_SURFACES[surface],
    anchor,
    heroScale: clamp(num(vd.heroScale, 0.7), 0.3, 0.95),
    torn: clamp(num(vd.tornEdge, 0.6), 0, 1),
    animateSeconds: clamp(num(vd.animateSeconds, 2.5), 0.5, 6),
    accent: isHexColour(vd.accentColor) ? vd.accentColor.trim() : '#D4A72C',
    caption: String(vd.caption ?? '').trim().toUpperCase(),
    credit: String(vd.credit ?? '').trim(),
    heroFile: typeof vd.heroFile === 'string' && vd.heroFile ? vd.heroFile : '',
  };
}

/** Builds the film's index.html. All drawing happens in the page; nothing here touches the disk. */
export function buildPaperCollageHtml(
  vd: PaperCollageData,
  durationSeconds: number,
  options: PaperCollageOptions = {},
): string {
  const W = Math.round(options.width ?? 1920);
  const H = Math.round(options.height ?? 1080);
  const s = resolvePaperCollageSettings(vd);
  const config = {
    W,
    H,
    DUR: Math.max(0.5, durationSeconds),
    SEED: Math.floor(options.seed ?? 23) >>> 0,
    ...s,
  };

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Paper collage</title>
    <style>
      html, body { margin: 0; padding: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: ${s.base}; }
      canvas { display: block; width: ${W}px; height: ${H}px; }
    </style>
  </head>
  <body>
    <canvas id="c" width="${W}" height="${H}"></canvas>
    <script>
      const C = ${JSON.stringify(config).replace(/</g, '\\u003c')};
      const W = C.W, H = C.H, DUR = C.DUR;
      const cv = document.getElementById('c');
      const ctx = cv.getContext('2d');

      // Seeded random, so every render of a scene is identical.
      function rng(seed) {
        let a = seed >>> 0;
        return () => {
          a = (a + 0x6D2B79F5) >>> 0;
          let t = a;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }

      // Colour maths in linear light, like the old renderer, so the card's tone matches.
      function hexToRgb(h) {
        h = h.replace('#', '');
        if (h.length === 3) h = h.split('').map((c) => c + c).join('');
        return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
      }
      const toLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
      const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
      function css(rgb) {
        return 'rgb(' + rgb.map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255)).join(',') + ')';
      }
      const baseRgb = hexToRgb(C.base);
      const isInk = C.surface === 'ink';
      const cardRgb = baseRgb.map((c) => toSrgb(isInk ? Math.min(1, toLin(c) + 0.055) : toLin(c) * 0.8));
      const textColour = isInk ? '#EFE6D2' : '#141210';

      // ---- paper: mottling, fibre and a soft vignette, built once ----
      const paper = document.createElement('canvas');
      paper.width = W; paper.height = H;
      (function buildPaper() {
        const p = paper.getContext('2d');
        p.fillStyle = C.base;
        p.fillRect(0, 0, W, H);
        const r = rng(C.SEED + 101);
        // low-frequency mottling: a tiny random tile scaled up smoothly
        const tile = document.createElement('canvas');
        tile.width = 24; tile.height = 14;
        const t = tile.getContext('2d');
        const img = t.createImageData(24, 14);
        for (let i = 0; i < img.data.length; i += 4) {
          const v = r() * 255;
          img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 255;
        }
        t.putImageData(img, 0, 0);
        p.globalAlpha = isInk ? 0.06 : 0.09;
        p.globalCompositeOperation = 'overlay';
        p.imageSmoothingEnabled = true;
        p.drawImage(tile, 0, 0, W, H);
        // fibre: short faint strokes
        p.globalCompositeOperation = 'source-over';
        p.globalAlpha = 1;
        const fibres = Math.round((W * H) / 2600);
        for (let i = 0; i < fibres; i++) {
          const x = r() * W, y = r() * H, a = r() * Math.PI, len = 3 + r() * 9;
          p.strokeStyle = r() < 0.5 ? 'rgba(20,18,16,0.045)' : 'rgba(255,255,255,0.06)';
          p.lineWidth = 1;
          p.beginPath();
          p.moveTo(x, y);
          p.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
          p.stroke();
        }
        const g = p.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
        g.addColorStop(0, 'rgba(0,0,0,0)');
        g.addColorStop(1, isInk ? 'rgba(0,0,0,0.35)' : 'rgba(60,40,20,0.16)');
        p.fillStyle = g;
        p.fillRect(0, 0, W, H);
      })();

      // ---- layout: one hero, lots of empty paper ----
      const ax = C.anchor === 'left' || C.anchor === 'lower-left' ? -W * (C.anchor === 'left' ? 0.17 : 0.15)
        : C.anchor === 'right' || C.anchor === 'lower-right' ? W * (C.anchor === 'right' ? 0.17 : 0.15) : 0;
      const ay = C.anchor.startsWith('lower') ? H * 0.1 : 0;
      const cx = W / 2 + ax, cy = H / 2 + ay;

      let hero = null;
      let heroW = H * C.heroScale, heroH = H * C.heroScale;

      // Torn card: a rectangle whose edge points bite inward by varying amounts.
      function tornPath(w, h, jitter, segments, seed) {
        const r = rng(seed);
        const amp = jitter * 0.045 * Math.min(w, h);
        const bites = [0.15, 0.35, 0.6, 1.0];
        const pts = [];
        const hw = w / 2, hh = h / 2;
        const edge = (x0, y0, x1, y1, nx, ny) => {
          for (let i = 0; i < segments; i++) {
            const f = i / segments;
            const b = amp * bites[Math.floor(r() * bites.length)];
            pts.push([x0 + (x1 - x0) * f - nx * b, y0 + (y1 - y0) * f - ny * b]);
          }
        };
        edge(-hw, -hh, hw, -hh, 0, -1);
        edge(hw, -hh, hw, hh, 1, 0);
        edge(hw, hh, -hw, hh, 0, 1);
        edge(-hw, hh, -hw, -hh, -1, 0);
        return pts;
      }
      let cardPts = [];
      function layout() {
        if (hero) {
          const aspect = (hero.naturalWidth || 1) / (hero.naturalHeight || 1);
          heroH = H * C.heroScale;
          heroW = heroH * aspect;
          const maxW = W * 0.76; // negative space on both sides
          if (heroW > maxW) { heroW = maxW; heroH = heroW / aspect; }
        }
        cardPts = tornPath(heroW * 1.05, heroH * 1.06, C.torn, 14, C.SEED + 7);
      }

      function easeOut(x) { x = Math.max(0, Math.min(1, x)); return 1 - Math.pow(1 - x, 3); }

      // Element entrance: rise + scale from 0.945, then hold dead still. The camera never moves.
      function entrance(t, delay) {
        const p = easeOut((t - delay) / C.animateSeconds);
        return { dy: (1 - p) * H * 0.035, sc: 0.945 + 0.055 * p, a: Math.min(1, Math.max(0, (t - delay) / 0.25)) };
      }

      function drawCaption(t) {
        if (!C.caption) return;
        const e = entrance(t, 0.28);
        const size = Math.round(H * 0.072);
        ctx.save();
        ctx.globalAlpha = e.a;
        ctx.font = '900 ' + size + 'px "Arial Black", "Helvetica Neue", Helvetica, Arial, sans-serif';
        ctx.fillStyle = C.accent;
        ctx.textBaseline = 'middle';
        const jitterOut = C.torn * 0.045 * Math.min(heroW, heroH);
        const cardHalfH = heroH * 1.06 * 0.5 + jitterOut;
        const cardHalfW = heroW * 1.05 * 0.5 + jitterOut;
        let x, y;
        if (C.anchor === 'left' || C.anchor === 'lower-left') {
          ctx.textAlign = 'left'; x = cx + cardHalfW + W * 0.045; y = cy;
        } else if (C.anchor === 'right' || C.anchor === 'lower-right') {
          ctx.textAlign = 'right'; x = cx - cardHalfW - W * 0.045; y = cy;
        } else {
          ctx.textAlign = 'center'; x = W / 2; y = cy + cardHalfH + size * 1.35;
        }
        const safe = H / 2 - size * 1.6;
        y = Math.max(H / 2 - safe, Math.min(H / 2 + safe, y));
        // wrap long captions into at most two lines inside the free space
        const room = C.anchor === 'center' ? W * 0.8 : Math.max(W * 0.22, (W / 2 - cardHalfW - Math.abs(ax)) * 2 - W * 0.09);
        const words = C.caption.split(/\\s+/);
        const lines = [];
        let line = '';
        for (const w of words) {
          const next = line ? line + ' ' + w : w;
          if (line && ctx.measureText(next).width > room) { lines.push(line); line = w; } else line = next;
        }
        if (line) lines.push(line);
        const shown = lines.slice(0, 2);
        const lh = size * 1.08;
        shown.forEach((l, i) => ctx.fillText(l, x, y + e.dy + (i - (shown.length - 1) / 2) * lh));
        ctx.restore();
      }

      function drawCredit() {
        if (!C.credit) return;
        ctx.save();
        ctx.font = '500 ' + Math.round(H * 0.022) + 'px "Helvetica Neue", Helvetica, Arial, sans-serif';
        ctx.fillStyle = textColour;
        ctx.globalAlpha = 0.72;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(C.credit, W * 0.06, H * 0.925);
        ctx.restore();
      }

      function render(t) {
        ctx.clearRect(0, 0, W, H);
        ctx.drawImage(paper, 0, 0);

        const e = entrance(t, 0);
        ctx.save();
        ctx.translate(cx, cy + e.dy);
        ctx.scale(e.sc, e.sc);
        ctx.globalAlpha = e.a;
        // the card: a separate sheet laid on the backdrop, with a soft contact shadow
        ctx.save();
        ctx.shadowColor = isInk ? 'rgba(0,0,0,0.5)' : 'rgba(40,28,10,0.22)';
        ctx.shadowBlur = H * 0.012;
        ctx.shadowOffsetY = H * 0.004;
        ctx.fillStyle = css(cardRgb);
        ctx.beginPath();
        cardPts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        if (hero) ctx.drawImage(hero, -heroW / 2, -heroH / 2, heroW, heroH);
        ctx.restore();

        drawCaption(t);
        drawCredit();
      }

      window.DUR = DUR;
      window.render = render;
      window.TEXTS = () => [C.caption, C.credit].filter(Boolean);

      function ready() { layout(); render(0); window.READY = true; }
      if (C.heroFile) {
        const img = new Image();
        img.onload = () => { hero = img; ready(); };
        img.onerror = () => { console.error('hero image failed to load: ' + C.heroFile); ready(); };
        img.src = C.heroFile;
      } else {
        ready();
      }
    </script>
  </body>
</html>`;
}
