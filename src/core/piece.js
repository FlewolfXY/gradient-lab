/*
 * A piece: one reading of one painting, plus everything you did to it.
 *
 * The stored notes are the source of truth for the sound. The arranger is only
 * a tool that writes into bars you have not locked or edited by hand, so
 * changing the reading, the key or a single bar never rewrites what you kept.
 * Every operation returns a new piece (the old one stays valid for undo).
 */
import { clamp } from './rng.js';
import { extractPalette, recast } from './palette.js';
import { buildField, slotStats, normalizeReading, arrivalAt, SLOTS_PER_BAR } from './field.js';
import { makePlan, composeBar, ROLES } from './compose.js';
import { SCALES } from './harmony.js';

export const PIECE_FORMAT = 'gradient-lab-piece';
export const PIECE_VERSION = 1;
/** Bumped whenever the arranger would write different notes for the same painting. */
export const ARRANGER_VERSION = 1;
export const WORLDS = ['native', 'piano', 'ice', 'forest', 'machine'];
export const MAX_MARKS = 320;
const MAX_NOTES_PER_BAR = 64;
const PITCHED = ROLES.filter(role => role !== 'stroke');

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const emptyBar = () => ({ lock: false, density: 0, dyn: 1, chord: null });
const mod12 = n => ((n % 12) + 12) % 12;

/**
 * Everything derived from the pixels and the piece's choices. Not stored.
 * `palette` is the painting's own palette; a lead chosen by hand (`piece.lead`) re-deals the jobs on top of it.
 */
export function buildContext(image, piece, palette = null) {
  palette = recast(palette || extractPalette(image), piece.lead);
  const field = buildField(image, piece.reading);
  const stats = slotStats(image, palette, field, piece.reading.bars);
  const plan = makePlan(image, palette, stats, piece.music, piece.bars);
  return { image, palette, field, stats, plan };
}

function castFrom(palette, previous = []) {
  const players = [...palette.players.map(p => ({ role: p.role, name: p.name, rgb: p.rgb })),
    { role: 'stroke', name: '笔触', rgb: [226, 220, 205] }];
  return players.map(player => {
    const old = previous.find(p => p.role === player.role);
    return { ...player, timbre: old?.timbre ?? null, volume: old?.volume ?? 1, mute: old?.mute ?? false };
  });
}

/** A fresh piece for a painting: read it, cast the band, write every bar. */
export function createPiece(image, { imageRef, title = '未命名', reading = {}, music = {}, world = 'native', lead = null } = {}, palette = null) {
  const normalReading = normalizeReading(reading);
  let piece = {
    format: PIECE_FORMAT, version: PIECE_VERSION, arranger: ARRANGER_VERSION,
    id: newId(), title: String(title).slice(0, 120), createdAt: Date.now(), updatedAt: Date.now(),
    image: imageRef || { kind: 'gallery', id: '' },
    reading: normalReading,
    music: { tonicPc: music.tonicPc ?? null, mode: music.mode ?? null, tempo: music.tempo ?? null, seed: music.seed ?? image.hash },
    world: WORLDS.includes(world) ? world : 'native', lead: Number.isInteger(lead) ? lead : null,
    cast: [], bars: Array.from({ length: normalReading.bars }, emptyBar), vary: {}, parts: {}, hand: {}, marks: [],
  };
  const ctx = buildContext(image, piece, palette);
  piece.reading = ctx.field.reading;
  piece.lead = ctx.palette.lead ?? null;
  piece.cast = castFrom(ctx.palette);
  piece = writeBars(piece, ctx, { force: true });
  return { piece: withInfo(piece, ctx), ctx };
}

const roleBars = (piece, role, fill) => Array.from({ length: piece.bars.length }, (_, b) => fill(b));

/**
 * Let the arranger write. Without `force` it leaves locked bars and hand-edited parts alone.
 * @param only optional {bars?: number[], roles?: string[]}
 */
