import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPainting } from './helpers.mjs';
import {
  createPiece, writeBars, rerollBars, setBarLock, tweakBars, setNotes, resetBars, changeReading, remapPitch,
  setCast, addMark, markNotes, markPitch, flatten, normalizePiece, openPiece, PIECE_FORMAT, MAX_MARKS,
} from '../src/core/piece.js';
import { buildMidi } from '../src/core/midi.js';
import { encodeWav } from '../src/core/wav.js';

const mod12 = n => ((n % 12) + 12) % 12;
const image = loadPainting('garden');
const fresh = (options = {}) => createPiece(image, { imageRef: { kind: 'gallery', id: 'garden' }, title: '花园', ...options });
const same = (a, b) => assert.deepEqual(a, b);

test('a new piece is complete and describes itself', () => {
  const { piece, ctx } = fresh();
  assert.equal(piece.format, PIECE_FORMAT);
  assert.equal(piece.bars.length, 16);
  assert.deepEqual(Object.keys(piece.parts).sort(), [...ctx.plan.roles].sort());
  assert.equal(piece.cast.length, ctx.plan.roles.length);
  assert.equal(piece.cast.at(-1).role, 'stroke');
  assert.equal(piece.info.key, ctx.plan.key);
  assert.ok(piece.reading.focus, 'the ripple origin the reader chose is recorded');
  assert.ok(Object.values(piece.hand).every(flags => flags.every(flag => flag === false)));
});

test('"say it another way" rewrites only the chosen, unlocked bars', () => {
  const { piece, ctx } = fresh();
  const locked = setBarLock(piece, [2], true);
  const next = rerollBars(locked, ctx, [1, 2, 3]);
  for (const role of ctx.plan.roles) {
    for (let b = 0; b < 16; b++) {
      if (b === 1 || b === 3) continue;
      same(next.parts[role][b], piece.parts[role][b]);
    }
  }
  assert.notDeepEqual(next.parts.lead[1], piece.parts.lead[1]);
  assert.notDeepEqual(next.parts.lead[3], piece.parts.lead[3]);
  assert.equal(next.vary.lead[1], 1);
  assert.equal(next.vary.lead[2], 0);
  // Only the melody, if asked.
  const melodyOnly = rerollBars(piece, ctx, [6], ['lead']);
  same(melodyOnly.parts.mid[6], piece.parts.mid[6]);
  assert.notDeepEqual(melodyOnly.parts.lead[6], piece.parts.lead[6]);
  // The original piece object was not touched.
  assert.equal(piece.vary.lead[1], 0);
});

test('hand-edited notes survive rewrites, re-rolls and a new reading', () => {
  let { piece, ctx } = fresh();
  const mine = [{ t: 0, d: 1, p: 73, v: 90, x: 0.2, y: 0.3 }, { t: 2.5, d: 0.5, p: 76, v: 70, x: 0.4, y: 0.3 }];
  piece = setNotes(piece, 'lead', 4, mine);
  assert.equal(piece.hand.lead[4], true);
  same(piece.parts.lead[4].map(n => n.p), [73, 76]);
  piece = rerollBars(piece, ctx, [3, 4, 5]);
  same(piece.parts.lead[4].map(n => n.p), [73, 76]);
  piece = writeBars(piece, ctx);
  same(piece.parts.lead[4].map(n => n.p), [73, 76]);
  const moved = changeReading(piece, image, ctx.palette, { reading: { type: 'lr' } });
  same(moved.piece.parts.lead[4].map(n => n.p), [73, 76]);
  assert.notDeepEqual(moved.piece.parts.lead[5], piece.parts.lead[5], 'the other bars follow the new reading');
  assert.equal(moved.piece.reading.type, 'lr');
  // Handing the bar back to the arranger is explicit.
  const back = resetBars(moved.piece, moved.ctx, [4]);
  assert.equal(back.piece.hand.lead[4], false);
  assert.notDeepEqual(back.piece.parts.lead[4].map(n => n.p), [73, 76]);
});

