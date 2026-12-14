/**
 * One Canvas2D film page for every Lemo-Opuscar style the director may pick
 * (config/lemo-styles.json), except the channel's own paper collage, which keeps
 * its page in paperCollage.ts.
 *
 * The library's own demos are hand-built per style and need real footage, scores and
 * fonts we do not have. This page takes what the pipeline does have (one public-domain
 * hero image, the scene's caption and the style's palette) and draws it with the
 * style's "treatment": the eight Edit & Documentary styles each get their own
 * treatment, the other groups share one per group.
 *
 * Like the paper collage it is plain canvas 2D: Lemo-Opuscar's `core/render/video.mjs`
 * serves the film folder, calls `window.render(t)` for each frame and pipes the frames
 * to ffmpeg. Everything is seeded, so a scene renders the same way every time.
 */
import type { LemoStyleEntry, LemoStylePalette, LemoTreatment } from './lemoStyleCatalog.js';

export interface LemoStylePageData {
  /** File name of the hero image inside the film folder (copied there by the adapter). */
  heroFile?: string;
  caption?: string;
  /** Second, smaller line: a date, place or source. */
  subcaption?: string;
  credit?: string;
  accentColor?: string;
  animateSeconds?: number;
}

export interface LemoStylePageOptions {
  width?: number;
  height?: number;
  seed?: number;
}

const DEFAULT_PALETTE: LemoStylePalette = { bg: '#101010', fg: '#F2F0EA', accent: '#FFC21A' };

function isHexColour(value: unknown): value is string {
  return typeof value === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim());
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** Settings the page draws with, from the style entry and the scene's visual_data. */
export function resolveLemoStylePageSettings(
  style: Pick<LemoStyleEntry, 'slug' | 'name' | 'group' | 'treatment' | 'palette'>,
  vd: LemoStylePageData,
) {
  const palette = { ...DEFAULT_PALETTE, ...(style.palette ?? {}) };
  return {
    slug: style.slug,
    name: style.name,
    group: style.group,
    treatment: style.treatment as LemoTreatment,
    bg: isHexColour(palette.bg) ? palette.bg : DEFAULT_PALETTE.bg,
    fg: isHexColour(palette.fg) ? palette.fg : DEFAULT_PALETTE.fg,
    // A scene may set its own accent; the style's palette is the default.
    accent: isHexColour(vd.accentColor) ? vd.accentColor.trim() : isHexColour(palette.accent) ? palette.accent : DEFAULT_PALETTE.accent,
    caption: String(vd.caption ?? '').trim(),
    subcaption: String(vd.subcaption ?? '').trim(),
    credit: String(vd.credit ?? '').trim(),
    animateSeconds: clamp(typeof vd.animateSeconds === 'number' && Number.isFinite(vd.animateSeconds) ? vd.animateSeconds : 2.2, 0.5, 6),
    heroFile: typeof vd.heroFile === 'string' && vd.heroFile ? vd.heroFile : '',
  };
}