export function writeBars(piece, ctx, { force = false, bars = null, roles = null } = {}) {
  const parts = {}, hand = {}, vary = {};
  for (const role of ctx.plan.roles) {
    const oldNotes = piece.parts[role], oldHand = piece.hand[role], oldVary = piece.vary[role];
    vary[role] = roleBars(piece, role, b => oldVary?.[b] ?? 0);
    hand[role] = roleBars(piece, role, b => (force ? false : Boolean(oldHand?.[b])));
    parts[role] = roleBars(piece, role, b => {
      const targeted = (!bars || bars.includes(b)) && (!roles || roles.includes(role));
      const kept = !force && (piece.bars[b].lock || hand[role][b]);
      if (oldNotes?.[b] && (!targeted || kept)) return oldNotes[b];
      return composeBar(ctx.plan, b, role, vary[role][b], piece.bars[b]);
    });
  }
  return { ...piece, parts, hand, vary, updatedAt: Date.now() };
}

/** "Say it another way": a new variation for the chosen bars. Locked bars and hand edits stay. */
export function rerollBars(piece, ctx, bars, roles = null) {
  const vary = { ...piece.vary };
  for (const role of ctx.plan.roles) {
    if (roles && !roles.includes(role)) continue;
    vary[role] = (vary[role] || []).map((v, b) => (bars.includes(b) && !piece.bars[b].lock && !piece.hand[role]?.[b] ? v + 1 : v));
  }
  return writeBars({ ...piece, vary }, ctx, { bars: bars.filter(b => !piece.bars[b].lock), roles });
}

export function setBarLock(piece, bars, lock) {
  return { ...piece, updatedAt: Date.now(), bars: piece.bars.map((bar, b) => (bars.includes(b) ? { ...bar, lock: Boolean(lock) } : bar)) };
}

/**
 * Bar-level gestures: density (−2…2), dyn (0.3…1.6) and chord. A chord change needs a
 * rebuilt context; pass the image so it can be made here. Returns {piece, ctx}.
 */
export function tweakBars(piece, ctx, bars, change) {
  const next = { ...piece, bars: piece.bars.map((bar, b) => {
    if (!bars.includes(b)) return bar;
    const out = { ...bar };
    if ('density' in change) out.density = clamp(Math.round(change.density), -2, 2);
    if ('densityBy' in change) out.density = clamp(bar.density + Math.round(change.densityBy), -2, 2);
    if ('dyn' in change) out.dyn = clamp(Number(change.dyn) || 1, 0.3, 1.6);
    if ('dynBy' in change) out.dyn = clamp(Math.round(bar.dyn * change.dynBy * 100) / 100, 0.3, 1.6);
    if ('chord' in change) out.chord = change.chord ? { degree: String(change.chord.degree), borrowed: Boolean(change.chord.borrowed) } : null;
    return out;
  }) };
  const nextCtx = 'chord' in change ? buildContext(ctx.image, next, ctx.palette) : ctx;
  // A gesture on a bar is an explicit request, so it reaches locked bars too; hand-edited
  // parts keep their notes and only follow loudness changes.
  let written = writeBars({ ...next, bars: next.bars.map((bar, b) => (bars.includes(b) ? { ...bar, lock: false } : bar)) }, nextCtx, { bars });
  written = { ...written, bars: next.bars };
  if ('dyn' in change || 'dynBy' in change) {
    const parts = { ...written.parts };
    for (const role of Object.keys(parts)) {
      parts[role] = parts[role].map((notes, b) => {
        if (!bars.includes(b) || !written.hand[role]?.[b]) return notes;
        const ratio = next.bars[b].dyn / (piece.bars[b].dyn || 1);
        return notes.map(note => ({ ...note, v: clamp(Math.round(note.v * ratio), 1, 127) }));
      });
    }
    written = { ...written, parts };
  }
  return { piece: written, ctx: nextCtx };
}

function cleanNote(note, role) {
  if (!note || ![note.t, note.d, note.p, note.v].every(Number.isFinite)) return null;
  return {
    t: clamp(Math.round(note.t * 1000) / 1000, 0, 3.999), d: clamp(Math.round(note.d * 1000) / 1000, 0.05, 8),
    p: clamp(Math.round(note.p), role === 'stroke' ? 27 : 24, role === 'stroke' ? 87 : 108),
    v: clamp(Math.round(note.v), 1, 127),
    x: clamp(Number.isFinite(note.x) ? note.x : 0.5, 0, 1), y: clamp(Number.isFinite(note.y) ? note.y : 0.5, 0, 1),
  };
}
const cleanNotes = (notes, role) => (Array.isArray(notes) ? notes : []).slice(0, MAX_NOTES_PER_BAR)
  .map(note => cleanNote(note, role)).filter(Boolean).sort((a, b) => a.t - b.t || a.p - b.p);