test('locked bars keep their notes through a new reading path', () => {
  const { piece, ctx } = fresh();
  const locked = setBarLock(piece, [0, 1, 2, 3], true);
  const moved = changeReading(locked, image, ctx.palette, { reading: { type: 'tb' } });
  for (const role of ctx.plan.roles) for (const b of [0, 1, 2, 3]) same(moved.piece.parts[role][b], piece.parts[role][b]);
  assert.ok(moved.piece.bars[0].lock);
});

test('a new key carries kept bars along by scale degree', () => {
  assert.equal(remapPitch(60, { tonicPc: 0, mode: 'major' }, { tonicPc: 2, mode: 'major' }), 62);
  assert.equal(remapPitch(64, { tonicPc: 0, mode: 'major' }, { tonicPc: 0, mode: 'minor' }), 63, 'the third follows the mode');
  assert.equal(remapPitch(66, { tonicPc: 0, mode: 'major' }, { tonicPc: 0, mode: 'minor' }), 66, 'an accidental keeps its offset');
  assert.equal(remapPitch(71, { tonicPc: 0, mode: 'major' }, { tonicPc: 7, mode: 'major' }), 66, 'transposes by the nearer direction');
  const { piece, ctx } = fresh();
  const locked = setBarLock(piece, [5], true);
  const other = (ctx.plan.tonicPc + 5) % 12;
  const moved = changeReading(locked, image, ctx.palette, { music: { tonicPc: other, mode: 'minor' } });
  assert.equal(moved.ctx.plan.tonicPc, other);
  assert.equal(moved.piece.info.mode, 'minor');
  const scale = moved.ctx.plan.scale;
  assert.equal(moved.piece.parts.lead[5].length, piece.parts.lead[5].length);
  assert.ok(moved.piece.parts.lead[5].every(n => scale.includes(mod12(n.p))), 'the locked melody now sits in the new key');
  same(moved.piece.parts.lead[5].map(n => n.t), piece.parts.lead[5].map(n => n.t));
  same(moved.piece.parts.stroke[5], piece.parts.stroke[5]);
});

test('bar gestures: space, fullness, loudness and chords stay inside their bars', () => {
  const { piece, ctx } = fresh();
  const count = (p, b) => Object.values(p.parts).reduce((sum, bars) => sum + bars[b].length, 0);
  const sparse = tweakBars(piece, ctx, [9, 10], { densityBy: -2 }).piece;
  assert.ok(count(sparse, 9) < count(piece, 9));
  assert.equal(sparse.bars[9].density, -2);
  for (const role of ctx.plan.roles) same(sparse.parts[role][8], piece.parts[role][8]);
  const soft = tweakBars(piece, ctx, [9], { dynBy: 0.7 }).piece;
  same(soft.parts.lead[9].map(n => n.p), piece.parts.lead[9].map(n => n.p));
  assert.ok(soft.parts.lead[9].every((n, k) => n.v <= piece.parts.lead[9][k].v));
  assert.equal(soft.bars[9].dyn, 0.7);
  // A gesture reaches a locked bar (it is an explicit request) and the lock stays on.
  const lockedSoft = tweakBars(setBarLock(piece, [9], true), ctx, [9], { dynBy: 0.7 }).piece;
  assert.ok(lockedSoft.bars[9].lock);
  assert.ok(lockedSoft.parts.lead[9][0].v < piece.parts.lead[9][0].v);
  // Hand-written notes follow loudness but are never re-composed.
  const hand = setNotes(piece, 'lead', 9, [{ t: 0, d: 2, p: 70, v: 100, x: 0.5, y: 0.5 }]);
  const handSoft = tweakBars(hand, ctx, [9], { dynBy: 0.5, densityBy: 1 }).piece;
  same(handSoft.parts.lead[9].map(n => [n.p, n.v]), [[70, 50]]);
  const choice = ctx.plan.mode === 'major' ? { degree: 'IV' } : { degree: 'iv' };
  const chorded = tweakBars(piece, ctx, [6], { chord: choice });
  assert.equal(chorded.ctx.plan.bar[6].chord.degree, choice.degree);
  assert.equal(mod12(chorded.piece.parts.ground[6][0].p), chorded.ctx.plan.bar[6].chord.rootPc);
  for (const role of ctx.plan.roles) for (const b of [5, 7]) same(chorded.piece.parts[role][b], piece.parts[role][b]);
  const undone = tweakBars(chorded.piece, chorded.ctx, [6], { chord: null });
  same(undone.piece.parts, piece.parts);
});

