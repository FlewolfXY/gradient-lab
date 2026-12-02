/*
 * The arranger: turns what the reader saw into a small piece for the
 * painting's own band.
 *
 *   colour family present in a bar  → that voice plays, louder the more there is
 *   stroke density                  → rhythm density (and percussion on busy paintings)
 *   where the lead colour sits      → melodic contour (higher on the canvas = higher)
 *   similar regions of the painting → similar phrases
 *
 * Every bar of every voice is a pure function of (plan, bar, variation, tweak),
 * so one bar can be re-rolled or edited without disturbing its neighbours.
 */
import { mulberry32, hashInts, clamp } from './rng.js';
import { SLOTS_PER_BAR } from './field.js';
import { chooseChords, chordFromChoice, voiceChord, scalePcs, keyName, usesFlats } from './harmony.js';

export const ROLES = ['lead', 'mid', 'accent', 'mass', 'ground', 'stroke'];
export const DRUMS = { shaker: 70, thump: 36, tick: 37 };
const S = SLOTS_PER_BAR;

// Melody rhythm families. Each row is one rhythmic idea at four densities, so a
// phrase keeps its identity while the strokes of the painting thin or thicken it.
const CELLS = [
  [[[0, 8], [8, 8]], [[0, 8], [8, 4], [12, 4]], [[0, 4], [4, 4], [8, 4], [12, 2], [14, 2]], [[0, 4], [4, 2], [6, 2], [8, 4], [12, 2], [14, 2]]],
  [[[0, 12], [12, 4]], [[0, 6], [6, 6], [12, 4]], [[0, 6], [6, 2], [8, 4], [12, 4]], [[0, 3], [3, 3], [6, 2], [8, 3], [11, 3], [14, 2]]],
  [[[0, 8], [8, 8]], [[0, 4], [4, 8], [12, 4]], [[0, 2], [2, 2], [4, 4], [8, 6], [14, 2]], [[0, 2], [2, 2], [4, 2], [6, 2], [8, 4], [12, 2], [14, 2]]],
  [[[0, 6], [6, 10]], [[0, 4], [6, 6], [12, 4]], [[0, 4], [6, 2], [8, 4], [12, 4]], [[0, 2], [2, 4], [6, 2], [8, 2], [10, 4], [14, 2]]],
];
const CADENCES = [[[0, 16]], [[0, 8], [8, 8]], [[0, 4], [4, 4], [8, 8]], [[0, 2], [2, 2], [4, 4], [8, 8]]];
const ARPS = [
  [0, 1, 2, 3, 2, 1, 2, 1],
  [0, 2, 1, 2, 0, 2, 1, 2],
  [0, 1, 2, 3, 1, 2, 3, 4],
  [0, 1, 2, 0, 1, 2, 0, 2],
  [0, 3, 2, 3, 1, 3, 2, 3],
];
// Small melodic shapes in scale steps. A phrase states one, answers with another, then echoes the first.
const MOTIFS = [
  [0, 1, 2, 1, 0, 1, 2], [0, 2, 1, 3, 2, 1, 0], [2, 1, 0, 1, 2, 3, 2], [0, -1, 0, 2, 1, 0, 1],
  [0, 2, 4, 2, 1, 0, 1], [3, 2, 1, 0, 1, 2, 1], [0, 1, 0, -1, 0, 1, 2], [0, 3, 2, 1, 2, 0, 1],
];
const CADENCE_SHAPE = [1, 0, -1, -2, -1, 0];
const PENTATONIC = { major: [0, 2, 4, 7, 9], minor: [0, 3, 5, 7, 10] };
const AVOID = { major: [5, 11], minor: [2, 8] };

const mod12 = n => ((n % 12) + 12) % 12;
const round3 = n => Math.round(n * 1000) / 1000;

export function autoTempo(global) {
  return 2 * Math.round((66 + 42 * global.busy) / 2);
}

function percentile(values, p) {
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
}

