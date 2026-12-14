#!/usr/bin/env node
// Builds config/lemo-styles.json: the list of Lemo-Opuscar styles the director may pick from,
// one entry per style, with the keywords it matches, its weight and how the adapter draws it.
//
// The file is meant to be edited by hand (turn a style on/off, change its weight or keywords).
// Running this script again keeps those edits: it only refreshes names, groups and "uses"
// from the library's style.json files and adds styles that are new in the library.
//
// Usage:
//   node scripts/build-lemo-catalog.mjs                      # library in vendor/lemo-opuscar or LEMO_OPUSCAR_PATH
//   node scripts/build-lemo-catalog.mjs D:\lemo-opuscar      # library somewhere else
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve('config', 'lemo-styles.json');
const libArg = process.argv[2];
const candidates = [libArg, process.env.LEMO_OPUSCAR_PATH, process.env.LEMO_OPUSCAR_DIR, path.join('vendor', 'lemo-opuscar')].filter(Boolean);
const lib = candidates.map((p) => path.resolve(p)).find((p) => fs.existsSync(path.join(p, 'styles')));
if (!lib) {
  console.error('Lemo-Opuscar not found. Run `npm run lemo:setup` first, or pass its folder as the first argument.');
  process.exit(1);
}

// ---- group defaults: on/off, weight, how the adapter draws it, what it fits, what it needs ----
// weight: 1 = normal, 0.35 = "sometimes" (only wins when a scene clearly asks for it).
const GROUPS = {
  'Edit & Documentary': { enabled: true, weight: 1, fit: 0.8, needs: ['real footage or archive photos (public domain / CC0 / CC BY)'] },
  'Painting & Illustration': { enabled: true, weight: 1, fit: 0.4, treatment: 'paint-wash', needs: ['hand-painted look: here the hero photo gets a painted-paper treatment'] },
  'Sketch & Board': { enabled: true, weight: 1, fit: 0.4, treatment: 'board', needs: ['drawn-on-board look: here text and marks are drawn over the hero photo'] },
  'Traditional Crafts': { enabled: true, weight: 0.35, fit: 0.3, treatment: 'craft', needs: ['craft artwork (ink, paper-cut, glass): here a paper/ink treatment of the hero photo'] },
  'Print & Printmaking': { enabled: true, weight: 1, fit: 0.6, treatment: 'print-halftone', needs: ['print plates: here the hero photo is screened in ink'] },
  'Graphic & Type': { enabled: true, weight: 1, fit: 0.5, treatment: 'type-graphic', needs: ['mostly type and shapes; a hero photo is optional'] },
  'Line Diagrams': { enabled: true, weight: 1, fit: 0.6, treatment: 'diagram', needs: ['real drawings of the object (Lemo draws them by hand in code); here callouts over the hero photo'] },
  Cartoons: { enabled: false, weight: 0, fit: 0.1, treatment: 'type-graphic', needs: ['cartoon characters'] },
  Games: { enabled: false, weight: 0, fit: 0.1, treatment: 'screen-ui', needs: ['game sprites'] },
  'Film & Tape': { enabled: true, weight: 0.35, fit: 0.4, treatment: 'film-grain', needs: ['footage or stills to age; grain/flicker is drawn here'] },
  'Screens & Interfaces': { enabled: true, weight: 1, fit: 0.4, treatment: 'screen-ui', needs: ['real screen recordings for the full look; here a window over the hero photo'] },
  'Light & Lines': { enabled: true, weight: 1, fit: 0.5, treatment: 'glow-lines', needs: ['nothing extra: glowing lines are drawn in code'] },
  '3D & Miniature': { enabled: true, weight: 1, fit: 0.3, treatment: 'miniature', needs: ['3D scenes for the full look; here a tilt-shift diorama treatment of the hero photo'] },
  'Instruments & Evidence': { enabled: true, weight: 1, fit: 0.8, treatment: 'instrument', needs: ['real instrument data (scans, satellite, radar) for the full look'] },
  'Data & Maps': { enabled: true, weight: 1, fit: 0.7, treatment: 'data-map', needs: ['the real numbers or map data, from a named source'] },
};