/** Builds the film's index.html for one style. Nothing here touches the disk. */
export function buildLemoStylePageHtml(
  style: Pick<LemoStyleEntry, 'slug' | 'name' | 'group' | 'treatment' | 'palette'>,
  vd: LemoStylePageData,
  durationSeconds: number,
  options: LemoStylePageOptions = {},
): string {
  const W = Math.round(options.width ?? 1920);
  const H = Math.round(options.height ?? 1080);
  const s = resolveLemoStylePageSettings(style, vd);
  const config = {
    W,
    H,
    DUR: Math.max(0.5, durationSeconds),
    SEED: Math.floor(options.seed ?? 31) >>> 0,
    ...s,
  };

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${s.name.replace(/[<>&]/g, '')}</title>
    <style>
      html, body { margin: 0; padding: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: ${s.bg}; }
      canvas { display: block; width: ${W}px; height: ${H}px; }
    </style>
  </head>
  <body>
    <canvas id="c" width="${W}" height="${H}"></canvas>
    <script>
${PAGE_SCRIPT.replace('__CONFIG__', JSON.stringify(config).replace(/</g, '\\u003c'))}
    </script>
  </body>
</html>`;
}

/* The page's own script. Kept as one string so the adapter writes a single file. */
const PAGE_SCRIPT = String.raw`
const C = __CONFIG__;
const W = C.W, H = C.H, DUR = C.DUR, U = H / 1080;
const cv = document.getElementById('c');
const ctx = cv.getContext('2d');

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
const R = rng(C.SEED);
const ease = (x) => { x = Math.max(0, Math.min(1, x)); return 1 - Math.pow(1 - x, 3); };
const inOut = (x) => { x = Math.max(0, Math.min(1, x)); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const prog = (t, start, len) => ease((t - start) / (len || C.animateSeconds));
const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const COND = '"Barlow Condensed", "Oswald", "Arial Narrow", "Helvetica Neue", Arial, sans-serif';
const SERIF = 'Georgia, "Times New Roman", serif';
const MONO = '"IBM Plex Mono", "Courier New", Courier, monospace';
const HAND = '"Comic Neue", "Marker Felt", "Segoe Print", "Bradley Hand", cursive';

function hexToRgb(h) {
  h = h.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
function rgba(hex, a) { const [r, g, b] = hexToRgb(hex); return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')'; }

let hero = null;

// ---- film grain: four tiles, one per frame step, so a frame is always the same ----
const grainTiles = [];
for (let k = 0; k < 4; k++) {
  const g = document.createElement('canvas');
  g.width = 256; g.height = 256;
  const gx = g.getContext('2d');
  const img = gx.createImageData(256, 256);
  const r = rng(C.SEED + 500 + k);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = r() * 255;
    img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  gx.putImageData(img, 0, 0);
  grainTiles.push(g);
}
function grain(t, alpha, mode) {
  const tile = grainTiles[Math.floor(t * 24) % 4];
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = mode || 'overlay';
  for (let y = 0; y < H; y += 256) for (let x = 0; x < W; x += 256) ctx.drawImage(tile, x, y);
  ctx.restore();
}

// ---- hero: cover-fit into a box, with an optional slow push and a canvas filter ----
function drawHero(x, y, w, h, opts) {
  opts = opts || {};
  ctx.save();
  ctx.beginPath();
  if (opts.path) opts.path(); else ctx.rect(x, y, w, h);
  ctx.clip();
  if (!hero) {
    ctx.fillStyle = opts.empty || rgba(C.fg, 0.08);
    ctx.fillRect(x, y, w, h);
    ctx.restore();
    return;
  }
  const iw = hero.naturalWidth || 1, ih = hero.naturalHeight || 1;
  const sc = Math.max(w / iw, h / ih) * (opts.zoom || 1);
  const dw = iw * sc, dh = ih * sc;
  const fx = opts.fx === undefined ? 0.5 : opts.fx, fy = opts.fy === undefined ? 0.5 : opts.fy;
  const dx = x + (w - dw) * fx + (opts.ox || 0), dy = y + (h - dh) * fy + (opts.oy || 0);
  if (opts.filter) ctx.filter = opts.filter;
  ctx.globalAlpha = opts.alpha === undefined ? 1 : opts.alpha;
  ctx.drawImage(hero, dx, dy, dw, dh);
  ctx.restore();
}
const push = (t, amount) => 1 + (amount || 0.06) * (t / DUR);

// ---- text ----
function wrap(text, maxW, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? line + ' ' + w : w;
    if (line && ctx.measureText(next).width > maxW) { lines.push(line); line = w; } else line = next;
  }
  if (line) lines.push(line);
  if (maxLines && lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/[,.;:]?$/, '…');
    return kept;
  }
  return lines;
}
function textBlock(text, x, y, opts) {
  if (!text) return [];
  ctx.save();
  ctx.font = opts.font;
  ctx.fillStyle = opts.color;
  ctx.textAlign = opts.align || 'left';
  ctx.textBaseline = opts.baseline || 'alphabetic';
  if (opts.alpha !== undefined) ctx.globalAlpha = opts.alpha;
  if (opts.shadow) { ctx.shadowColor = opts.shadow; ctx.shadowBlur = opts.blur || 18 * U; }
  const lines = wrap(text, opts.maxW || W * 0.8, opts.maxLines || 3);
  const lh = opts.lh || parseFloat(opts.font.match(/(\d+(\.\d+)?)px/)[1]) * 1.1;
  lines.forEach((l, i) => ctx.fillText(l, x, y + i * lh));
  ctx.restore();
  return lines;
}
// Types text out letter by letter from 'start' at 'cps' letters a second.
const typed = (text, t, start, cps) => String(text).slice(0, Math.max(0, Math.floor((t - start) * (cps || 28))));
// The word in the caption to hit hardest: a number if there is one, else the longest word.
function keyWord(text) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const num = words.find((w) => /\d/.test(w));
  if (num) return num;
  return words.slice().sort((a, b) => b.length - a.length)[0] || '';
}
function tag(text, x, y, opts) {
  opts = opts || {};
  ctx.save();
  ctx.font = (opts.weight || 500) + ' ' + Math.round((opts.size || 22) * U) + 'px ' + (opts.family || MONO);
  ctx.textBaseline = 'middle';
  const pad = 10 * U, w = ctx.measureText(text).width + pad * 2, h = (opts.size || 22) * U * 1.6;
  if (opts.bg) { ctx.fillStyle = opts.bg; ctx.fillRect(x, y - h / 2, w, h); }
  ctx.fillStyle = opts.color || C.fg;
  ctx.fillText(text, x + pad, y + 1);
  ctx.restore();
  return w;
}
function credit() {
  if (!C.credit) return;
  tag(C.credit, W * 0.04, H * 0.955, { size: 18, color: rgba(C.fg, 0.7), family: SANS });
}

// Halftone of the hero, built once (same-origin page, so the pixels can be read).
let halftone = null;
function buildHalftone(step, ink) {
  if (!hero) return null;
  try {
    const small = document.createElement('canvas');
    const cols = Math.ceil(W / step), rows = Math.ceil(H / step);
    small.width = cols; small.height = rows;
    const sx = small.getContext('2d');
    const iw = hero.naturalWidth, ih = hero.naturalHeight;
    const sc = Math.max(cols / iw, rows / ih);
    sx.drawImage(hero, (cols - iw * sc) / 2, (rows - ih * sc) / 2, iw * sc, ih * sc);
    const px = sx.getImageData(0, 0, cols, rows).data;
    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    const o = out.getContext('2d');
    o.fillStyle = ink;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const k = (j * cols + i) * 4;
      const lum = (0.299 * px[k] + 0.587 * px[k + 1] + 0.114 * px[k + 2]) / 255;
      const r = (1 - lum) * step * 0.62;
      if (r < 0.4) continue;
      o.beginPath();
      o.arc(i * step + step / 2 + (j % 2 ? step / 2 : 0), j * step + step / 2, r, 0, Math.PI * 2);
      o.fill();
    }
    return out;
  } catch (e) {
    return null;
  }
}

// ======================= the treatments =======================
const T = {};