/** Replace one voice's notes in one bar with your own. That part is yours from now on. */
export function setNotes(piece, role, b, notes) {
  if (!piece.parts[role] || b < 0 || b >= piece.bars.length) return piece;
  return {
    ...piece, updatedAt: Date.now(),
    parts: { ...piece.parts, [role]: piece.parts[role].map((old, index) => (index === b ? cleanNotes(notes, role) : old)) },
    hand: { ...piece.hand, [role]: (piece.hand[role] || []).map((flag, index) => (index === b ? true : flag)) },
  };
}

/** Hand the bars back to the arranger (keeps the variation you had). */
export function resetBars(piece, ctx, bars, roles = null) {
  const hand = { ...piece.hand };
  for (const role of Object.keys(hand)) {
    if (!roles || roles.includes(role)) hand[role] = hand[role].map((flag, b) => (bars.includes(b) ? false : flag));
  }
  const cleared = { ...piece, hand, bars: piece.bars.map((bar, b) => (bars.includes(b) ? { ...emptyBar(), lock: false } : bar)) };
  const nextCtx = bars.some(b => piece.bars[b].chord) ? buildContext(ctx.image, cleared, ctx.palette) : ctx;
  return { piece: writeBars(cleared, nextCtx, { bars, roles }), ctx: nextCtx };
}

/** Move a pitch from one key to another, keeping its scale degree and any accidental. */
export function remapPitch(pitch, from, to) {
  const rel = mod12(pitch - from.tonicPc), base = pitch - rel;
  const oldScale = SCALES[from.mode], newScale = SCALES[to.mode];
  let degree = 0;
  for (let k = 0; k < 7; k++) if (oldScale[k] <= rel) degree = k;
  const shift = mod12(to.tonicPc - from.tonicPc + 6) - 6;
  return base + shift + newScale[degree] + (rel - oldScale[degree]);
}

/**
 * Change how the painting is read (path, bars) or the musical choices (key, tempo, seed).
 * Bars you locked or edited keep their notes; a new key carries them along by scale degree.
 * Changing the number of bars is a fresh reading: everything is rewritten.
 * `lead` puts another colour family in the lead (an index into the palette; null = let the painting decide).
 */
export function changeReading(piece, image, palette, { reading, music, lead } = {}) {
  const oldKey = { tonicPc: piece.info?.tonicPc, mode: piece.info?.mode };
  const nextReading = reading ? normalizeReading({ ...piece.reading, ...reading }) : piece.reading;
  const nextMusic = music ? { ...piece.music, ...music } : piece.music;
  const resized = nextReading.bars !== piece.bars.length;
  let next = { ...piece, reading: nextReading, music: nextMusic };
  if (lead !== undefined) next.lead = Number.isInteger(lead) ? lead : null;
  if (resized) next = { ...next, bars: Array.from({ length: nextReading.bars }, emptyBar), parts: {}, hand: {}, vary: {} };
  const ctx = buildContext(image, next, palette);
  next.reading = ctx.field.reading;
  if (lead !== undefined) {
    next.lead = ctx.palette.lead ?? null;
    next.cast = castFrom(ctx.palette, next.cast);
    // Voices that no longer exist leave with their notes; marks follow their voice or fall back to the lead.
    next.marks = next.marks.map(mark => (ctx.plan.roles.includes(mark.role) ? mark : { ...mark, role: 'lead' }));
  }
  const newKey = { tonicPc: ctx.plan.tonicPc, mode: ctx.plan.mode };
  if (!resized && Number.isInteger(oldKey.tonicPc) && (oldKey.tonicPc !== newKey.tonicPc || oldKey.mode !== newKey.mode)) {
    const parts = { ...next.parts };
    for (const role of PITCHED) {
      if (parts[role]) parts[role] = parts[role].map(notes => notes.map(note => ({ ...note, p: remapPitch(note.p, oldKey, newKey) })));
    }
    next = { ...next, parts, marks: next.marks.map(mark => ({ ...mark, p: remapPitch(mark.p, oldKey, newKey) })) };
  }
  next = writeBars(next, ctx, { force: resized });
  return { piece: withInfo(next, ctx), ctx };
}