function labelPhrases(features) {
  const dist = (p, q) => Math.hypot(...p.map((v, k) => v - q[k]));
  let sum = 0, pairs = 0;
  for (let i = 0; i < features.length; i++) for (let j = i + 1; j < features.length; j++) { sum += dist(features[i], features[j]); pairs++; }
  const threshold = pairs ? sum / pairs * 0.8 : 0;
  const types = [], phrases = [];
  features.forEach(feature => {
    let best = -1, bestD = Infinity;
    types.forEach((type, index) => { const d = dist(type.feature, feature); if (d < bestD) { bestD = d; best = index; } });
    if (best >= 0 && bestD < threshold) phrases.push({ type: best, occurrence: types[best].count++ });
    else { types.push({ feature, count: 1 }); phrases.push({ type: types.length - 1, occurrence: 0 }); }
  });
  return phrases;
}

/**
 * Everything the arranger needs, derived from the painting and the reading.
 * @param music {{tonicPc?: number, mode?: string, tempo?: number, seed?: number}} explicit choices; omitted = read from the painting
 * @param barTweaks per-bar user choices; only `chord` matters here
 */
export function makePlan(image, palette, stats, music = {}, barTweaks = []) {
  const g = image.global, bars = stats.bars, K = stats.K;
  const tonicPc = Number.isInteger(music.tonicPc) ? mod12(music.tonicPc) : g.tonicPc;
  const mode = music.mode === 'major' || music.mode === 'minor' ? music.mode : g.mode;
  const tempo = Number.isFinite(music.tempo) ? clamp(Math.round(music.tempo), 40, 160) : autoTempo(g);
  const seed = Number.isFinite(music.seed) ? music.seed >>> 0 : image.hash;
  const roleCluster = Object.fromEntries(palette.players.map(player => [player.role, player.cluster]));
  const drive = 0.6 + 0.5 * g.busy;

  const bar = [];
  for (let b = 0; b < bars; b++) {
    let c = 0, sn = 0, sat = 0, val = 0, edge = 0;
    for (let s = b * S; s < (b + 1) * S; s++) {
      const angle = stats.hue[s] * Math.PI / 180, weight = stats.sat[s] + 1e-6;
      c += Math.cos(angle) * weight; sn += Math.sin(angle) * weight;
      sat += stats.sat[s]; val += stats.val[s]; edge += stats.edge[s];
    }
    sat /= S; val /= S; edge /= S;
    const energy = clamp((0.55 * edge + 0.45 * Math.min(1, sat * 1.4)) * drive, 0, 0.999);
    bar.push({
      index: b, hue: (Math.atan2(sn, c) * 180 / Math.PI + 360) % 360, sat, val, edge, energy,
      level: clamp(Math.floor(edge * 4 * (0.55 + 0.6 * g.busy)), 0, 3),
      accLevel: Math.floor(energy * 4),
      percLevel: g.busy < 0.18 ? 0 : clamp((energy < 0.35 ? 0 : energy < 0.55 ? 1 : energy < 0.8 ? 2 : 3) - (g.busy < 0.5 ? 1 : 0), 0, 3),
      share: {}, presence: {},
    });
  }

  // Presence of every colour family, bar by bar and slot by slot.
  const slotShare = {}, maxSlotShare = {};
  for (const [role, cluster] of Object.entries(roleCluster)) {
    const series = new Float32Array(stats.slots);
    let peak = 0, barPeak = 0;
    for (let s = 0; s < stats.slots; s++) { series[s] = stats.share[s * K + cluster]; if (series[s] > peak) peak = series[s]; }
    for (let b = 0; b < bars; b++) {
      let sum = 0;
      for (let s = b * S; s < (b + 1) * S; s++) sum += series[s];
      bar[b].share[role] = sum / S;
      if (bar[b].share[role] > barPeak) barPeak = bar[b].share[role];
    }
    for (let b = 0; b < bars; b++) bar[b].presence[role] = barPeak > 1e-6 ? bar[b].share[role] / barPeak : 0;
    slotShare[role] = series; maxSlotShare[role] = peak;
  }

  // Harmony, then any chord the user picked by hand.
  const chords = chooseChords(bar, g, tonicPc, mode);
  for (let b = 0; b < bars; b++) {
    const chosen = chordFromChoice(barTweaks[b]?.chord, tonicPc, mode, bar[b].sat);
    bar[b].chord = chosen ? { ...chosen, reason: '这个和弦是你亲手选的', departure: chords[b].departure, chosen: true } : chords[b];
    bar[b].voicing = voiceChord(bar[b].chord, [55, 59, 62, 67]);
  }

  // Phrases of four bars; regions that look alike sing alike.
  const phraseCount = Math.ceil(bars / 4);
  const features = Array.from({ length: phraseCount }, (_, p) => {
    const members = bar.slice(p * 4, p * 4 + 4);
    const mean = pickValue => members.reduce((sum, m) => sum + pickValue(m), 0) / members.length;
    return [mean(m => Math.cos(m.hue * Math.PI / 180) * m.sat), mean(m => Math.sin(m.hue * Math.PI / 180) * m.sat), mean(m => m.val), mean(m => m.edge)];
  });
  const phrase = labelPhrases(features);

  // Where each voice's colour sits at each moment (falls back to where the eye goes).
  const position = (role, slot) => {
    const cluster = roleCluster[role];
    if (cluster !== undefined && stats.share[slot * K + cluster] > 0.02) return [stats.cx[slot * K + cluster], stats.cy[slot * K + cluster]];
    return [stats.eyeX[slot], stats.eyeY[slot]];
  };

  // Melodic height. Bar by bar it follows where the lead colour sits on the canvas (for a
  // top-down reading: its left–right position) and how bright the region is; inside a bar the
  // small movements of that colour bend the phrase.
  const sideways = stats.reading?.type === 'tb';
  const raw = new Float32Array(stats.slots);
  for (let s = 0; s < stats.slots; s++) {
    const [x, y] = position('lead', s);
    raw[s] = sideways ? x : 1 - y;
  }
  const barRaw = bar.map((_, b) => { let sum = 0; for (let s = b * S; s < (b + 1) * S; s++) sum += raw[s]; return sum / S; });
  const normalise = values => {
    const lo = percentile(values, 0.1), hi = percentile(values, 0.9);
    return values.map(v => (hi - lo > 1e-4 ? clamp((v - lo) / (hi - lo), 0, 1) : 0.5));
  };
  const posN = normalise(barRaw), valN = normalise(bar.map(m => m.val));
  const mixed = bar.map((_, b) => 0.6 * posN[b] + 0.4 * valN[b]);
  const height = mixed.map((v, b) => (mixed[Math.max(0, b - 1)] + 2 * v + mixed[Math.min(bars - 1, b + 1)]) / 4);
  const detail = new Float32Array(stats.slots);
  let spread = 0;
  for (let s = 0; s < stats.slots; s++) {
    const smooth = (raw[Math.max(0, s - 1)] + 2 * raw[s] + raw[Math.min(stats.slots - 1, s + 1)]) / 4;
    detail[s] = smooth - barRaw[Math.floor(s / S)];
    spread += detail[s] * detail[s];
  }
  spread = Math.sqrt(spread / stats.slots);
  for (let s = 0; s < stats.slots; s++) detail[s] = spread > 1e-5 ? clamp(detail[s] / spread, -1.6, 1.6) : 0;

  const lead = palette.players.find(player => player.role === 'lead');
  const accent = palette.players.find(player => player.role === 'accent');
  const centre = clamp(63 + Math.round((lead?.lab[0] ?? 70) / 10) + Math.round((g.brightness - 0.5) * 4), 62, 76);
  const span = 8 + Math.round(4 * Math.min(1, g.contrast / 0.35));
  const register = {
    lead: { centre, span, lo: centre - 11, hi: centre + 12 },
    accent: (accent?.lab[0] ?? 70) > 55 ? { lo: 76, hi: 96 } : { lo: 64, hi: 86 },
    mid: { lo: 55, hi: 66 },
    ground: { lo: 36, hi: 47 },
  };

  const plan = {
    bars, slots: stats.slots, tonicPc, mode, tempo, seed, flats: usesFlats(tonicPc, mode), key: keyName(tonicPc, mode),
    scale: scalePcs(tonicPc, mode), global: g, bar, phrase, height, detail, register, roleCluster, slotShare, maxSlotShare,
    roles: [...palette.players.map(player => player.role), 'stroke'],
    style: { arp: hashInts(seed, 77) % ARPS.length, cell: hashInts(seed, 91) % CELLS.length, motif: hashInts(seed, 59) % MOTIFS.length },
    position,
  };
  // Where the melody wants to be at each barline, so bars join smoothly yet stay independent.
  plan.anchor = bar.map((meta, b) => nearest(leadPool(plan, meta.chord.scale), barTarget(plan, b)));
  return plan;
}