// Caption News: full-bleed picture, huge caption slammed in, keyword on an accent block.
T['caption-slam'] = (t) => {
  drawHero(0, 0, W, H, { zoom: push(t, 0.05), filter: 'saturate(0.85) contrast(1.05)' });
  const g = ctx.createLinearGradient(0, H * 0.35, 0, H);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.78)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const words = C.caption.toUpperCase().split(/\s+/).filter(Boolean);
  const chunks = [];
  for (let i = 0; i < words.length; i += 3) chunks.push(words.slice(i, i + 3).join(' '));
  const shown = chunks.slice(0, 3);
  const key = keyWord(C.caption).toUpperCase();
  const size = Math.round(118 * U);
  ctx.save();
  ctx.font = '900 ' + size + 'px ' + SANS;
  ctx.textBaseline = 'alphabetic';
  shown.forEach((chunk, i) => {
    const start = 0.25 + i * 0.45;
    if (t < start) return;
    const slam = 1 + 0.18 * (1 - ease((t - start) / 0.18));
    const x = W * 0.06, y = H * 0.9 - (shown.length - 1 - i) * size * 1.02;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(slam, slam);
    let cx = 0;
    chunk.split(' ').forEach((w) => {
      const ww = ctx.measureText(w + ' ').width;
      if (w === key) {
        ctx.fillStyle = C.accent;
        ctx.fillRect(cx - 10 * U, -size * 0.86, ctx.measureText(w).width + 20 * U, size * 1.0);
        ctx.fillStyle = '#0E0E0C';
      } else ctx.fillStyle = C.fg;
      ctx.fillText(w, cx, 0);
      cx += ww;
    });
    ctx.restore();
  });
  ctx.restore();
  tag('VERIOVA', W * 0.04, H * 0.07, { size: 22, weight: 700, family: SANS, bg: C.accent, color: '#0E0E0C' });
  credit();
};

// Newsreel: black-and-white archive in a 1.37:1 gate, flicker, weave, scratches, a title card.
T['newsreel-gate'] = (t) => {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  const gw = H * 1.37, gx = (W - gw) / 2;
  const f = Math.floor(t * 24);
  const fr = rng(C.SEED + f);
  const weaveX = (fr() - 0.5) * 3 * U, weaveY = (fr() - 0.5) * 4 * U;
  const flick = 0.92 + fr() * 0.12;
  drawHero(gx + weaveX, weaveY, gw, H, { zoom: push(t, 0.04), filter: 'grayscale(1) contrast(1.25) brightness(' + flick.toFixed(3) + ')' });
  grain(t, 0.22);
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  for (let i = 0; i < 2; i++) {
    if (fr() < 0.6) continue;
    const x = gx + fr() * gw;
    ctx.lineWidth = 1 + fr() * 1.5;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + (fr() - 0.5) * 8, H); ctx.stroke();
  }
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.arc(gx + fr() * gw, fr() * H, fr() * 3 * U + 0.5, 0, Math.PI * 2); ctx.fill(); }
  const v = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.85);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.65)');
  ctx.fillStyle = v; ctx.fillRect(gx, 0, gw, H);
  ctx.restore();
  // title card over the opening, silver serif capitals
  const card = 1 - prog(t, Math.min(2.6, DUR * 0.45), 0.4);
  if (card > 0.01 && C.caption) {
    ctx.save();
    ctx.globalAlpha = card;
    ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(gx, H * 0.36, gw, H * 0.28);
    textBlock(C.caption.toUpperCase(), W / 2, H * 0.49, { font: '700 ' + Math.round(64 * U) + 'px ' + SERIF, color: '#E8E6E0', align: 'center', maxW: gw * 0.84, maxLines: 2 });
    if (C.subcaption) textBlock(C.subcaption.toUpperCase(), W / 2, H * 0.6, { font: '400 ' + Math.round(28 * U) + 'px ' + SERIF, color: '#BDBAB2', align: 'center', maxW: gw * 0.8, maxLines: 1 });
    ctx.restore();
  }
  credit();
};

// Countdown: dark cells counting down to one moment; at zero they merge into one frame.
T['countdown-clock'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const merge = inOut((t - DUR * 0.62) / (DUR * 0.2));
  const gap = 18 * U * (1 - merge);
  const cells = [[0, 0, 0.3, 0.3], [1, 0, 0.7, 0.35], [0, 1, 0.4, 0.7], [1, 1, 0.65, 0.65]];
  cells.forEach(([cx, cy, fx, fy], i) => {
    const w = (W - gap * 3) / 2, h = (H - gap * 3) / 2;
    const x0 = gap + cx * (w + gap), y0 = gap + cy * (h + gap);
    const x = x0 * (1 - merge), y = y0 * (1 - merge);
    const ww = w + (W - w) * merge, hh = h + (H - h) * merge;
    ctx.save();
    ctx.globalAlpha = i === 0 ? 1 : 1 - merge;
    drawHero(x, y, ww, hh, { zoom: 1.6 - 0.6 * merge, fx: merge > 0.99 ? 0.5 : fx, fy: merge > 0.99 ? 0.5 : fy, filter: 'saturate(0.7) contrast(1.1)' });
    ctx.restore();
  });
  const zeroAt = DUR * 0.62;
  const left = zeroAt - t;
  const sign = left >= 0 ? 'T−' : 'T+';
  const secs = Math.abs(left);
  const clock = sign + '00:' + String(Math.floor(secs)).padStart(2, '0') + '.' + String(Math.floor((secs % 1) * 10));
  tag(clock, W * 0.035, H * 0.08, { size: 64, weight: 700, family: COND, color: C.accent, bg: 'rgba(6,8,10,0.82)' });
  if (C.caption) textBlock(C.caption.toUpperCase(), W * 0.04, H * 0.9, { font: '700 ' + Math.round(52 * U) + 'px ' + COND, color: C.fg, maxW: W * 0.7, maxLines: 2, shadow: 'rgba(0,0,0,0.8)', alpha: prog(t, 0.3) });
  credit();
};