// ---- per style: keywords (scene words that call for it), and overrides ----
// palette: bg / fg / accent the adapter draws with (taken from each STYLE.md where it names colours).
const STYLES = {
  // 01 Edit & Documentary
  'caption-news': { treatment: 'caption-slam', fit: 0.85, palette: ['#0E0E0C', '#F7F5EF', '#FFC21A'], keywords: ['percent', 'million', 'billion', 'thousand', 'hundred times', 'number', 'count', 'data', 'record', 'rose', 'fell', 'doubled', 'ledger', 'statistic', 'weaker', 'stronger', 'times'] },
  newsreel: { treatment: 'newsreel-gate', fit: 0.7, palette: ['#17140F', '#EFE7D6', '#D6CFC0'], keywords: ['newspaper', 'headline', 'newsreel', 'era', 'decade', '1920s', '1930s', '1940s', 'old news', 'anniversary', 'back then', 'in nineteen'], needs: ['black-and-white archive footage or photos (1920s-40s era)'] },
  countdown: { treatment: 'countdown-clock', fit: 0.6, palette: ['#06080A', '#F2F5F7', '#FF5B1F'], keywords: ['seconds', 'countdown', 'clock', 'timer', 'minutes', 'launch', 'window', 'deadline', 'exactly', 'rose, peaked', 'faded', 'live'], needs: ['synced multi-camera footage with a known zero (here: a clock over the hero photo, not synced footage)'] },
  'city-symphony': { treatment: 'symphony-grid', fit: 0.4, palette: ['#000000', '#EDE8DF', '#D9772F'], keywords: ['city', 'streets', 'time-lapse', 'timelapse', 'crowd', 'day and night', 'night sky', 'rush hour', 'montage', 'skyline'], needs: ['time-lapse and aerial footage; music-led, best as a wordless breather'] },
  'visual-investigation': { treatment: 'investigation-desk', fit: 1, palette: ['#0B0C0E', '#ECEAE4', '#FF4A2E'], keywords: ['evidence', 'printout', 'record', 'records', 'archive', 'circled', 'clue', 'investigate', 'investigation', 'reconstruct', 'error', 'analysis', 'measurement', 'file', 'document', 'sources', 'verify', 'fact', 'mistake', 'paperwork', 'notes', 'wrote', 'parameters', 'data', 'sign error', 'inversion', 're-derived', 'original records', 'checked'] },
  'kino-montage': { treatment: 'constructivist', fit: 0.6, palette: ['#EDE4D0', '#141210', '#D52B1E'], keywords: ['workers', 'team', 'collective', 'built', 'build', 'construction', 'factory', 'industry', 'effort', 'volunteer', 'volunteers', 'together', 'thousands of people', 'scale'], needs: ['cut-out photos of people'] },
  telestrator: { treatment: 'telestrator', fit: 0.2, palette: ['#0C1411', '#F4F1E8', '#FFD400'], keywords: ['replay', 'frame by frame', 'freeze', 'trajectory', 'path', 'angle', 'track', 'tracked', 'motion', 'play', 'match', 'goal'], needs: ['real action footage (sport or motion) with tracked points'] },
  'news-package': { treatment: 'news-strap', fit: 0.75, palette: ['#121417', '#F4F1E8', '#F2CF1D'], keywords: ['announced', 'published', 'report', 'study', 'paper', 'news', 'press', 'journal', 'peer review', 'peer reviewed', 'preprint', 'professor', 'laboratory', 'university', 'team said', 'in twenty'], needs: ['an official source for every number on screen'] },
  // 02 Painting & Illustration
  'crayon-book': { fit: 0.05, palette: ['#F4EFE3', '#2B2620', '#E2683C'], keywords: ['bedtime', 'child', 'children', 'kids', 'picture book'] },
  watercolor: { palette: ['#F3E2C8', '#2E3A44', '#C8442A'], keywords: ['rain', 'ocean', 'sea', 'river', 'weather', 'landscape', 'nature', 'clouds', 'travel', 'water'] },
  impasto: { palette: ['#2A1F1A', '#F6E7D6', '#D97757'], keywords: ['painting', 'art', 'emotion', 'colour', 'color', 'feeling', 'artist'] },
  'urban-sketch': { palette: ['#F2EBDC', '#2A2A26', '#7FA04A'], keywords: ['city', 'building', 'architecture', 'street', 'town', 'facility', 'site', 'campus'] },
  'colored-pencil': { fit: 0.55, palette: ['#F8F4EA', '#4D3018', '#5E8A3A'], keywords: ['cutaway', 'anatomy', 'plant', 'animal', 'cell', 'inside', 'hidden structure', 'layers', 'species', 'organ'] },
  // 03 Sketch & Board
  'one-line': { palette: ['#F4EFE4', '#1D1A17', '#C8442A'], keywords: ['journey', 'life', 'single line', 'milestone', 'simple idea'] },
  whiteboard: { fit: 0.5, palette: ['#F7F7F4', '#23262C', '#2A5CB3'], keywords: ['explain', 'how it works', 'theory', 'formula', 'equation', 'principle', 'step', 'because'] },
  chalkboard: { fit: 0.5, palette: ['#22302A', '#ECEDE6', '#F2C14E'], keywords: ['lesson', 'word', 'origin', 'myth', 'name for', 'called', 'means', 'definition', 'scale'] },
  sketchnote: { palette: ['#FBFAF6', '#1E1E22', '#F5AA00'], keywords: ['summary', 'recap', 'notes', 'lecture', 'so far', 'in short', 'three things'] },
  'stick-explainer': { fit: 0.3, palette: ['#F3F0EA', '#24242C', '#EB4A2A'], keywords: ['people', 'network', 'social', 'friends', 'compare', 'someone', 'person'] },
  'ipad-sketch': { palette: ['#F3EADB', '#43362E', '#DC6A4C'], keywords: ['food', 'recipe', 'how-to', 'craft', 'make', 'ingredients'] },
  'marker-paper': { fit: 0.5, palette: ['#FAF9F5', '#1B1C20', '#E23B2E'], keywords: ['calculate', 'solve', 'problem', 'distance', 'measure', 'how far', 'math', 'sum', 'divide'] },
  // 04 Traditional Crafts (sometimes)
  'ink-wash': { palette: ['#F2ECDE', '#1A1714', '#B02E22'], keywords: ['china', 'chinese', 'ancient', 'poem', 'poetry', 'mountain', 'dynasty'] },
  'shadow-puppet': { palette: ['#2A120A', '#F3D9A4', '#C8441E'], keywords: ['myth', 'legend', 'folklore', 'gods', 'god', 'tale'] },
  ukiyoe: { palette: ['#EFE3C8', '#1F2A3A', '#C24A2C'], keywords: ['japan', 'japanese', 'wave', 'edo', 'mount fuji'] },
  'papercut-red': { palette: ['#F4E9D6', '#D2201F', '#D2201F'], keywords: ['festival', 'new year', 'lunar', 'celebration'] },
  'paper-lantern': { palette: ['#0A1330', '#F3E6C8', '#FFB862'], keywords: ['night train', 'farewell', 'lantern', 'journey', 'last night', 'home'] },
  'stained-glass': { palette: ['#141820', '#F2E8D0', '#C8321F'], keywords: ['cathedral', 'church', 'medieval', 'saint', 'legend', 'dragon'] },
  'gilded-illumination': { palette: ['#2A1A10', '#F2E6C8', '#C9A227'], keywords: ['manuscript', 'medieval', 'monk', 'scripture', 'gold', 'fable', 'origin story'] },
  // 05 Print & Printmaking
  risograph: { fit: 0.3, palette: ['#F4EEE2', '#0078BF', '#FF48B0'], keywords: ['zine', 'indie', 'ride', 'weekend', 'lifestyle'] },
  'halftone-dossier': { fit: 0.75, palette: ['#E9E2D0', '#1A1A1A', '#D23A22'], keywords: ['case file', 'dossier', 'suspect', 'wanted', 'classified', 'case', 'file stayed open', 'open file', 'unsolved'] },
  woodcut: { palette: ['#EFE6D2', '#141210', '#B3261E'], keywords: ['folk', 'village', 'bell', 'craftsman', 'medieval', 'old world'] },
  engraving: { fit: 0.7, palette: ['#F1E8D2', '#1C1510', '#8A2B1D'], keywords: ['specimen', 'museum', 'natural history', 'plate', 'scientist', 'naturalist', 'century', 'discovered', 'hydrogen', 'element'] },
  'silkscreen-poster': { palette: ['#F6CD98', '#1E3B3F', '#EE9A73'], keywords: ['destination', 'travel', 'tourism', 'national park', 'visit', 'poster'] },
  'printed-long-take': { palette: ['#16171B', '#EDE5CD', '#C4332B'], keywords: ['journey', 'migration', 'wildlife', 'landscape', 'crossing'] },
  'pop-art': { fit: 0.3, palette: ['#F8F2E2', '#141414', '#E4232B'], keywords: ['product', 'everyday', 'brand', 'consumer', 'banana', 'object'] },
  'vintage-collage': { fit: 0.8, palette: ['#ECDFC2', '#221C17', '#C65F3A'], keywords: ['invention', 'history of', 'patent', 'stamp', 'antique', 'collector', 'object', 'idea', 'society', 'magazine'] },
  // 06 Graphic & Type
  'swiss-motion': { palette: ['#EAE9E5', '#111111', '#E30613'], keywords: ['rule', 'rules', 'design', 'principle', 'grid', 'system'] },
  'spy-titles': { fit: 0.6, palette: ['#1B1714', '#EFE4C9', '#D23A22'], keywords: ['secret', 'spy', 'cold war', 'cipher', 'agent', 'code', 'classified', 'encrypted', 'decode'] },
  'art-deco': { palette: ['#101418', '#EADBB2', '#C9A227'], keywords: ['luxury', 'hotel', 'gala', 'jazz', 'roaring', 'glamour'] },
  'pictogram-motion': { palette: ['#F2F0EA', '#1A1A1A', '#E8442E'], keywords: ['sign', 'signs', 'symbol', 'public', 'city service', 'left behind'] },
  'bauhaus-shapes': { palette: ['#F8F7F3', '#111111', '#2138C8'], keywords: ['economy', 'finance', 'mechanism', 'principle', 'chapter', 'part one', 'part two'] },
  'flat-space-explainer': { fit: 0.8, palette: ['#1D2052', '#F2F0FF', '#4D7CFE'], keywords: ['scale', 'size', 'galaxy', 'universe', 'light-year', 'light years', 'distance', 'kilometres across', 'tiny', 'huge', 'billion', 'stars', 'cosmic', 'centre of our galaxy'] },
  'text-flash-cuts': { enabled: false, fit: 0.5, palette: ['#0A0A0C', '#F2EFE8', '#D4162B'], keywords: ['suspense', 'trailer', 'manifesto'], needs: ['an image generator (the library marks it ✦); off because Veriova uses free tools only'] },
  'silhouette-rhythm': { palette: ['#090307', '#FFF6DC', '#FFB347'], keywords: ['music', 'dance', 'sport', 'rhythm', 'festival'] },
  // 07 Line Diagrams
  blueprint: { fit: 0.75, palette: ['#18336B', '#E7F0F9', '#E7F0F9'], keywords: ['design', 'engineer', 'engineering', 'patent', 'machine', 'built', 'structure', 'telescope', 'plan', 'metal', 'size of', 'antenna', 'reflector'] },
  'iso-infographic': { palette: ['#F2EEE6', '#231A2C', '#E2683C'], keywords: ['process', 'supply chain', 'steps', 'factory', 'from', 'to cup', 'pipeline'] },
  teardown: { palette: ['#0D0E10', '#F1EFE9', '#FF6B3D'], keywords: ['inside', 'parts', 'components', 'device', 'hardware', 'opened', 'receiver'] },
  'hardcore-info': { palette: ['#FBFBF9', '#141414', '#E8442E'], keywords: ['cutaway', 'antenna', 'hardware', 'inside', 'receiver', 'electronics'] },
  'precise-mechanism': { palette: ['#F3F0EA', '#25282D', '#E6B94F'], keywords: ['mechanism', 'gears', 'how machines', 'clock', 'rotation', 'rotate', 'turn', 'could not turn', 'drag'] },
  'instruction-manual': { palette: ['#F4F1EA', '#1E1D1B', '#E8442E'], keywords: ['steps', 'assemble', 'instructions', 'safety', 'manual', 'how to'] },
  'pen-plotter': { fit: 0.65, palette: ['#F1ECDF', '#16161C', '#CC221A'], keywords: ['map', 'terrain', 'elevation', 'measurement', 'measured', 'record', 'plot', 'trace', 'chart'] },
  'assembly-line-diagram': { palette: ['#F2ECE0', '#1D2030', '#EE9F87'], keywords: ['process', 'pipeline', 'biology', 'medicine', 'chain', 'stage', 'step by step'] },
  // 10 Film & Tape (sometimes)
  'ascii-crt': { fit: 0.6, palette: ['#020A04', '#B8FFC8', '#4DFF88'], keywords: ['computer', 'terminal', 'code', 'printout', 'printed', 'log', 'characters', 'readout', 'mainframe', 'ibm'] },
  'silent-film': { fit: 0.2, palette: ['#0E0D0B', '#EDE6D6', '#EDE6D6'], keywords: ['comedy', 'silent', 'slapstick', '1910s'] },
  backrooms: { fit: 0.6, palette: ['#4D3D26', '#E6ECE6', '#D5BD66'], keywords: ['eerie', 'unexplained', 'empty', 'liminal', 'found footage', 'strange', 'nobody', 'never came back', 'silence', 'mystery'] },
  'scratch-film': { fit: 0.45, palette: ['#050403', '#FFF4DC', '#FF3220'], keywords: ['dark', 'darkness', 'spark', 'flash', 'burst', 'flare', 'light in the dark'] },
  'double-exposure': { fit: 0.5, palette: ['#0F1114', '#F2EEE6', '#D9A35B'], keywords: ['memory', 'remember', 'identity', 'dream', 'mind', 'haunted', 'legacy', 'years later'] },
  // 11 Screens & Interfaces
  'dark-keynote': { palette: ['#07080A', '#F2F2F2', '#B7F34A'], keywords: ['launch', 'product', 'announcement', 'artificial intelligence', 'software', 'ai'] },
  'living-screencast': { fit: 0.2, palette: ['#F4F4F6', '#1D1A2E', '#8B7CFF'], keywords: ['tutorial', 'app', 'click', 'screen', 'software'] },
  'hologram-hud': { fit: 0.5, palette: ['#020812', '#CFF6FF', '#38D3FF'], keywords: ['spec', 'scan', 'technology', 'futuristic', 'readout', 'parameters', 'sensor', 'detected'] },
  'desktop-flythrough': { palette: ['#E7E4F3', '#1D1A2E', '#807A96'], keywords: ['app', 'workflow', 'email', 'files', 'inbox', 'desktop'] },
  spreadsheet: { fit: 0.5, palette: ['#DAD9D3', '#2A2F6C', '#E8382D'], keywords: ['spreadsheet', 'cost', 'budget', 'table', 'column', 'rows', 'cells', 'columns', 'grid of numbers'] },
  'one-bit-dither': { fit: 0.7, palette: ['#16161A', '#E9E6D6', '#E9E6D6'], keywords: ['fax', 'scan', 'signal', 'transmission', 'printing', 'moon', 'space', 'night', 'broadcast', 'beam'] },
  // 12 Light & Lines
  'circuit-board': { palette: ['#05190F', '#F2EEE1', '#D9B25B'], keywords: ['energy', 'electricity', 'circuit', 'power', 'device', 'electronics', 'current'] },
  'firefly-pointillism': { fit: 0.55, palette: ['#050708', '#F5ECC6', '#B2A076'], keywords: ['many', 'together', 'swarm', 'stars', 'night', 'light', 'glow', 'cloud', 'clouds of hydrogen'] },
  'flow-field': { palette: ['#262C38', '#ECE0C4', '#E9D3A6'], keywords: ['wind', 'storm', 'weather', 'current', 'flow', 'flood', 'monsoon', 'magnetic', 'field'] },
  'oscilloscope-math': { fit: 0.75, palette: ['#010402', '#E6FFEC', '#4DFF88'], keywords: ['wave', 'frequency', 'signal', 'megahertz', 'radio', 'oscillation', 'spectrum', 'hydrogen line', 'narrow', 'peak', 'peaked', 'band', 'intensity', 'physics'] },
  'neon-tubes': { palette: ['#0A1626', '#F2F2F2', '#FF3D9E'], keywords: ['neon', 'nightlife', 'shop', 'sign', 'city at night'] },
  // 13 3D & Miniature
  'brick-toy': { fit: 0.1, palette: ['#F2F2EE', '#141414', '#C91A09'], keywords: ['toy', 'kids', 'build a rocket', 'lego'] },
  'paper-popup': { fit: 0.15, palette: ['#F4EEE2', '#2A2420', '#E2683C'], keywords: ['story book', 'children', 'pop-up'] },
  'tilt-shift': { fit: 0.45, palette: ['#E9EEF0', '#141414', '#F2B134'], keywords: ['city', 'traffic', 'transport', 'town', 'aerial', 'from above', 'football pitches', 'field', 'size of'] },
  'lowpoly-island': { fit: 0.2, palette: ['#BFE3E8', '#1E2B33', '#F2A65A'], keywords: ['island', 'world', 'grow', 'grew'] },
  'glass-product': { fit: 0.3, palette: ['#0B0C10', '#F2F4F8', '#8FB8FF'], keywords: ['product', 'device', 'glass', 'launch', 'design'] },
  'memphis-diorama': { fit: 0.1, palette: ['#FFFCF6', '#25214A', '#FF9E7A'], keywords: ['seasons', 'ambient', 'loop'] },
  'isometric-picture-book': { fit: 0.3, palette: ['#F1E8D8', '#2A2E29', '#D0573A'], keywords: ['queue', 'rules', 'seats', 'compare', 'everyday'] },
  'crayon-world': { fit: 0.1, palette: ['#F4EFE3', '#2B2620', '#C8452F'], keywords: ['tribute', 'butterfly', 'kids'] },
  // 14 Instruments & Evidence
  'satellite-briefing': { palette: ['#070B0E', '#F2F5F6', '#FFBE55'], keywords: ['satellite', 'orbit', 'earth', 'climate', 'coastline', 'imagery', 'from space', 'planet', 'rotation', 'drift'] },
  'briefing-board': { palette: ['#0F1418', '#E9EEF0', '#F2A33A'], keywords: ['options', 'decision', 'compare', 'mission', 'ship', 'trade-off', 'alternatives', 'explanations', 'answers'] },
  'lidar-survey': { palette: ['#05080A', '#E2F3DC', '#5C9A7A'], keywords: ['survey', 'ruins', 'terrain', 'archaeology', 'forest', 'point cloud', 'mapped'] },
  microscope: { palette: ['#0B0D0F', '#F4F1EC', '#6FD3C8'], keywords: ['cell', 'molecule', 'microscopic', 'bacteria', 'material', 'crystal', 'atom', 'atoms'] },
  'archive-lighttable': { fit: 0.95, palette: ['#15171A', '#F7F9FB', '#FF5A1F'], keywords: ['archive', 'film', 'negatives', 'photograph', 'record', 'records', 'history', 'documents', 'printout', 'printouts', 'paper', 'stack', 'original', 'decades', 'years old'] },
  'security-xray': { palette: ['#080F1A', '#DDEBFF', '#FF8A3D'], keywords: ['x-ray', 'scan', 'luggage', 'hidden', 'inside', 'screening'] },
  'dark-documentary': { fit: 0.95, palette: ['#0A0E14', '#EEF2F6', '#F2C48D'], keywords: ['radar', 'telescope', 'astronomy', 'astronomers', 'deep space', 'sky', 'survey', 'signal', 'radio', 'star', 'galaxy', 'observatory', 'pulsar', 'magnetar', 'neutron', 'space', 'sagittarius', 'comet', 'comets', 'arecibo'] },
  'thermal-camera': { palette: ['#000008', '#FFF2E0', '#DB3352'], keywords: ['heat', 'temperature', 'warm', 'cold', 'infrared', 'thermal', 'glowing', 'hot'] },
  // 15 Data & Maps
  dataviz: { fit: 0.75, palette: ['#F4F1EA', '#1C1D20', '#D0573A'], keywords: ['data', 'chart', 'trend', 'temperature', 'percent', 'years', 'rise', 'graph', 'average', 'compared', 'weaker', 'brighter', 'strength'] },
  'white-model': { palette: ['#F3F3F1', '#1C1D20', '#FF7A1A'], keywords: ['urban', 'city plan', 'model', 'district', 'buildings'] },
  'data-physical': { palette: ['#1C1D20', '#F2EEE6', '#D2B07A'], keywords: ['annual', 'energy data', 'stack', 'pile', 'physical', 'spiral', 'volume'] },
  'transit-map': { palette: ['#F2EEE5', '#1B1918', '#E8442E'], keywords: ['route', 'network', 'line', 'stations', 'connections', 'path', 'timeline', 'chain'] },
  'map-explainer': { fit: 0.75, palette: ['#0E2230', '#E8D2A6', '#FFA63D'], keywords: ['map', 'border', 'strait', 'river', 'country', 'region', 'territory', 'shipping', 'coordinates', 'direction', 'location', 'ohio', 'puerto rico', 'where', 'pointed'] },
  'pip-simulation': { fit: 0.45, palette: ['#FFF4E6', '#1E2B4A', '#4A6FE3'], keywords: ['simulation', 'evolution', 'game theory', 'population', 'epidemic', 'model', 'probability', 'chance', 'odds'] },
};