const nearest = (list, target) => list.reduce((best, n) => (Math.abs(n - target) < Math.abs(best - target) ? n : best), list[0]);
const barTarget = (plan, b) => plan.register.lead.centre + (plan.height[b] - 0.5) * plan.register.lead.span;
function leadPool(plan, scale) {
  const { lo, hi } = plan.register.lead, pool = [];
  for (let n = lo; n <= hi; n++) if (scale.includes(mod12(n))) pool.push(n);
  return pool;
}

/** Pitch classes that sit a semitone above a chord tone: they grind against the chord when held. */
function rubbing(chord) {
  const out = new Set();
  for (const pc of chord.pcs) if (!chord.pcs.includes(mod12(pc + 1))) out.add(mod12(pc + 1));
  return out;
}

const tweakOf = tweak => ({ density: clamp(Math.round(tweak?.density ?? 0), -2, 2), dyn: clamp(Number(tweak?.dyn) || 1, 0.3, 1.6) });
const finish = (notes, dyn) => notes.sort((a, b) => a.t - b.t || a.p - b.p).map(note => ({
  t: round3(note.t), d: round3(Math.max(0.05, note.d)), p: Math.round(note.p),
  v: clamp(Math.round(note.v * dyn), 1, 127), x: round3(note.x), y: round3(note.y),
}));