/** A small snapshot of the facts shown in lists, so a saved piece needs no re-analysis to be described. */
export function withInfo(piece, ctx) {
  return { ...piece, info: { key: ctx.plan.key, tonicPc: ctx.plan.tonicPc, mode: ctx.plan.mode, tempo: ctx.plan.tempo } };
}

export function setCast(piece, role, change) {
  return { ...piece, updatedAt: Date.now(), cast: piece.cast.map(player => {
    if (player.role !== role) return player;
    const out = { ...player };
    if ('volume' in change) out.volume = clamp(Number(change.volume) || 0, 0, 1.5);
    if ('mute' in change) out.mute = Boolean(change.mute);
    if ('timbre' in change) out.timbre = change.timbre ? String(change.timbre).slice(0, 24) : null;
    return out;
  }) };
}

// ---------- sound-paint marks ----------

/** Pitch for a dab of sound: height on the canvas → a pentatonic tone of the key, so any stroke sounds right. */
export function markPitch(plan, role, y) {
  const [lo, hi] = role === 'ground' ? [36, 55] : role === 'mass' ? [48, 72] : role === 'accent' ? [72, 96] : [55, 88];
  const steps = plan.mode === 'major' ? [0, 2, 4, 7, 9] : [0, 3, 5, 7, 10];
  const target = hi - clamp(y, 0, 1) * (hi - lo);
  let best = lo, bestD = Infinity;
  for (let n = lo; n <= hi; n++) {
    if (!steps.includes(mod12(n - plan.tonicPc))) continue;
    const d = Math.abs(n - target);
    if (d < bestD) { bestD = d; best = n; }
  }
  return best;
}

export function addMark(piece, ctx, { x, y, role, stroke = 0 }) {
  if (!PITCHED.includes(role) || !ctx.plan.roles.includes(role)) return piece;
  const mark = { x: Math.round(clamp(x, 0, 1) * 1000) / 1000, y: Math.round(clamp(y, 0, 1) * 1000) / 1000, role,
    p: markPitch(ctx.plan, role, y), v: role === 'mass' ? 62 : 86, d: role === 'mass' ? 2 : role === 'ground' ? 1.25 : 0.5, stroke };
  const marks = [...piece.marks, mark];
  return { ...piece, updatedAt: Date.now(), marks: marks.slice(Math.max(0, marks.length - MAX_MARKS)) };
}

/** When each mark sounds: the moment the reading reaches the place it was painted. */
export function markNotes(piece, ctx) {
  const total = piece.bars.length * 4;
  return piece.marks.map((mark, index) => {
    const beat = Math.min(total - 0.25, Math.round(arrivalAt(ctx.image, ctx.field, mark.x, mark.y) * total * 4) / 4);
    return { ...mark, index, beat };
  });
}

// ---------- flat views ----------

/** All notes of the piece with absolute beats, per voice (hand-painted marks under 'marks'). */
export function flatten(piece, ctx = null) {
  const tracks = {};
  for (const [role, bars] of Object.entries(piece.parts)) {
    tracks[role] = bars.flatMap((notes, b) => notes.map((note, k) => ({ ...note, beat: b * 4 + note.t, bar: b, k })));
  }
  if (ctx) tracks.marks = markNotes(piece, ctx);
  return tracks;
}

// ---------- validation for anything that comes from outside (files, links, storage) ----------