// Plain-language "what it needs" for styles the generic group line does not cover well.
const DOC_TREATMENTS = new Set(['caption-slam', 'newsreel-gate', 'countdown-clock', 'symphony-grid', 'investigation-desk', 'constructivist', 'telestrator', 'news-strap']);

const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
const oldBySlug = new Map((old?.styles ?? []).map((s) => [s.slug, s]));

const styles = [];
for (const dir of fs.readdirSync(path.join(lib, 'styles')).sort()) {
  const metaPath = path.join(lib, 'styles', dir, 'style.json');
  if (!fs.existsSync(metaPath)) continue;
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  if (!meta.slug || meta.slug === 'my-style' || !meta.category_en) continue;
  const group = GROUPS[meta.category_en] ?? { enabled: true, weight: 1, fit: 0.4, treatment: 'type-graphic', needs: [] };
  const own = STYLES[meta.slug] ?? {};
  const prev = oldBySlug.get(meta.slug);
  const treatment = own.treatment ?? group.treatment ?? 'type-graphic';
  const entry = {
    slug: meta.slug,
    name: meta.en,
    group: meta.category_en,
    num: meta.num,
    uses: meta.uses ?? [],
    // hand-editable fields: kept from the existing file when present
    enabled: prev?.enabled ?? own.enabled ?? group.enabled,
    weight: prev?.weight ?? group.weight,
    veriova_fit: prev?.veriova_fit ?? own.fit ?? group.fit,
    keywords: prev?.keywords ?? own.keywords ?? [],
    treatment: prev?.treatment ?? treatment,
    palette: prev?.palette ?? (own.palette ? { bg: own.palette[0], fg: own.palette[1], accent: own.palette[2] } : undefined),
    needs: prev?.needs ?? own.needs ?? group.needs,
    render: DOC_TREATMENTS.has(treatment) ? 'dedicated' : 'group-treatment',
  };
  if (!entry.palette) delete entry.palette;
  styles.push(entry);
}
styles.sort((a, b) => String(a.num).localeCompare(String(b.num)) || a.slug.localeCompare(b.slug));

const config = {
  $comment:
    'Lemo styles the director may pick per scene. Edit freely: enabled (on/off), weight (1 normal, 0.35 = sometimes, 0 = never), keywords (scene words that call for the style). scripts/build-lemo-catalog.mjs keeps your edits when it refreshes the list.',
  main_style: old?.main_style ?? 'veriova-paper-collage',
  min_styles_per_video: old?.min_styles_per_video ?? 3,
  max_styles_per_video: old?.max_styles_per_video ?? 5,
  max_accent_share: old?.max_accent_share ?? 0.5,
  min_scene_score: old?.min_scene_score ?? 1.5,
  excluded_groups: old?.excluded_groups ?? ['Cartoons', 'Games'],
  styles,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `${JSON.stringify(config, null, 2)}\n`);
const on = styles.filter((s) => s.enabled && s.weight > 0).length;
console.log(`Wrote ${path.relative(process.cwd(), OUT)}: ${styles.length} styles, ${on} switched on (library: ${lib}).`);