test('another colour can take the lead; kept bars stay, the rest is re-dealt', () => {
  const { piece, ctx } = fresh();
  const other = ctx.plan.roleCluster.mid;
  const kept = setNotes(setBarLock(piece, [3], true), 'lead', 6, [{ t: 0, d: 2, p: 70, v: 90, x: 0.5, y: 0.5 }]);
  const made = changeReading(addMark(kept, ctx, { x: 0.5, y: 0.5, role: 'accent' }), image, ctx.palette, { lead: other });
  assert.equal(made.piece.lead, other);
  assert.equal(made.ctx.plan.roleCluster.lead, other);
  assert.deepEqual(made.piece.cast.find(p => p.role === 'lead').rgb, ctx.palette.clusters[other].rgb);
  assert.equal(new Set(made.piece.cast.map(p => p.name)).size, made.piece.cast.length);
  assert.notDeepEqual(made.piece.parts.lead[0], piece.parts.lead[0], 'the melody now follows another colour');
  same(made.piece.parts.lead[3], piece.parts.lead[3]);
  same(made.piece.parts.lead[6].map(n => n.p), [70]);
  assert.ok(made.piece.marks.every(mark => made.ctx.plan.roles.includes(mark.role)));
  // Stored and reopened, the choice is still there; handing it back restores the painting's own casting.
  const reopened = openPiece(JSON.parse(JSON.stringify(made.piece)), image, ctx.palette);
  assert.equal(reopened.piece.lead, other);
  same(reopened.piece.parts, made.piece.parts);
  const back = changeReading(made.piece, image, ctx.palette, { lead: null });
  assert.equal(back.piece.lead, null);
  same(back.piece.cast.map(p => p.rgb), piece.cast.map(p => p.rgb));
  assert.equal(changeReading(piece, image, ctx.palette, { lead: 99 }).piece.lead, null, 'a family that does not exist is ignored');
});

test('changing the number of bars is a fresh reading', () => {
  const { piece, ctx } = fresh();
  const longer = changeReading(setBarLock(piece, [0], true), image, ctx.palette, { reading: { bars: 32 } });
  assert.equal(longer.piece.bars.length, 32);
  assert.equal(longer.piece.parts.lead.length, 32);
  assert.ok(longer.piece.bars.every(bar => !bar.lock));
});