function leadCell(plan, b, level, variation) {
  const phrase = plan.phrase[Math.floor(b / 4)], pos = b % 4;
  if (pos === 3 || b === plan.bars - 1) return CADENCES[level];
  // The third bar of a phrase echoes the first; a returning phrase keeps its rhythm.
  const source = pos === 2 ? 0 : pos;
  const family = (plan.style.cell + phrase.type * 2 + source + hashInts(plan.seed, 31, phrase.type, source) % 2 + variation) % CELLS.length;
  return CELLS[family][level];
}

function leadBar(plan, b, variation, tweak) {
  const meta = plan.bar[b], rnd = mulberry32(hashInts(plan.seed, b, variation, 11));
  const presence = meta.presence.lead ?? 1;
  // The lead never vanishes; where its colour is scarce it only steps back.
  const level = clamp(meta.level + tweak.density - (presence < 0.12 ? 1 : 0), 0, 3);
  const loudness = 0.68 + 0.32 * Math.sqrt(presence);
  const cell = leadCell(plan, b, level, variation);
  const pool = leadPool(plan, meta.chord.scale);
  const triad = meta.chord.pcs.slice(0, 3);
  const chordTones = pool.filter(n => triad.includes(mod12(n)));
  const avoid = AVOID[plan.mode].map(step => mod12(plan.tonicPc + step)).filter(pc => !meta.chord.pcs.includes(pc));
  const rub = rubbing(meta.chord);
  const last = b === plan.bars - 1, pos = b % 4, cadence = pos === 3 || last;
  const phrase = plan.phrase[Math.floor(b / 4)];
  const shape = cadence ? CADENCE_SHAPE
    : MOTIFS[(plan.style.motif + phrase.type * 3 + (pos === 1 ? 4 : 0) + variation) % MOTIFS.length];
  const centre = barTarget(plan, b);
  const notes = [];
  let previous = plan.anchor[b], repeats = 0;
  cell.forEach(([on, length], index) => {
    const slot = b * S + on;
    const target = centre + shape[index % shape.length] * 1.8 + plan.detail[slot] * 2.2 + (variation ? rnd() * 3 - 1.5 : 0);
    const strong = on % 8 === 0, final = index === cell.length - 1;
    let candidates = strong && chordTones.length ? chordTones : pool;
    if (final && last) {
      const home = pool.filter(n => mod12(n) === plan.tonicPc);
      if (home.length) candidates = home;
    } else if (last) {
      // Approach the final home note from a neighbour instead of sitting on it early.
      const others = pool.filter(n => mod12(n) !== plan.tonicPc);
      if (others.length) candidates = others;
    } else if (final && cadence && chordTones.length) candidates = chordTones;
    const next = !last && final ? plan.anchor[b + 1] : null;
    let best = candidates[0], bestCost = Infinity;
    for (const c of candidates) {
      const leap = Math.abs(c - previous);
      let cost = Math.abs(c - target);
      if (leap > 7) cost += 100;                      // never more than a fifth
      else if (leap > 4) cost += 0.6 * (leap - 4);    // steps and thirds sing best
      if (c === previous && index > 0) cost += 2 + 2.5 * repeats;
      if (!strong && avoid.includes(mod12(c))) cost += 1.2;
      if (rub.has(mod12(c))) cost += length >= 4 ? 6 : 1.6;   // never rest a semitone above a chord tone
      if (next !== null) cost += 0.4 * Math.abs(c - next);
      if (cost < bestCost) { bestCost = cost; best = c; }
    }
    repeats = best === previous && index > 0 ? repeats + 1 : 0;
    previous = best;
    const [x, y] = plan.position('lead', slot);
    const accent = on === 0 ? 8 : on % 8 === 0 ? 4 : on % 4 === 0 ? 0 : -4;
    const velocity = (66 + 24 * meta.energy + accent + (best - centre) * 0.6 + (rnd() * 6 - 3)) * loudness;
    // Cadence notes end a little early: the phrase takes a breath.
    const hold = final && cadence ? 0.78 : 0.94;
    notes.push({ t: on / 4, d: length / 4 * hold, p: best, v: velocity, x, y });
  });
  return notes;
}

