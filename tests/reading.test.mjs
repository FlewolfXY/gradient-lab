import test from 'node:test';
import assert from 'node:assert/strict';
import { synthetic, loadPainting, PAINTINGS } from './helpers.mjs';
import { extractPalette } from '../src/core/palette.js';
import { buildField, slotStats, normalizeReading, normalizePath, arrivalAt } from '../src/core/field.js';
import { rgbToLab, labToRgb, namePalette, nearestColorNames } from '../src/core/color.js';
import { analysisSize } from '../src/core/analyze.js';

test('colour conversion round-trips and names stay distinct within a palette', () => {
  for (const rgb of [[0, 0, 0], [255, 255, 255], [214, 236, 240], [200, 30, 60], [12, 80, 200]]) {
    assert.deepEqual(labToRgb(...rgbToLab(...rgb)), rgb);
  }
  assert.equal(nearestColorNames(rgbToLab(214, 236, 240), 1)[0].name, '月白');
  const names = namePalette([rgbToLab(250, 250, 250), rgbToLab(248, 250, 252), rgbToLab(252, 252, 250)]);
  assert.equal(new Set(names).size, 3);
});

test('analysis size keeps every upload inside the pixel budget', () => {
  assert.deepEqual(analysisSize(1200, 866), [480, 346]);
  assert.deepEqual(analysisSize(200, 100), [200, 100]);
  const [w, h] = analysisSize(1000, 20000);
  assert.ok(h <= 960 && w >= 1 && w * h <= 460800);
  assert.throws(() => analysisSize(0, 10));
});

test('the dominant hue picks the key around the circle of fifths; grey does not vote', () => {
  const red = synthetic(40, 30, () => [220, 30, 30]);
  assert.equal(red.global.tonicPc, 0);
  const orange = synthetic(40, 30, () => [230, 120, 20]);
  assert.equal(orange.global.tonicPc, 7);
  const blue = synthetic(40, 30, () => [20, 30, 220]);
  assert.equal(blue.global.tonicPc, 8);
  // A big grey field with a small red patch: the red still decides.
  const patch = synthetic(40, 30, (x, y) => (x < 0.2 && y < 0.3 ? [220, 30, 30] : [128, 128, 128]));
  assert.equal(patch.global.tonicPc, 0);
  const grey = synthetic(40, 30, (x) => [x * 255, x * 255, x * 255]);
  assert.ok(grey.global.colorful < 1e-4);
  assert.ok([0, 9].includes(grey.global.tonicPc));
});

test('bright pictures lean major, dark cool ones minor; transparent pixels read as paper', () => {
  assert.equal(synthetic(30, 30, () => [250, 240, 200]).global.mode, 'major');
  assert.equal(synthetic(30, 30, () => [10, 20, 60]).global.mode, 'minor');
  const clear = synthetic(10, 10, () => [0, 0, 0, 0]);
  assert.ok(clear.V.every(v => v === 1));
});

test('two rival hues are both noticed', () => {
  const image = synthetic(60, 40, x => (x < 0.55 ? [30, 60, 220] : [230, 60, 30]));
  assert.notEqual(image.global.secondHue, null);
});

test('palette finds the colour families of a simple picture and casts the band', () => {
  // dark ground (50%), large blue mass (30%), white figure (15%), small orange accent (5%)
  const image = synthetic(100, 100, (x, y) => (y >= 0.5 ? [15, 12, 30] : x < 0.6 ? [60, 90, 200] : x < 0.9 ? [245, 245, 240] : [250, 150, 30]));
  const palette = extractPalette(image);
  assert.equal(palette.clusters.length, 4);
  assert.ok(Math.abs(palette.clusters[0].share - 0.5) < 0.03);
  const byRole = Object.fromEntries(palette.players.map(p => [p.role, p]));
  assert.ok(byRole.lead.lab[0] > 90, 'the lightest family leads');
  assert.ok(byRole.ground.lab[0] < 15, 'the darkest family is the ground');
  assert.ok(byRole.mass.rgb[2] > 150 && byRole.mass.rgb[0] < 100, 'the big blue family is the mass');
  assert.ok(byRole.accent.rgb[0] > 200 && byRole.accent.rgb[2] < 80, 'the small vivid family is the accent');
  assert.equal(palette.map.length, image.n);
  assert.equal(new Set(palette.players.map(p => p.name)).size, palette.players.length);
  // same pixels → same palette
  assert.deepEqual(extractPalette(image).players, palette.players);
});

test('a light backdrop does not take the lead; tiny palettes still fill the low jobs', () => {
  const sketch = synthetic(80, 80, (x, y) => (Math.abs(x - y) < 0.06 ? [20, 20, 25] : [250, 250, 248]));
  const palette = extractPalette(sketch);
  const lead = palette.players.find(p => p.role === 'lead');
  assert.ok(lead.lab[0] < 30, 'the ink line, not the paper, leads');
  const flat = extractPalette(synthetic(20, 20, () => [120, 160, 200]));
  assert.deepEqual(flat.players.map(p => p.role).sort(), ['ground', 'lead', 'mass']);
});