// City Symphony: no narrator voice on screen, a matted wide frame, repeating tiles on a beat.
T['symphony-grid'] = (t) => {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  const mh = (H - W / 1.85) / 2;
  const beat = Math.floor(t / 0.75);
  const cols = 3;
  const tw = W / cols, th = H - mh * 2;
  for (let i = 0; i < cols; i++) {
    const on = (beat + i) % 3 !== 0 || t < 0.75;
    const slide = (1 - ease(((t % 0.75) / 0.25))) * 40 * U * (i % 2 ? 1 : -1);
    drawHero(i * tw, mh + slide, tw, th, { zoom: 1.2 + 0.1 * i, fx: 0.2 + 0.3 * i, filter: on ? 'sepia(0.35) saturate(1.3) contrast(1.1)' : 'grayscale(1) brightness(0.6)' });
  }
  ctx.save();
  ctx.strokeStyle = rgba(C.accent, 0.8); ctx.lineWidth = 2 * U;
  for (let i = 1; i < cols; i++) { ctx.beginPath(); ctx.moveTo(i * tw, mh); ctx.lineTo(i * tw, H - mh); ctx.stroke(); }
  ctx.restore();
  if (C.caption) tag(C.caption.toUpperCase(), W * 0.04, H - mh / 2, { size: 26, weight: 600, family: COND, color: C.accent });
  credit();
};

// Visual Investigation: dark desk, greyscale source, a red circle drawn clockwise, known / unresolved.
T['investigation-desk'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const px = W * 0.05, py = H * 0.12, pw = W * 0.56, ph = H * 0.72;
  const enter = prog(t, 0, 0.8);
  ctx.save();
  ctx.globalAlpha = enter;
  drawHero(px, py, pw, ph, { zoom: push(t, 0.04), filter: 'grayscale(1) contrast(1.15)' });
  ctx.strokeStyle = rgba(C.fg, 0.25); ctx.lineWidth = 1.5 * U; ctx.strokeRect(px, py, pw, ph);
  ctx.restore();
  tag('SOURCE 01 · ' + (C.subcaption || 'PUBLIC RECORD').toUpperCase(), px, py - 26 * U, { size: 20, color: rgba(C.fg, 0.75) });
  // circle drawn clockwise around the point that matters
  const cp = prog(t, 0.9, 1.1);
  if (cp > 0) {
    ctx.save();
    ctx.strokeStyle = C.accent; ctx.lineWidth = 6 * U; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.ellipse(px + pw * 0.5, py + ph * 0.48, pw * 0.16, ph * 0.18, -0.2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * cp);
    ctx.stroke();
    ctx.restore();
  }
  // flash cut-in when the circle closes
  const flash = Math.max(0, 1 - Math.abs(t - 2.05) / 0.08);
  if (flash > 0) { ctx.fillStyle = 'rgba(255,255,255,' + (flash * 0.5) + ')'; ctx.fillRect(0, 0, W, H); }
  const cx = W * 0.65, colW = W * 0.3;
  tag('KNOWN', cx, H * 0.16, { size: 22, weight: 600, color: C.fg });
  textBlock(typed(C.caption, t, 1.2, 30), cx, H * 0.24, { font: '500 ' + Math.round(34 * U) + 'px ' + MONO, color: C.fg, maxW: colW, maxLines: 5, lh: 46 * U });
  tag('UNRESOLVED', cx, H * 0.62, { size: 22, weight: 600, color: C.accent });
  ctx.save();
  ctx.fillStyle = rgba(C.fg, 0.35);
  ctx.fillRect(cx, H * 0.67, colW * 0.8 * prog(t, 2.2, 1), 3 * U);
  ctx.fillRect(cx, H * 0.71, colW * 0.55 * prog(t, 2.5, 1), 3 * U);
  ctx.restore();
  credit();
};

// Kino montage: paper, red diagonal bands at -18 degrees, the picture in a slanted window.
T['constructivist'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const a = -18 * Math.PI / 180;
  ctx.save();
  ctx.translate(W / 2, H / 2); ctx.rotate(a);
  const b1 = prog(t, 0, 0.6), b2 = prog(t, 0.25, 0.6);
  ctx.fillStyle = C.accent;
  ctx.fillRect(-W, -H * 0.62, W * 2 * b1, H * 0.16);
  ctx.fillStyle = C.fg;
  ctx.fillRect(W - W * 2 * b2, H * 0.42, W * 2 * b2, H * 0.08);
  ctx.restore();
  const k = 0.18 * H;
  const x = W * 0.36, y = H * 0.16, w = W * 0.56, h = H * 0.62;
  const wp = prog(t, 0.4, 0.8);
  drawHero(x, y, w, h, {
    zoom: push(t, 0.05), filter: 'grayscale(1) contrast(1.5)',
    path: () => { ctx.moveTo(x + k, y); ctx.lineTo(x + k + w * wp, y); ctx.lineTo(x + w * wp, y + h); ctx.lineTo(x, y + h); ctx.closePath(); },
  });
  if (C.caption) {
    ctx.save();
    ctx.translate(W * 0.06, H * 0.84); ctx.rotate(a * 0.5);
    textBlock(C.caption.toUpperCase(), 0, 0, { font: '900 ' + Math.round(86 * U) + 'px ' + COND, color: C.fg, maxW: W * 0.5, maxLines: 2, alpha: prog(t, 0.7, 0.5) });
    ctx.restore();
  }
  grain(t, 0.08, 'multiply');
  credit();
};