function midBar(plan, b, variation, tweak) {
  const meta = plan.bar[b], presence = meta.presence.mid ?? 0;
  if (presence < 0.04 && tweak.density <= 0) return [];
  const level = clamp(meta.accLevel + tweak.density + (presence < 0.3 ? -1 : 0), 0, 3);
  const { lo, hi } = plan.register.mid;
  let root = lo;
  while (mod12(root) !== meta.chord.rootPc) root++;
  if (root > hi) root -= 12;
  const pcs = meta.chord.pcs.length >= 5 ? [meta.chord.pcs[0], meta.chord.pcs[1], meta.chord.pcs[2], meta.chord.pcs[4]] : meta.chord.pcs;
  const tones = [root];
  for (let k = 1; k < 6; k++) {
    const pc = pcs[k % pcs.length];
    let note = tones[k - 1] + 1;
    while (mod12(note) !== pc) note++;
    tones.push(note);
  }
  const family = (plan.style.arp + variation) % ARPS.length, seq = ARPS[family];
  const rnd = mulberry32(hashInts(plan.seed, b, variation, 23));
  const steps = level === 0 ? [[0, 8, seq[0]], [8, 8, seq[2]]]
    : level === 1 ? [0, 1, 2, 3].map(k => [k * 4, 4, seq[k * 2]])
      : seq.map((tone, k) => [k * 2, 2, tone]);
  if (level === 3) steps.push([7, 1, seq[4]], [15, 1, seq[1]]);
  const base = 42 + 30 * Math.sqrt(presence) + 8 * meta.energy;
  return steps.map(([on, length, tone]) => {
    const [x, y] = plan.position('mid', b * S + on);
    const accent = family === 3 ? ([0, 6, 12].includes(on) ? 8 : -2) : on % 8 === 0 ? 6 : on % 4 === 0 ? 2 : -3;
    return { t: on / 4, d: Math.min(4 - on / 4, length / 4 * 1.7), p: tones[tone], v: base + accent + (rnd() * 4 - 2), x, y };
  });
}