test('the mixer and sound-paint marks', () => {
  let { piece, ctx } = fresh({ reading: { type: 'lr' } });
  piece = setCast(piece, 'mid', { volume: 0.4, mute: true, timbre: 'kalimba' });
  const mid = piece.cast.find(p => p.role === 'mid');
  same([mid.volume, mid.mute, mid.timbre], [0.4, true, 'kalimba']);
  piece = addMark(piece, ctx, { x: 0.25, y: 0.1, role: 'lead', stroke: 1 });
  piece = addMark(piece, ctx, { x: 0.75, y: 0.9, role: 'lead', stroke: 1 });
  piece = addMark(piece, ctx, { x: 0.5, y: 0.5, role: 'stroke' });
  assert.equal(piece.marks.length, 2, 'percussion cannot be painted');
  const [high, low] = markNotes(piece, ctx);
  assert.ok(high.p > low.p, 'higher on the canvas sounds higher');
  assert.ok(Math.abs(high.beat - 16) <= 1 && Math.abs(low.beat - 48) <= 1, 'a mark sounds when the reading reaches it');
  assert.equal(high.beat * 4 % 1, 0, 'marks snap to sixteenths');
  const penta = ctx.plan.mode === 'major' ? [0, 2, 4, 7, 9] : [0, 3, 5, 7, 10];
  for (let y = 0; y <= 1; y += 0.05) assert.ok(penta.includes(mod12(markPitch(ctx.plan, 'lead', y) - ctx.plan.tonicPc)));
  // A different reading moves the mark in time, not in pitch.
  const moved = changeReading(piece, image, ctx.palette, { reading: { type: 'lr', reverse: true } });
  const again = markNotes(moved.piece, moved.ctx);
  assert.ok(again[0].beat > again[1].beat);
  assert.equal(again[0].p, high.p);
  for (let k = 0; k < MAX_MARKS + 20; k++) piece = addMark(piece, ctx, { x: (k % 50) / 50, y: 0.5, role: 'mid' });
  assert.equal(piece.marks.length, MAX_MARKS);
  assert.ok(flatten(piece, ctx).marks.length === MAX_MARKS && flatten(piece).lead.every(n => n.beat === n.bar * 4 + n.t));
});

test('stored pieces open exactly as saved, and junk is refused', () => {
  let { piece, ctx } = fresh();
  piece = setNotes(piece, 'lead', 2, [{ t: 1, d: 1, p: 74, v: 88, x: 0.1, y: 0.2 }]);
  piece = setBarLock(piece, [7], true);
  piece = tweakBars(piece, ctx, [3], { densityBy: 1 }).piece;
  piece = addMark(piece, ctx, { x: 0.3, y: 0.4, role: 'accent' });
  const stored = JSON.parse(JSON.stringify(piece));
  const opened = openPiece(stored, image, ctx.palette);
  same(opened.piece.parts, piece.parts);
  same(opened.piece.bars, piece.bars);
  same(opened.piece.hand, piece.hand);
  same(opened.piece.marks, piece.marks);
  assert.equal(opened.piece.id, piece.id);
  // A stored piece is not re-composed even if the arranger would now write something else.
  stored.parts.lead[0] = [{ t: 0, d: 4, p: 61, v: 64, x: 0.5, y: 0.5 }];
  same(openPiece(stored, image, ctx.palette).piece.parts.lead[0].map(n => n.p), [61]);
  // An older file without a voice gets that voice written, and nothing else changes.
  const partial = JSON.parse(JSON.stringify(piece));
  delete partial.parts.mid;
  const filled = openPiece(partial, image, ctx.palette).piece;
  assert.equal(filled.parts.mid.length, 16);
  same(filled.parts.lead, piece.parts.lead);

  assert.throws(() => normalizePiece(null));
  assert.throws(() => normalizePiece({ format: 'something-else' }));
  assert.throws(() => normalizePiece({ format: PIECE_FORMAT, version: 99 }));
  const hostile = normalizePiece({
    format: PIECE_FORMAT, version: 1, title: 'x'.repeat(5000), reading: { type: 'lr', bars: 9999 }, world: '<script>',
    music: { tempo: 1e9, tonicPc: 40, mode: 'evil', seed: -5 }, bars: [{ density: 99, dyn: -3, chord: { degree: 12 } }],
    parts: { lead: [[{ t: -5, d: 1e9, p: 9999, v: 999, x: 'a', y: null }, { t: NaN, d: 1, p: 60, v: 60 }, 'nope']], evil: [[{}]] },
    cast: [{ role: 'lead', name: 'n'.repeat(200), rgb: [999, -5, 'x'], volume: 50 }, { role: 'evil' }],
    marks: [{ x: 9, y: -2, role: 'lead', p: 500, v: 500, d: 99 }, { role: 'stroke', x: 0, y: 0, p: 60, v: 60, d: 1 }, null],
  });
  assert.equal(hostile.title.length, 120);
  assert.equal(hostile.bars.length, 16);
  assert.equal(hostile.world, 'native');
  same(hostile.music, { tonicPc: 4, mode: null, tempo: 160, seed: 4294967291 });
  same([hostile.bars[0].density, hostile.bars[0].dyn, hostile.bars[0].chord], [2, 0.3, null]);
  same(hostile.parts.lead[0], [{ t: 0, d: 8, p: 108, v: 127, x: 0.5, y: 0.5 }]);
  assert.equal(hostile.parts.evil, undefined);
  same(hostile.cast, [{ role: 'lead', name: 'n'.repeat(12), rgb: [255, 0, 0], timbre: null, volume: 1.5, mute: false }]);
  same(hostile.marks, [{ x: 1, y: 0, role: 'lead', p: 108, v: 127, d: 8, stroke: 0 }]);
});