// Telestrator: play, freeze with a flash, rings and a marker line show the one finding.
T['telestrator'] = (t) => {
  const freezeAt = Math.min(1.4, DUR * 0.3);
  const frozen = t >= freezeAt;
  const zoom = frozen ? 1.035 + 0.04 * (freezeAt / DUR) : push(t, 0.04);
  drawHero(0, 0, W, H, { zoom, filter: frozen ? 'saturate(0.58)' : 'none' });
  const flash = Math.max(0, 1 - (t - freezeAt) / 0.1);
  if (frozen && flash > 0) { ctx.fillStyle = 'rgba(255,255,255,' + (0.7 * flash) + ')'; ctx.fillRect(0, 0, W, H); }
  if (frozen) {
    const p = prog(t, freezeAt + 0.15, 0.6);
    ctx.save();
    ctx.strokeStyle = C.accent; ctx.lineWidth = 7 * U; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.ellipse(W * 0.5, H * 0.66, 120 * U, 40 * U, 0, 0, Math.PI * 2 * p); ctx.stroke();
    const q = prog(t, freezeAt + 0.6, 0.5);
    ctx.beginPath(); ctx.moveTo(W * 0.5, H * 0.66); ctx.lineTo(W * 0.5 + (W * 0.22) * q, H * 0.66 - (H * 0.28) * q); ctx.stroke();
    ctx.restore();
  }
  tag('FREEZE', W - 200 * U, H * 0.07, { size: 22, weight: 700, family: SANS, bg: C.accent, color: '#0C1411' });
  if (C.caption) {
    ctx.fillStyle = 'rgba(12,20,17,0.85)'; ctx.fillRect(0, H * 0.86, W, H * 0.1);
    textBlock(C.caption, W * 0.04, H * 0.925, { font: '700 ' + Math.round(40 * U) + 'px ' + SANS, color: C.fg, maxW: W * 0.9, maxLines: 1, alpha: prog(t, freezeAt, 0.4) });
  }
  credit();
};

// Broadcast news package: band wipe, picture window, lower-third strap with a tab.
T['news-strap'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawHero(W * 0.3, H * 0.08, W * 0.66, H * 0.7, { zoom: push(t, 0.04), filter: 'contrast(1.05)' });
  const wipe = prog(t, 0, 0.5);
  ctx.fillStyle = C.accent; ctx.fillRect(0, H * 0.08, W * 0.3 * wipe, H * 0.7);
  if (C.subcaption) textBlock(C.subcaption.toUpperCase(), W * 0.025, H * 0.16, { font: '800 ' + Math.round(40 * U) + 'px ' + COND, color: C.bg, maxW: W * 0.25, maxLines: 4, alpha: prog(t, 0.4, 0.3) });
  const sp = prog(t, 0.5, 0.5);
  const sx = 96 * U, tabY = 856 * U, strapY = 904 * U, strapW = 1250 * U * sp, strapH = 104 * U;
  ctx.fillStyle = C.accent; ctx.fillRect(sx, tabY, 300 * U * sp, 48 * U);
  ctx.save(); ctx.globalAlpha = sp;
  tag('REPORT', sx, tabY + 24 * U, { size: 26, weight: 800, family: COND, color: C.bg });
  ctx.restore();
  ctx.fillStyle = '#F4F1E8'; ctx.fillRect(sx, strapY, strapW, strapH);
  if (C.caption) {
    ctx.save(); ctx.beginPath(); ctx.rect(sx, strapY, strapW, strapH); ctx.clip();
    textBlock(C.caption, sx + 28 * U, strapY + 68 * U, { font: '700 ' + Math.round(46 * U) + 'px ' + SANS, color: C.bg, maxW: 1200 * U, maxLines: 1 });
    ctx.restore();
  }
  tag('VERIOVA', W - 260 * U, H * 0.04 + 10 * U, { size: 22, weight: 700, family: SANS, color: C.fg });
  credit();
};

// ---- the rest of the library: one treatment per group ----