test('gallery paintings get five families each with distinct names', () => {
  for (const id of PAINTINGS) {
    const palette = extractPalette(loadPainting(id));
    assert.equal(palette.players.length, 5, id);
    assert.equal(new Set(palette.players.map(p => p.name)).size, 5, id);
    assert.ok(Math.abs(palette.clusters.reduce((sum, c) => sum + c.share, 0) - 1) < 1e-6);
  }
});

test('reading normalisation rejects junk and keeps drawn lines small', () => {
  assert.deepEqual(normalizeReading({ type: 'nope', bars: 7 }), { type: 'ripple', bars: 16, reverse: false, focus: null, path: null });
  assert.equal(normalizeReading({ type: 'path', path: [[0.1, 0.1]] }).type, 'lr');
  assert.deepEqual(normalizeReading({ type: 'ripple', focus: [2, -1] }).focus, [1, 0]);
  assert.deepEqual(normalizeReading({ type: 'ripple', focus: [0.123456, 0.9996] }).focus, [0.123, 1]);
  const long = Array.from({ length: 500 }, (_, k) => [k / 499, 0.5 + 0.3 * Math.sin(k / 30)]);
  assert.equal(normalizePath(long).length, 48);
  assert.equal(normalizePath([[0, 0], [0, 0], ['a', 1]]), null);
});

test('every reading visits each pixel once, in the right order', () => {
  const image = synthetic(48, 32, (x, y) => [x * 255, y * 255, 128]);
  const xOf = i => i % image.w, yOf = i => Math.floor(i / image.w);
  for (const reading of [{ type: 'lr' }, { type: 'tb' }, { type: 'ripple', focus: [0.25, 0.5] }, { type: 'light' },
    { type: 'path', path: [[0.1, 0.9], [0.5, 0.2], [0.9, 0.8]] }, { type: 'lr', reverse: true }]) {
    const field = buildField(image, reading);
    assert.equal(new Set(field.order).size, image.n, reading.type);
    assert.ok(field.tq.every(t => t >= 0 && t < 1));
  }
  const lr = buildField(image, { type: 'lr' });
  for (let k = 1; k < image.n; k++) assert.ok(xOf(lr.order[k]) >= xOf(lr.order[k - 1]));
  assert.equal(arrivalAt(image, lr, 0, 0.5), 0);
  assert.ok(arrivalAt(image, lr, 1, 0.5) > 0.95);
  const rl = buildField(image, { type: 'lr', reverse: true });
  assert.ok(xOf(rl.order[0]) === image.w - 1 && arrivalAt(image, rl, 1, 0.5) === 0);
  const tb = buildField(image, { type: 'tb' });
  for (let k = 1; k < image.n; k++) assert.ok(yOf(tb.order[k]) >= yOf(tb.order[k - 1]));
  const ripple = buildField(image, { type: 'ripple', focus: [0.25, 0.5] });
  assert.ok(arrivalAt(image, ripple, 0.25, 0.5) < 0.01);
  assert.ok(arrivalAt(image, ripple, 1, 0) > 0.9);
  // The drawn line is read from its first point to its last.
  const path = buildField(image, { type: 'path', path: [[0.1, 0.9], [0.5, 0.2], [0.9, 0.8]] });
  const a = arrivalAt(image, path, 0.1, 0.9), b = arrivalAt(image, path, 0.5, 0.2), c = arrivalAt(image, path, 0.9, 0.8);
  assert.ok(a < b && b < c);
  // Chasing the light starts on the bright side (large green + red = bottom right here).
  const light = buildField(image, { type: 'light' });
  assert.ok(arrivalAt(image, light, 0.95, 0.95) < arrivalAt(image, light, 0.05, 0.05));
});

test('slots are equal shares of paint and report where each colour family sits', () => {
  const image = synthetic(64, 32, x => (x < 0.5 ? [240, 240, 240] : [20, 20, 120]));
  const palette = extractPalette(image);
  const field = buildField(image, { type: 'lr' });
  const stats = slotStats(image, palette, field, 8);
  assert.equal(stats.slots, 128);
  const white = palette.clusters.findIndex(c => c.lab[0] > 80), K = stats.K;
  assert.ok(stats.share[0 * K + white] > 0.99, 'the left edge is all white');
  assert.ok(stats.share[127 * K + white] < 0.01, 'the right edge has none');
  assert.ok(stats.cx[0 * K + white] < 0.05);
  for (let s = 0; s < stats.slots; s++) {
    let total = 0;
    for (let k = 0; k < K; k++) total += stats.share[s * K + k];
    assert.ok(Math.abs(total - 1) < 1e-5);
  }
});