function accentBar(plan, b, variation, tweak) {
  const series = plan.slotShare.accent, peak = plan.maxSlotShare.accent;
  if (!series || !(peak > 1e-4)) return [];
  const meta = plan.bar[b], threshold = 0.3 * peak;
  const at = slot => series[clamp(slot, 0, plan.slots - 1)];
  let hits = [];
  for (let s = b * S; s < (b + 1) * S; s++) {
    if (series[s] >= threshold && series[s] >= at(s - 1) && series[s] > at(s + 1)) hits.push(s);
  }
  if (!hits.length && meta.share.accent >= threshold * 0.5) {
    let top = b * S;
    for (let s = b * S; s < (b + 1) * S; s++) if (series[s] > series[top]) top = s;
    hits.push(top);
  }
  const limit = clamp(1 + meta.accLevel + tweak.density, 1, 5);
  hits = hits.sort((p, q) => series[q] - series[p]).slice(0, limit).sort((p, q) => p - q);
  const { lo, hi } = plan.register.accent;
  const rub = rubbing(meta.chord);
  const sweet = meta.chord.borrowed ? [] : PENTATONIC[plan.mode].map(step => mod12(plan.tonicPc + step)).filter(pc => meta.chord.scale.includes(pc) && !rub.has(pc));
  const allowed = [];
  for (let n = lo; n <= hi; n++) if (meta.chord.pcs.includes(mod12(n)) || sweet.includes(mod12(n))) allowed.push(n);
  const rnd = mulberry32(hashInts(plan.seed, b, variation, 37));
  const notes = [], used = new Set();
  let previous = null;
  for (const slot of hits) {
    const on = (slot - b * S) - (meta.accLevel < 3 ? (slot - b * S) % 2 : 0);
    if (used.has(on)) continue;
    used.add(on);
    const [x, y] = plan.position('accent', slot);
    const target = lo + (1 - y) * (hi - lo) + (variation ? rnd() * 8 - 4 : 0);
    const ranked = [...allowed].sort((p, q) => Math.abs(p - target) - Math.abs(q - target));
    const pitch = ranked.find(n => n !== previous) ?? ranked[0];
    previous = pitch;
    notes.push({ t: on / 4, d: 0.5, p: pitch, v: 50 + 36 * Math.min(1, series[slot] / peak) + (rnd() * 4 - 2), x, y });
  }
  return notes;
}

function massBar(plan, b, variation, tweak) {
  const meta = plan.bar[b], presence = meta.presence.mass ?? 1;
  let voicing = variation % 3 ? voiceChord(meta.chord, [55, 59, 62, 67], 52, 74, variation % 3) : [...meta.voicing];
  if (tweak.density < 0 && voicing.length > 3) voicing = voicing.slice(0, 3);
  if (tweak.density > 0) voicing.push(voicing[0] + 12);
  let x = 0, y = 0;
  for (let s = b * S; s < (b + 1) * S; s += 4) { const [px, py] = plan.position('mass', s); x += px / 4; y += py / 4; }
  const velocity = 40 + 16 * presence + 6 * meta.energy;
  return voicing.map((p, k) => ({ t: 0, d: 4, p, v: velocity - k * 1.5, x, y }));
}

