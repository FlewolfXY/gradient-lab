/*
 * Share links for gallery paintings. A link carries the choices, not the audio:
 * the reading, the key, every bar gesture and variation, hand-edited bars and
 * marks. Opening it replays those choices through the arranger.
 * (An uploaded picture never leaves the device, so it cannot travel in a link.)
 */
import { clamp } from './rng.js';
import { normalizeReading } from './field.js';
import { ROLES } from './compose.js';
import { ARRANGER_VERSION, WORLDS, MAX_MARKS, buildContext, writeBars, setNotes, addMark, withInfo } from './piece.js';

const PITCHED = ROLES.filter(role => role !== 'stroke');
const r3 = n => Math.round(n * 1000) / 1000;

function toBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
function fromBase64Url(value) {
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  return new TextDecoder().decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
}

/** @returns the text after '#' for a link, or null when the piece cannot be shared this way. */
export function encodeShare(piece, galleryTitle = '') {
  if (piece.image?.kind !== 'gallery' || !piece.image.id) return null;
  const { reading, music } = piece;
  const data = {
    v: 1, g: piece.arranger ?? ARRANGER_VERSION, p: piece.image.id,
    r: [reading.type, reading.bars, reading.reverse ? 1 : 0, reading.focus ? reading.focus.map(r3) : null, reading.path ? reading.path.map(point => point.map(r3)) : null],
    m: [music.tonicPc, music.mode, music.tempo, music.seed],
    w: piece.world,
  };
  if (piece.title && piece.title !== galleryTitle) data.t = piece.title;
  if (Number.isInteger(piece.lead)) data.l = piece.lead;
  const cast = {};
  for (const player of piece.cast) if (player.volume !== 1 || player.mute || player.timbre) cast[player.role] = [r3(player.volume), player.mute ? 1 : 0, player.timbre];
  if (Object.keys(cast).length) data.c = cast;
  const bars = {};
  piece.bars.forEach((bar, b) => {
    if (bar.lock || bar.density || bar.dyn !== 1 || bar.chord) bars[b] = [bar.lock ? 1 : 0, bar.density, bar.dyn, bar.chord?.degree ?? null, bar.chord?.borrowed ? 1 : 0];
  });
  if (Object.keys(bars).length) data.b = bars;
  const vary = {}, hand = {};
  for (const role of Object.keys(piece.parts)) {
    const changed = {}, mine = {};
    piece.parts[role].forEach((notes, b) => {
      if (piece.hand[role]?.[b]) mine[b] = notes.map(n => [n.t, n.d, n.p, n.v, r3(n.x), r3(n.y)]);
      else if (piece.vary[role]?.[b]) changed[b] = piece.vary[role][b];
    });
    if (Object.keys(changed).length) vary[role] = changed;
    if (Object.keys(mine).length) hand[role] = mine;
  }
  if (Object.keys(vary).length) data.y = vary;
  if (Object.keys(hand).length) data.h = hand;
  if (piece.marks.length) data.k = piece.marks.map(mark => [r3(mark.x), r3(mark.y), PITCHED.indexOf(mark.role), mark.stroke || 0]);
  return `s=${toBase64Url(JSON.stringify(data))}`;
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const barIndex = (key, bars) => { const b = Number(key); return Number.isInteger(b) && b >= 0 && b < bars ? b : -1; };

/** Parse and validate a link. Anything malformed gives null: a bad link opens the plain painting, never a broken piece. */
export function decodeShare(hash) {
  const match = /(?:^|[#&])s=([A-Za-z0-9_-]{8,60000})(?:&|$)/.exec(String(hash || ''));
  if (!match) return null;
  let data;
  try { data = JSON.parse(fromBase64Url(match[1])); } catch { return null; }
  if (!isObject(data) || data.v !== 1 || typeof data.p !== 'string' || !Array.isArray(data.r) || !Array.isArray(data.m)) return null;
  const reading = normalizeReading({ type: data.r[0], bars: data.r[1], reverse: Boolean(data.r[2]), focus: data.r[3], path: data.r[4] });
  const bars = reading.bars;
  const [tonicPc, mode, tempo, seed] = data.m;
  const share = {
    painting: data.p.slice(0, 40), stale: data.g !== ARRANGER_VERSION, reading,
    music: {
      tonicPc: Number.isInteger(tonicPc) ? ((tonicPc % 12) + 12) % 12 : null, mode: mode === 'major' || mode === 'minor' ? mode : null,
      tempo: Number.isFinite(tempo) ? clamp(Math.round(tempo), 40, 160) : null, ...(Number.isFinite(seed) ? { seed: seed >>> 0 } : {}),
    },
    world: WORLDS.includes(data.w) ? data.w : 'native',
    title: typeof data.t === 'string' ? data.t.slice(0, 120) : null,
    lead: Number.isInteger(data.l) && data.l >= 0 && data.l < 8 ? data.l : null,
    cast: {}, bars: {}, vary: {}, hand: {}, marks: [],
  };
  if (isObject(data.c)) for (const role of ROLES) {
    const entry = data.c[role];
    if (Array.isArray(entry)) share.cast[role] = { volume: clamp(Number(entry[0]) || 0, 0, 1.5), mute: Boolean(entry[1]), timbre: typeof entry[2] === 'string' ? entry[2].slice(0, 24) : null };
  }
  if (isObject(data.b)) for (const [key, entry] of Object.entries(data.b)) {
    const b = barIndex(key, bars);
    if (b < 0 || !Array.isArray(entry)) continue;
    share.bars[b] = { lock: Boolean(entry[0]), density: clamp(Math.round(Number(entry[1]) || 0), -2, 2), dyn: clamp(Number(entry[2]) || 1, 0.3, 1.6),
      chord: typeof entry[3] === 'string' ? { degree: entry[3].slice(0, 6), borrowed: Boolean(entry[4]) } : null };
  }
  if (isObject(data.y)) for (const role of ROLES) {
    if (!isObject(data.y[role])) continue;
    share.vary[role] = {};
    for (const [key, value] of Object.entries(data.y[role])) {
      const b = barIndex(key, bars);
      if (b >= 0 && Number.isInteger(value) && value > 0 && value < 10000) share.vary[role][b] = value;
    }
  }
  if (isObject(data.h)) for (const role of ROLES) {
    if (!isObject(data.h[role])) continue;
    share.hand[role] = {};
    for (const [key, notes] of Object.entries(data.h[role])) {
      const b = barIndex(key, bars);
      if (b < 0 || !Array.isArray(notes)) continue;
      share.hand[role][b] = notes.slice(0, 64).filter(n => Array.isArray(n) && n.slice(0, 4).every(Number.isFinite))
        .map(n => ({ t: n[0], d: n[1], p: n[2], v: n[3], x: Number.isFinite(n[4]) ? n[4] : 0.5, y: Number.isFinite(n[5]) ? n[5] : 0.5 }));
    }
  }
  if (Array.isArray(data.k)) {
    share.marks = data.k.slice(0, MAX_MARKS).filter(m => Array.isArray(m) && Number.isFinite(m[0]) && Number.isFinite(m[1]) && PITCHED[m[2]])
      .map(m => ({ x: clamp(m[0], 0, 1), y: clamp(m[1], 0, 1), role: PITCHED[m[2]], stroke: Math.round(Number(m[3]) || 0) }));
  }
  return share;
}

/** Replay a link's choices onto a freshly read piece of the same painting and reading. */
export function applyShare(piece, ctx, share) {
  let next = {
    ...piece,
    title: share.title || piece.title,
    bars: piece.bars.map((bar, b) => (share.bars[b] ? { ...bar, ...share.bars[b] } : bar)),
    cast: piece.cast.map(player => (share.cast[player.role] ? { ...player, ...share.cast[player.role] } : player)),
    vary: Object.fromEntries(Object.keys(piece.parts).map(role => [role, piece.bars.map((_, b) => share.vary[role]?.[b] ?? 0)])),
  };
  const nextCtx = Object.values(share.bars).some(bar => bar.chord) ? buildContext(ctx.image, next, ctx.palette) : ctx;
  next = writeBars(next, nextCtx, { force: true });
  for (const [role, bars] of Object.entries(share.hand)) {
    for (const [b, notes] of Object.entries(bars)) next = setNotes(next, role, Number(b), notes);
  }
  for (const mark of share.marks) next = addMark(next, nextCtx, mark);
  return { piece: withInfo(next, nextCtx), ctx: nextCtx };
}
