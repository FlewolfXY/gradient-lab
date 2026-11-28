import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPainting } from './helpers.mjs';
import { createPiece, setBarLock, tweakBars, rerollBars, setNotes, addMark, setCast, changeReading, ARRANGER_VERSION } from '../src/core/piece.js';
import { encodeShare, decodeShare, applyShare } from '../src/core/share.js';

const image = loadPainting('mist');
const fresh = reading => createPiece(image, { imageRef: { kind: 'gallery', id: 'mist' }, title: '蓝雾', reading });

function reopen(hash) {
  const share = decodeShare('#' + hash);
  assert.ok(share, 'the link decodes');
  const made = createPiece(image, { imageRef: { kind: 'gallery', id: share.painting }, title: '蓝雾', reading: share.reading, music: share.music, world: share.world, lead: share.lead });
  return { share, ...applyShare(made.piece, made.ctx, share) };
}

test('an untouched piece makes a short link that reproduces it', () => {
  const { piece } = fresh({ type: 'ripple', focus: [0.3, 0.6] });
  const hash = encodeShare(piece, '蓝雾');
  assert.ok(hash.length < 220, `link is ${hash.length} characters`);
  const again = reopen(hash);
  assert.equal(again.share.stale, false);
  assert.deepEqual(again.piece.parts, piece.parts);
  assert.deepEqual(again.piece.reading, piece.reading);
  assert.equal(again.piece.title, '蓝雾');
});

test('a link carries every kind of edit', () => {
  let { piece, ctx } = fresh({ type: 'path', path: [[0.1, 0.9], [0.4, 0.3], [0.9, 0.5]], reverse: true });
  ({ piece, ctx } = changeReading(piece, image, ctx.palette, { music: { mode: 'minor', tempo: 92 }, lead: ctx.plan.roleCluster.mass }));
  piece = rerollBars(piece, ctx, [2, 3]);
  piece = rerollBars(piece, ctx, [3], ['lead']);
  piece = setBarLock(piece, [3], true);
  ({ piece, ctx } = tweakBars(piece, ctx, [5], { densityBy: -1, dynBy: 0.8 }));
  ({ piece, ctx } = tweakBars(piece, ctx, [6], { chord: { degree: 'iv' } }));
  piece = setNotes(piece, 'lead', 9, [{ t: 0.5, d: 1.25, p: 70, v: 77, x: 0.25, y: 0.75 }]);
  piece = setCast(piece, 'mid', { volume: 0.5, mute: true, timbre: 'kalimba' });
  piece = addMark(piece, ctx, { x: 0.2, y: 0.3, role: 'lead', stroke: 1 });
  piece = addMark(piece, ctx, { x: 0.6, y: 0.8, role: 'ground', stroke: 2 });
  piece = { ...piece, title: '雾里的三个人', world: 'ice' };
  const again = reopen(encodeShare(piece, '蓝雾'));
  assert.deepEqual(again.piece.parts, piece.parts);
  assert.deepEqual(again.piece.bars, piece.bars);
  assert.deepEqual(again.piece.hand, piece.hand);
  assert.deepEqual(again.piece.vary, piece.vary);
  assert.deepEqual(again.piece.marks, piece.marks);
  assert.deepEqual(again.piece.cast, piece.cast);
  assert.deepEqual(again.piece.music, piece.music);
  assert.equal(again.piece.title, '雾里的三个人');
  assert.equal(again.piece.lead, piece.lead);
  assert.equal(again.piece.world, 'ice');
  assert.equal(again.ctx.plan.tempo, 92);
});

test('uploads cannot be shared by link; broken or hostile links are refused or cleaned', () => {
  const { piece } = fresh();
  assert.equal(encodeShare({ ...piece, image: { kind: 'upload', name: 'x' } }), null);
  for (const hash of ['', '#', '#s=', '#s=!!!!!!!!!!', '#s=' + 'A'.repeat(40), '#p=mist&s=abc', '#s=' + btoa('{"v":2}'), '#s=' + btoa('[1,2,3]aaaa')]) {
    assert.equal(decodeShare(hash), null, hash);
  }
  const evil = { v: 1, g: 0, p: 'mist', r: ['ripple', 99999, 1, [9, -9], null], m: [99, 'evil', 1e9, -1], w: '<img onerror=x>', t: 'T'.repeat(999),
    c: { lead: [99, 1, 'x'.repeat(99)], nobody: [1, 0, null] }, b: { 0: [1, 99, -4, 'deg'.repeat(9), 1], 999: [1, 0, 1, null, 0], x: 5 },
    y: { lead: { 1: 5, 2: -1, 3: 1e9, 77: 2 }, nobody: { 0: 1 } }, h: { lead: { 4: [[0, 1, 60, 80], 'bad', [NaN, 1, 2, 3]], 500: [[0, 1, 60, 80]] } },
    k: [[5, -5, 0, 1], [0.5, 0.5, 99, 0], 'bad'] };
  const share = decodeShare('#s=' + btoa(JSON.stringify(evil)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''));
  assert.equal(share.stale, ARRANGER_VERSION !== 0);
  assert.equal(share.reading.bars, 16);
  assert.deepEqual(share.reading.focus, [1, 0]);
  assert.deepEqual(share.music, { tonicPc: 3, mode: null, tempo: 160, seed: 4294967295 });
  assert.equal(share.world, 'native');
  assert.equal(share.title.length, 120);
  assert.deepEqual(Object.keys(share.cast), ['lead']);
  assert.equal(share.cast.lead.volume, 1.5);
  assert.deepEqual(Object.keys(share.bars), ['0']);
  assert.deepEqual([share.bars[0].density, share.bars[0].dyn, share.bars[0].chord.degree.length], [2, 0.3, 6]);
  assert.deepEqual(share.vary, { lead: { 1: 5 } });
  assert.equal(share.hand.lead[4].length, 1);
  assert.equal(share.hand.lead[500], undefined);
  assert.deepEqual(share.marks, [{ x: 1, y: 0, role: 'lead', stroke: 1 }]);
  // Replaying it onto a real piece still gives a well-formed piece.
  const made = createPiece(image, { imageRef: { kind: 'gallery', id: 'mist' }, reading: share.reading, music: share.music });
  const applied = applyShare(made.piece, made.ctx, share);
  assert.equal(applied.piece.parts.lead.length, 16);
  assert.ok(applied.piece.parts.lead.flat().every(n => Number.isInteger(n.p)));
});