export function normalizePiece(input) {
  if (!input || typeof input !== 'object' || input.format !== PIECE_FORMAT) throw new TypeError('这不是 Gradient Lab 的小曲文件');
  if (!Number.isInteger(input.version) || input.version < 1 || input.version > PIECE_VERSION) throw new TypeError('这份小曲来自更新的版本，请先更新 Gradient Lab');
  const reading = normalizeReading(input.reading);
  const count = reading.bars;
  const image = input.image?.kind === 'upload'
    ? { kind: 'upload', name: String(input.image.name || '我的画').slice(0, 120) }
    : { kind: 'gallery', id: String(input.image?.id || '').slice(0, 40) };
  const music = input.music || {};
  const bars = Array.from({ length: count }, (_, b) => {
    const bar = input.bars?.[b] || {};
    return {
      lock: Boolean(bar.lock), density: clamp(Math.round(Number(bar.density) || 0), -2, 2), dyn: clamp(Number(bar.dyn) || 1, 0.3, 1.6),
      chord: bar.chord && typeof bar.chord.degree === 'string' ? { degree: bar.chord.degree.slice(0, 6), borrowed: Boolean(bar.chord.borrowed) } : null,
    };
  });
  const parts = {}, hand = {}, vary = {};
  for (const role of ROLES) {
    if (!Array.isArray(input.parts?.[role])) continue;
    parts[role] = Array.from({ length: count }, (_, b) => cleanNotes(input.parts[role][b], role));
    hand[role] = Array.from({ length: count }, (_, b) => Boolean(input.hand?.[role]?.[b]));
    vary[role] = Array.from({ length: count }, (_, b) => clamp(Math.round(Number(input.vary?.[role]?.[b]) || 0), 0, 9999));
  }
  const cast = (Array.isArray(input.cast) ? input.cast : []).filter(p => p && ROLES.includes(p.role)).slice(0, ROLES.length).map(p => ({
    role: p.role, name: String(p.name || '').slice(0, 12),
    rgb: Array.isArray(p.rgb) && p.rgb.length === 3 ? p.rgb.map(v => clamp(Math.round(Number(v) || 0), 0, 255)) : [200, 200, 200],
    timbre: typeof p.timbre === 'string' ? p.timbre.slice(0, 24) : null,
    volume: clamp(Number.isFinite(p.volume) ? p.volume : 1, 0, 1.5), mute: Boolean(p.mute),
  }));
  const marks = (Array.isArray(input.marks) ? input.marks : []).slice(-MAX_MARKS).filter(m => m && PITCHED.includes(m.role)
    && [m.x, m.y, m.p, m.v, m.d].every(Number.isFinite)).map(m => ({
    x: clamp(m.x, 0, 1), y: clamp(m.y, 0, 1), role: m.role, p: clamp(Math.round(m.p), 24, 108),
    v: clamp(Math.round(m.v), 1, 127), d: clamp(m.d, 0.1, 8), stroke: Math.round(Number(m.stroke) || 0),
  }));
  const info = input.info && Number.isInteger(input.info.tonicPc) && ['major', 'minor'].includes(input.info.mode)
    ? { key: String(input.info.key || '').slice(0, 20), tonicPc: mod12(input.info.tonicPc), mode: input.info.mode, tempo: clamp(Math.round(Number(input.info.tempo) || 80), 40, 160) }
    : null;
  return {
    format: PIECE_FORMAT, version: PIECE_VERSION,
    arranger: Number.isInteger(input.arranger) ? input.arranger : ARRANGER_VERSION,
    id: typeof input.id === 'string' && input.id ? input.id.slice(0, 60) : newId(),
    title: String(input.title || '未命名').slice(0, 120),
    createdAt: Number.isFinite(input.createdAt) ? input.createdAt : Date.now(),
    updatedAt: Number.isFinite(input.updatedAt) ? input.updatedAt : Date.now(),
    image, reading,
    music: {
      tonicPc: Number.isInteger(music.tonicPc) ? mod12(music.tonicPc) : null,
      mode: ['major', 'minor'].includes(music.mode) ? music.mode : null,
      tempo: Number.isFinite(music.tempo) ? clamp(Math.round(music.tempo), 40, 160) : null,
      seed: Number.isFinite(music.seed) ? music.seed >>> 0 : 0,
    },
    world: WORLDS.includes(input.world) ? input.world : 'native',
    lead: Number.isInteger(input.lead) && input.lead >= 0 && input.lead < 8 ? input.lead : null,
    cast, bars, vary, parts, hand, marks, ...(info ? { info } : {}),
  };
}

/**
 * Open a stored piece against its painting. Stored notes are kept exactly; voices or bars
 * that are missing (older files) are written by the arranger.
 */
export function openPiece(input, image, palette = null) {
  let piece = normalizePiece(input);
  const ctx = buildContext(image, piece, palette);
  piece.reading = ctx.field.reading;
  piece.lead = ctx.palette.lead ?? null;
  piece.cast = castFrom(ctx.palette, piece.cast);
  const complete = ctx.plan.roles.every(role => piece.parts[role]?.length === piece.bars.length);
  if (!complete) piece = writeBars(piece, ctx);
  return { piece: withInfo(piece, ctx), ctx };
}

export const beatsOf = piece => piece.bars.length * 4;
export const slotsOf = piece => piece.bars.length * SLOTS_PER_BAR;