// Painting: a soft, washed picture with paper showing through, serif caption.
T['paint-wash'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const p = prog(t, 0, 1.4);
  ctx.save();
  const g = ctx.createRadialGradient(W * 0.5, H * 0.45, H * 0.1, W * 0.5, H * 0.45, H * (0.35 + 0.35 * p));
  ctx.globalAlpha = 0.95;
  drawHero(W * 0.12, H * 0.08, W * 0.76, H * 0.72, { zoom: push(t, 0.03), filter: 'blur(' + (2.2 * U) + 'px) saturate(1.25) contrast(0.95)' });
  ctx.globalCompositeOperation = 'destination-in';
  g.addColorStop(0, 'rgba(0,0,0,1)'); g.addColorStop(0.75, 'rgba(0,0,0,0.85)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.restore();
  ctx.save();
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  ctx.restore();
  ctx.save(); ctx.globalAlpha = 0.18 * p; ctx.fillStyle = C.accent;
  ctx.beginPath(); ctx.ellipse(W * 0.3, H * 0.7, W * 0.25, H * 0.12, 0.2, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  grain(t, 0.1, 'multiply');
  if (C.caption) textBlock(C.caption, W / 2, H * 0.9, { font: 'italic 400 ' + Math.round(54 * U) + 'px ' + SERIF, color: C.fg, align: 'center', maxW: W * 0.8, maxLines: 2, alpha: prog(t, 0.6) });
  credit();
};

// Sketch & board: the picture as a line drawing on a board, arrows drawn by hand.
T['board'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const dark = hexToRgb(C.bg).reduce((a, b) => a + b, 0) < 384;
  const reveal = prog(t, 0, 1.6);
  ctx.save();
  ctx.beginPath(); ctx.rect(W * 0.08, H * 0.1, W * 0.5 * reveal, H * 0.7); ctx.clip();
  drawHero(W * 0.08, H * 0.1, W * 0.5, H * 0.7, { filter: 'grayscale(1) contrast(2.2) brightness(1.1)' + (dark ? ' invert(1)' : ''), alpha: 0.85 });
  ctx.restore();
  ctx.save();
  ctx.globalCompositeOperation = dark ? 'screen' : 'multiply';
  ctx.fillStyle = rgba(C.bg, 0.35); ctx.fillRect(W * 0.08, H * 0.1, W * 0.5, H * 0.7);
  ctx.restore();
  const ap = prog(t, 1.2, 0.8);
  ctx.save();
  ctx.strokeStyle = C.accent; ctx.lineWidth = 6 * U; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(W * 0.62, H * 0.3); ctx.quadraticCurveTo(W * 0.6, H * 0.4, W * 0.62 - W * 0.08 * ap, H * 0.42 + H * 0.06 * ap); ctx.stroke();
  ctx.restore();
  textBlock(typed(C.caption, t, 0.8, 22), W * 0.64, H * 0.24, { font: '700 ' + Math.round(50 * U) + 'px ' + HAND, color: C.fg, maxW: W * 0.32, maxLines: 5, lh: 62 * U });
  credit();
};

// Traditional crafts: cut and stitched paper, warm print, a stamped label.
T['craft'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  grain(t, 0.12, 'multiply');
  const e = prog(t, 0, 0.9);
  const x = W * 0.2, y = H * 0.12, w = W * 0.6, h = H * 0.64;
  ctx.save();
  ctx.translate(0, (1 - e) * 30 * U);
  ctx.shadowColor = 'rgba(40,25,10,0.3)'; ctx.shadowBlur = 14 * U; ctx.shadowOffsetY = 6 * U;
  ctx.fillStyle = C.fg; ctx.fillRect(x - 18 * U, y - 18 * U, w + 36 * U, h + 36 * U);
  ctx.shadowColor = 'transparent';
  drawHero(x, y, w, h, { zoom: push(t, 0.03), filter: 'sepia(0.55) saturate(1.1) contrast(1.05)' });
  ctx.setLineDash([14 * U, 10 * U]); ctx.strokeStyle = C.accent; ctx.lineWidth = 3 * U;
  ctx.strokeRect(x - 9 * U, y - 9 * U, w + 18 * U, h + 18 * U);
  ctx.restore();
  const sp = prog(t, 0.8, 0.3);
  if (C.caption && sp > 0) {
    ctx.save();
    ctx.translate(W * 0.5, H * 0.87); ctx.rotate(-0.03); ctx.scale(1.3 - 0.3 * sp, 1.3 - 0.3 * sp); ctx.globalAlpha = sp;
    textBlock(C.caption.toUpperCase(), 0, 0, { font: '800 ' + Math.round(48 * U) + 'px ' + SERIF, color: C.accent, align: 'center', maxW: W * 0.8, maxLines: 1 });
    ctx.restore();
  }
  credit();
};

// Print: halftone dots with a slipped second plate, a bold headline bar.
T['print-halftone'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  if (!halftone && hero) halftone = buildHalftone(Math.round(14 * U), C.fg);
  const p = prog(t, 0, 0.8);
  if (halftone) {
    // second plate in the accent colour, slipped off register like a cheap print run
    ctx.save();
    ctx.globalAlpha = 0.55 * p;
    ctx.drawImage(halftone, 7 * U, 5 * U);
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = C.accent; ctx.fillRect(0, 0, W, H);
    ctx.restore();
    ctx.save(); ctx.globalAlpha = p; ctx.globalCompositeOperation = 'multiply'; ctx.drawImage(halftone, 0, 0); ctx.restore();
  } else {
    drawHero(0, 0, W, H, { filter: 'grayscale(1) contrast(1.6)', alpha: p });
  }
  if (C.caption) {
    const bp = prog(t, 0.5, 0.5);
    ctx.fillStyle = C.accent; ctx.fillRect(0, H * 0.78, W * bp, H * 0.14);
    textBlock(C.caption.toUpperCase(), W * 0.04, H * 0.875, { font: '900 ' + Math.round(70 * U) + 'px ' + COND, color: C.bg, maxW: W * 0.92, maxLines: 1, alpha: bp });
  }
  grain(t, 0.06, 'multiply');
  credit();
};

// Graphic & type: the words are the picture; the image sits in a small box.
T['type-graphic'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const words = (C.caption || C.name).toUpperCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const size = Math.round(Math.min(210, 1400 / Math.max(4, words.join(' ').length) * 6.2) * U);
  ctx.save();
  ctx.font = '900 ' + size + 'px ' + COND;
  ctx.textBaseline = 'alphabetic';
  let y = H * 0.12 + size * 0.85;
  let line = '';
  const lines = [];
  for (const w of words) { const n = line ? line + ' ' + w : w; if (line && ctx.measureText(n).width > W * 0.88) { lines.push(line); line = w; } else line = n; }
  if (line) lines.push(line);
  lines.slice(0, 3).forEach((l, i) => {
    const p = prog(t, 0.15 + i * 0.25, 0.5);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, y - size, W, size * 1.1); ctx.clip();
    ctx.fillStyle = i === 1 ? C.accent : C.fg;
    ctx.fillText(l, W * 0.06, y + (1 - p) * size);
    ctx.restore();
    y += size * 0.98;
  });
  ctx.restore();
  const bp = prog(t, 0.9, 0.6);
  const bw = W * 0.24, bh = H * 0.3;
  drawHero(W * 0.7, H * 0.64, bw * bp, bh, { zoom: 1.1, filter: 'grayscale(0.4) contrast(1.1)' });
  credit();
};

// Line diagrams: a measured grid, the picture faint, callout lines drawn in with labels.
T['diagram'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.strokeStyle = rgba(C.fg, 0.08); ctx.lineWidth = 1;
  const step = 60 * U;
  for (let x = 0; x < W; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
  for (let y = 0; y < H; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  ctx.restore();
  drawHero(W * 0.08, H * 0.12, W * 0.5, H * 0.72, { filter: 'grayscale(1) contrast(1.4)', alpha: 0.45 * prog(t, 0, 0.8) });
  ctx.save();
  ctx.strokeStyle = C.fg; ctx.lineWidth = 2 * U; ctx.strokeRect(W * 0.08, H * 0.12, W * 0.5, H * 0.72);
  ctx.restore();
  const labels = [C.caption, C.subcaption].filter(Boolean);
  const anchors = [[0.42, 0.38], [0.3, 0.7]];
  labels.forEach((lab, i) => {
    const p = prog(t, 0.7 + i * 0.6, 0.7);
    if (p <= 0) return;
    const [ax, ay] = anchors[i];
    const x0 = W * ax, y0 = H * ay, x1 = W * 0.64, y1 = H * (0.3 + i * 0.32);
    ctx.save();
    ctx.strokeStyle = C.accent; ctx.fillStyle = C.accent; ctx.lineWidth = 3 * U;
    ctx.beginPath(); ctx.arc(x0, y0, 8 * U, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + (x1 - x0) * p, y0 + (y1 - y0) * p); ctx.stroke();
    ctx.restore();
    if (p > 0.95) textBlock(lab, x1 + 16 * U, y1 + 12 * U, { font: '500 ' + Math.round(34 * U) + 'px ' + MONO, color: C.fg, maxW: W * 0.3, maxLines: 3, lh: 44 * U });
  });
  credit();
};

// Film & tape: graded colour, grain, gate weave, a light leak, subtitle-style caption.
T['film-grain'] = (t) => {
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  const fr = rng(C.SEED + Math.floor(t * 24));
  drawHero((fr() - 0.5) * 3 * U, (fr() - 0.5) * 3 * U, W, H, { zoom: push(t, 0.05), filter: 'sepia(0.3) saturate(1.2) contrast(1.15) brightness(' + (0.95 + fr() * 0.06).toFixed(3) + ')' });
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const lx = W * (0.85 + 0.1 * Math.sin(t * 0.7));
  const leak = ctx.createRadialGradient(lx, H * 0.2, 0, lx, H * 0.2, H * 0.7);
  leak.addColorStop(0, rgba(C.accent, 0.45)); leak.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = leak; ctx.fillRect(0, 0, W, H);
  ctx.restore();
  grain(t, 0.18);
  const v = ctx.createRadialGradient(W / 2, H / 2, H * 0.4, W / 2, H / 2, H * 1.0);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.6)');
  ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
  if (C.caption) textBlock(C.caption, W / 2, H * 0.9, { font: '500 ' + Math.round(42 * U) + 'px ' + SANS, color: '#FFF8E6', align: 'center', maxW: W * 0.8, maxLines: 2, shadow: 'rgba(0,0,0,0.9)', blur: 6 * U, alpha: prog(t, 0.4, 0.3) });
  credit();
};

// Screens & interfaces: a window on a screen, scan lines, the caption typed with a cursor.
T['screen-ui'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const x = W * 0.07, y = H * 0.1, w = W * 0.56, h = H * 0.74;
  const p = prog(t, 0, 0.5);
  ctx.save();
  ctx.globalAlpha = p;
  ctx.fillStyle = rgba(C.fg, 0.12); ctx.fillRect(x, y, w, 40 * U);
  ['#FF5F57', '#FEBC2E', '#28C840'].forEach((c, i) => { ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x + 24 * U + i * 26 * U, y + 20 * U, 7 * U, 0, Math.PI * 2); ctx.fill(); });
  drawHero(x, y + 40 * U, w, h - 40 * U, { zoom: push(t, 0.03), filter: 'contrast(1.05)' });
  ctx.strokeStyle = rgba(C.fg, 0.3); ctx.lineWidth = 2 * U; ctx.strokeRect(x, y, w, h);
  ctx.restore();
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.12)';
  for (let sy = 0; sy < H; sy += 4 * U) ctx.fillRect(0, sy, W, 1.5 * U);
  ctx.restore();
  const cx = W * 0.67;
  tag('> query', cx, H * 0.16, { size: 24, color: C.accent });
  const shown = typed(C.caption, t, 0.6, 24);
  const lines = textBlock(shown, cx, H * 0.24, { font: '500 ' + Math.round(36 * U) + 'px ' + MONO, color: C.fg, maxW: W * 0.29, maxLines: 7, lh: 48 * U });
  if (Math.floor(t * 2) % 2 === 0) {
    ctx.save(); ctx.font = '500 ' + Math.round(36 * U) + 'px ' + MONO;
    const last = lines[lines.length - 1] || '';
    ctx.fillStyle = C.accent;
    ctx.fillRect(cx + ctx.measureText(last).width + 4 * U, H * 0.24 + Math.max(0, lines.length - 1) * 48 * U - 30 * U, 16 * U, 36 * U);
    ctx.restore();
  }
  credit();
};