function groundBar(plan, b, variation, tweak) {
  const meta = plan.bar[b], presence = meta.presence.ground ?? 1;
  const { lo } = plan.register.ground;
  let root = lo;
  while (mod12(root) !== meta.chord.rootPc) root++;
  const nextChord = plan.bar[(b + 1) % plan.bars].chord;
  let nextRoot = lo;
  while (mod12(nextRoot) !== nextChord.rootPc) nextRoot++;
  // Walk into the next bar from the scale tone just beneath its root.
  let approach = nextRoot - 1;
  while (!meta.chord.scale.includes(mod12(approach))) approach--;
  if (approach < lo - 2) approach += 12;
  const fifth = root + 7, octave = root + 12;
  const level = b === plan.bars - 1 ? 0 : clamp(meta.accLevel + tweak.density, 0, 3);
  const alt = variation % 2 === 1;
  const patterns = [
    [[0, 16, root]],
    alt ? [[0, 8, root], [8, 8, octave]] : [[0, 10, root], [10, 6, fifth]],
    alt ? [[0, 4, root], [4, 4, fifth], [8, 4, octave], [12, 4, approach]] : [[0, 6, root], [6, 2, root], [8, 4, fifth], [12, 4, approach]],
    alt ? [[0, 2, root], [4, 2, octave], [6, 2, root], [8, 2, fifth], [10, 2, octave], [12, 2, root], [14, 2, approach]]
      : [[0, 3, root], [3, 3, root], [6, 2, octave], [8, 3, fifth], [11, 3, root], [14, 2, approach]],
  ];
  const base = 66 + 14 * presence + 10 * meta.energy;
  return patterns[level].map(([on, length, pitch]) => {
    const [x, y] = plan.position('ground', b * S + on);
    return { t: on / 4, d: length / 4 * 0.96, p: pitch, v: base + (on === 0 ? 8 : on % 8 === 0 ? 3 : -4), x, y };
  });
}

function strokeBar(plan, b, variation, tweak) {
  const meta = plan.bar[b];
  const level = clamp(meta.percLevel + (plan.global.busy < 0.18 && tweak.density <= 0 ? 0 : tweak.density), 0, 3);
  if (!level) return [];
  const rnd = mulberry32(hashInts(plan.seed, b, variation, 53));
  const hits = [];
  const add = (on, drum, velocity) => hits.push([on, drum, velocity]);
  if (level === 1) [2, 6, 10, 14].forEach(on => add(on, DRUMS.shaker, 38));
  if (level >= 2) for (let on = 0; on < 16; on += 2) add(on, DRUMS.shaker, on % 4 === 2 ? 50 : 34);
  if (level >= 2) { add(0, DRUMS.thump, 70); add(8, DRUMS.thump, 58); }
  if (level === 3) {
    // Ghost sixteenths in one half of the bar only, so a busy painting grooves instead of rattling.
    const half = (b + variation) % 2 ? 8 : 0;
    for (let on = half + 1; on < half + 8; on += 2) add(on, DRUMS.shaker, 24);
    add(variation % 2 ? 10 : 6, DRUMS.thump, 50); add(4, DRUMS.tick, 52); add(12, DRUMS.tick, 56);
  }
  return hits.map(([on, drum, velocity]) => {
    const slot = b * S + on;
    return { t: on / 4, d: 0.2, p: drum, v: velocity * (0.8 + 0.4 * meta.energy) + (rnd() * 6 - 3), x: plan.position('stroke', slot)[0], y: plan.position('stroke', slot)[1] };
  });
}

const WRITERS = { lead: leadBar, mid: midBar, accent: accentBar, mass: massBar, ground: groundBar, stroke: strokeBar };

/** One bar of one voice. Notes are {t, d (beats within/after the bar), p (MIDI), v (1–127), x, y (source on the canvas)}. */
export function composeBar(plan, b, role, variation = 0, tweak = null) {
  const writer = WRITERS[role];
  if (!writer || b < 0 || b >= plan.bars || !plan.roles.includes(role)) return [];
  const clean = tweakOf(tweak);
  return finish(writer(plan, b, Math.max(0, Math.round(variation) || 0), clean), clean.dyn);
}

/** The whole piece: parts[role][bar] = notes. */
export function composeScore(plan, barTweaks = []) {
  const parts = {};
  for (const role of plan.roles) {
    parts[role] = Array.from({ length: plan.bars }, (_, b) => composeBar(plan, b, role, barTweaks[b]?.v ?? 0, barTweaks[b]));
  }
  return parts;
}