test('MIDI export: one channel per voice, drums on channel 10, every note closed', () => {
  const { piece, ctx } = fresh();
  const tracks = flatten(piece, ctx);
  const bytes = buildMidi(ctx.plan.roles.map(role => ({ name: role, notes: tracks[role], drums: role === 'stroke', program: 0 })), ctx.plan.tempo);
  const view = new DataView(bytes.buffer);
  const tag = offset => String.fromCharCode(...bytes.slice(offset, offset + 4));
  assert.equal(tag(0), 'MThd');
  assert.equal(view.getUint16(8), 1);
  assert.equal(view.getUint16(10), ctx.plan.roles.length);
  assert.equal(view.getUint16(12), 480);
  let offset = 14, found = 0;
  const channels = new Set();
  while (offset < bytes.length) {
    assert.equal(tag(offset), 'MTrk');
    const length = view.getUint32(offset + 4), end = offset + 8 + length;
    let p = offset + 8, on = 0, off = 0, status = 0;
    while (p < end) {
      while (bytes[p++] & 0x80);                       // delta time
      status = bytes[p++];
      if (status === 0xff) { const type = bytes[p++]; let len = bytes[p++]; if (type === 0x2f) assert.equal(p + len, end); p += len; continue; }
      const kind = status & 0xf0;
      if (kind === 0xc0) { p += 1; continue; }
      channels.add(status & 0x0f);
      if (kind === 0x90) on++; else if (kind === 0x80) off++; else assert.fail(`unexpected status ${status}`);
      p += 2;
    }
    assert.equal(on, off);
    found++; offset = end;
  }
  assert.equal(found, ctx.plan.roles.length);
  assert.ok(channels.has(9), 'percussion is on the drum channel');
  assert.equal(channels.size, ctx.plan.roles.length);
  assert.throws(() => buildMidi([], 80));
  // A zero-length or broken note cannot leave a hanging note behind.
  const odd = buildMidi([{ name: 'x', notes: [{ beat: 0, d: 0.0001, p: 60, v: 80 }, { beat: 1, d: -1, p: 60, v: 80 }, { beat: NaN, d: 1, p: 60, v: 80 }] }], 120);
  assert.ok(odd.length > 30);
});

test('WAV export has a correct header, clamps and fades', () => {
  const left = Float32Array.from({ length: 4410 }, (_, i) => Math.sin(i / 10) * 2), right = new Float32Array(4410).fill(NaN);
  const bytes = encodeWav([left, right], 44100, { fadeIn: 0.01, fadeOut: 0.01 });
  const view = new DataView(bytes.buffer);
  assert.equal(bytes.length, 44 + 4410 * 4);
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'RIFF');
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 44100);
  assert.equal(view.getInt16(44, true), 0, 'starts from silence');
  assert.equal(view.getInt16(46, true), 0, 'NaN becomes silence');
  let peak = 0;
  for (let i = 44; i < bytes.length; i += 4) peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
  assert.ok(peak >= 32767 && peak <= 32768, 'over-range samples are clamped, not wrapped');
  assert.throws(() => encodeWav([], 44100));
  assert.throws(() => encodeWav([new Float32Array(10), new Float32Array(9)], 44100));
});