// Light & lines: a dark frame, the picture dim, glowing lines tracing across it.
T['glow-lines'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawHero(0, 0, W, H, { zoom: push(t, 0.05), filter: 'grayscale(0.6) brightness(0.45) contrast(1.2)' });
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = C.accent; ctx.lineWidth = 3 * U; ctx.shadowColor = C.accent; ctx.shadowBlur = 24 * U;
  for (let k = 0; k < 3; k++) {
    ctx.beginPath();
    const n = 160, reach = prog(t, k * 0.3, 1.6);
    for (let i = 0; i <= n * reach; i++) {
      const u = i / n;
      const x = W * u;
      const y = H * (0.5 + 0.18 * Math.sin(u * Math.PI * (2 + k) + t * 0.8 + k) * (0.6 + 0.4 * k / 2));
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.globalAlpha = 0.5 + 0.25 * k / 2;
    ctx.stroke();
  }
  ctx.restore();
  if (C.caption) textBlock(C.caption, W / 2, H * 0.86, { font: '300 ' + Math.round(56 * U) + 'px ' + SANS, color: C.fg, align: 'center', maxW: W * 0.8, maxLines: 2, shadow: C.accent, blur: 22 * U, alpha: prog(t, 0.6) });
  credit();
};

// 3D & miniature: tilt-shift, a sharp band through a blurred, saturated world.
T['miniature'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const z = push(t, 0.08);
  drawHero(0, 0, W, H, { zoom: z, filter: 'blur(' + (7 * U) + 'px) saturate(1.6) brightness(1.05)' });
  const band = H * 0.26, by = H * 0.5 - band / 2;
  // sharp band, feathered in two steps so the focus falls off softly
  [[1.6, 0.45], [1.0, 1]].forEach(([k, a]) => {
    ctx.save();
    ctx.beginPath(); ctx.rect(0, by - band * (k - 1) / 2, W, band * k); ctx.clip();
    drawHero(0, 0, W, H, { zoom: z, alpha: a, filter: 'saturate(1.6) contrast(1.1) brightness(1.05)' });
    ctx.restore();
  });
  if (C.caption) tag(C.caption.toUpperCase(), W * 0.05, H * 0.9, { size: 34, weight: 700, family: SANS, bg: C.accent, color: C.bg });
  credit();
};

// Instruments & evidence: a scope view with a reticle, a moving trace and read-outs.
T['instrument'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const cx = W * 0.32, cy = H * 0.5, r = H * 0.38;
  drawHero(cx - r, cy - r, r * 2, r * 2, {
    zoom: push(t, 0.05), filter: 'grayscale(1) contrast(1.2) brightness(0.9)',
    path: () => ctx.arc(cx, cy, r, 0, Math.PI * 2),
  });
  ctx.save();
  ctx.strokeStyle = rgba(C.accent, 0.85); ctx.lineWidth = 2 * U;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.5, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy); ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r); ctx.stroke();
  for (let a = 0; a < 360; a += 10) {
    const rad = a * Math.PI / 180, l = a % 30 ? 10 * U : 22 * U;
    ctx.beginPath(); ctx.moveTo(cx + Math.cos(rad) * r, cy + Math.sin(rad) * r); ctx.lineTo(cx + Math.cos(rad) * (r - l), cy + Math.sin(rad) * (r - l)); ctx.stroke();
  }
  ctx.restore();
  // trace: a quiet line with one narrow peak that grows in
  const x0 = W * 0.6, x1 = W * 0.95, y0 = H * 0.4;
  const peak = prog(t, 0.8, 1.2);
  ctx.save();
  ctx.strokeStyle = C.accent; ctx.lineWidth = 3 * U; ctx.shadowColor = C.accent; ctx.shadowBlur = 12 * U;
  ctx.beginPath();
  const n = 220, nr = rng(C.SEED + 77);
  for (let i = 0; i <= n; i++) {
    const u = i / n, x = x0 + (x1 - x0) * u;
    const noise = (nr() - 0.5) * 14 * U;
    const spike = Math.exp(-Math.pow((u - 0.55) / 0.025, 2)) * H * 0.22 * peak;
    const y = y0 + noise - spike;
    i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
  ctx.strokeStyle = rgba(C.fg, 0.3); ctx.lineWidth = 1.5 * U; ctx.strokeRect(x0, H * 0.12, x1 - x0, H * 0.36);
  textBlock(typed(C.caption, t, 1.0, 26), x0, H * 0.6, { font: '500 ' + Math.round(34 * U) + 'px ' + MONO, color: C.fg, maxW: x1 - x0, maxLines: 4, lh: 46 * U });
  if (C.subcaption) tag(C.subcaption.toUpperCase(), x0, H * 0.88, { size: 22, color: C.accent });
  credit();
};

// Data & maps: graticule over the picture, points light up and join.
T['data-map'] = (t) => {
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  drawHero(0, 0, W, H, { zoom: push(t, 0.04), filter: 'grayscale(1) brightness(0.5) contrast(1.1)', alpha: 0.7 });
  ctx.save();
  ctx.strokeStyle = rgba(C.fg, 0.14); ctx.lineWidth = 1;
  for (let i = 1; i < 12; i++) { ctx.beginPath(); ctx.moveTo((W / 12) * i, 0); ctx.lineTo((W / 12) * i, H); ctx.stroke(); }
  for (let j = 1; j < 7; j++) { ctx.beginPath(); ctx.moveTo(0, (H / 7) * j); ctx.lineTo(W, (H / 7) * j); ctx.stroke(); }
  ctx.restore();
  const pr = rng(C.SEED + 9);
  const pts = Array.from({ length: 6 }, () => [W * (0.12 + pr() * 0.76), H * (0.15 + pr() * 0.6)]);
  ctx.save();
  ctx.strokeStyle = C.accent; ctx.fillStyle = C.accent; ctx.lineWidth = 2.5 * U;
  pts.forEach((pt, i) => {
    const p = prog(t, 0.3 + i * 0.25, 0.4);
    if (p <= 0) return;
    ctx.globalAlpha = p;
    ctx.beginPath(); ctx.arc(pt[0], pt[1], 9 * U, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(pt[0], pt[1], 9 * U + 30 * U * ((t * 0.8 + i * 0.3) % 1), 0, Math.PI * 2); ctx.globalAlpha = p * (1 - ((t * 0.8 + i * 0.3) % 1)); ctx.stroke();
    if (i > 0) {
      ctx.globalAlpha = p * 0.8;
      ctx.beginPath(); ctx.moveTo(pts[i - 1][0], pts[i - 1][1]); ctx.lineTo(pt[0], pt[1]); ctx.stroke();
    }
  });
  ctx.restore();
  if (C.caption) {
    const [lx, ly] = pts[pts.length - 1];
    const p = prog(t, 1.9, 0.5);
    ctx.save(); ctx.globalAlpha = p;
    tag(C.caption.toUpperCase(), Math.min(lx + 24 * U, W * 0.6), ly - 40 * U, { size: 30, weight: 600, family: SANS, bg: rgba(C.bg, 0.85), color: C.fg });
    ctx.restore();
  }
  credit();
};

function render(t) {
  t = Math.max(0, Math.min(DUR, t));
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  (T[C.treatment] || T['type-graphic'])(t);
  ctx.restore();
}

window.DUR = DUR;
window.render = render;
window.TEXTS = () => [C.caption, C.subcaption, C.credit].filter(Boolean);

function ready() { render(0); window.READY = true; }
if (C.heroFile) {
  const img = new Image();
  img.onload = () => { hero = img; ready(); };
  img.onerror = () => { console.error('hero image failed to load: ' + C.heroFile); ready(); };
  img.src = C.heroFile;
} else {
  ready();
}
`;
