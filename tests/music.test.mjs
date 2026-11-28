import test from 'node:test';
import assert from 'node:assert/strict';
import { synthetic, loadPainting, PAINTINGS } from './helpers.mjs';
import { extractPalette } from '../src/core/palette.js';
import { buildField, slotStats } from '../src/core/field.js';
import { makePlan, composeScore, composeBar, DRUMS, autoTempo } from '../src/core/compose.js';
import { diatonicChord, borrowedChord, chordChoices, chordFromChoice, voiceChord, scalePcs, keyName, SCALES } from '../src/core/harmony.js';

const mod12 = n => ((n % 12) + 12) % 12;
const READINGS = [{ type: 'ripple' }, { type: 'lr' }, { type: 'tb' }, { type: 'light' }, { type: 'path', path: [[0.1, 0.8], [0.4, 0.3], [0.9, 0.6]] }, { type: 'ripple', reverse: true }];

function read(id, reading = { type: 'ripple' }, music = {}, tweaks = []) {
  const image = loadPainting(id);
  const palette = extractPalette(image);
  const field = buildField(image, reading);
  const stats = slotStats(image, palette, field, field.reading.bars);
  const plan = makePlan(image, palette, stats, music, tweaks);
  return { image, palette, plan, parts: composeScore(plan, tweaks) };
}

test('every chord tone, seventh and ninth belongs to the key', () => {
  for (const mode of ['major', 'minor']) {
    for (let tonic = 0; tonic < 12; tonic++) {
      const scale = scalePcs(tonic, mode);
      for (const chord of chordChoices(tonic, mode, 0.9).filter(c => !c.borrowed)) {
        assert.ok(chord.pcs.every(pc => scale.includes(pc)), `${keyName(tonic, mode)} ${chord.label}`);
        assert.equal(new Set(chord.pcs).size, chord.pcs.length);
      }
    }
  }
  // The classic mistakes: V must carry a minor seventh in major, III a major seventh in minor.
  assert.equal(diatonicChord(0, 'major', 'V', 1).label, 'G7');
  assert.equal(diatonicChord(0, 'major', 'I', 1).label, 'Cmaj7');
  assert.equal(diatonicChord(9, 'minor', 'III', 1).label, 'Cmaj7');
  assert.equal(diatonicChord(9, 'minor', 'v', 2).label, 'Em7', 'no flat ninth is ever added');
  assert.equal(diatonicChord(0, 'major', 'ii', 2).label, 'Dm7(9)');
});

test('borrowed chords come with the scale that fits them; stored choices survive a key change', () => {
  const flatSeven = borrowedChord(0, 'major', true);
  assert.equal(flatSeven.label, 'B♭');
  assert.ok(flatSeven.pcs.every(pc => flatSeven.scale.includes(pc)));
  const bright = borrowedChord(9, 'minor', false);
  assert.equal(bright.label, 'D');
  assert.ok(bright.pcs.every(pc => bright.scale.includes(pc)));
  assert.equal(chordFromChoice({ degree: 'IV' }, 7, 'major').label, 'C');
  assert.equal(chordFromChoice({ degree: 'IV' }, 7, 'minor'), null, 'a major-key degree does not exist in minor');
  assert.equal(chordFromChoice({ degree: '♭VII', borrowed: true }, 0, 'major').label, 'B♭');
  assert.equal(chordFromChoice(null, 0, 'major'), null);
});

test('voicings stay in register and move little', () => {
  const reference = [55, 59, 62, 67];
  for (const chord of chordChoices(4, 'major', 0.9)) {
    const notes = voiceChord(chord, reference);
    assert.ok(notes.length >= 3 && notes.length <= 4);
    assert.ok(notes.every(n => n >= 52 && n <= 78), chord.label);
    assert.ok(notes.every(n => chord.pcs.includes(mod12(n))));
    for (let k = 1; k < notes.length; k++) assert.ok(notes[k] > notes[k - 1]);
  }
});

test('tempo follows how busy the painting is', () => {
  assert.equal(autoTempo({ busy: 0 }), 66);
  assert.equal(autoTempo({ busy: 1 }), 108);
  const tempos = Object.fromEntries(PAINTINGS.map(id => [id, read(id).plan.tempo]));
  assert.ok(tempos.mist < tempos.prism && tempos.prism < tempos.live, JSON.stringify(tempos));
});

test('the four gallery paintings become four different pieces', () => {
  const pieces = PAINTINGS.map(id => read(id));
  const signature = p => p.parts.lead.flat().map(n => n.p).join(',');
  assert.equal(new Set(pieces.map(signature)).size, 4);
  assert.ok(new Set(pieces.map(p => p.plan.tempo)).size >= 3);
  const strokes = Object.fromEntries(PAINTINGS.map((id, k) => [id, pieces[k].parts.stroke.flat().length]));
  assert.equal(strokes.mist, 0, 'a quiet wash has no percussion');
  assert.ok(strokes.live > 80, 'a busy painting has plenty');
});

for (const id of PAINTINGS) {
  for (const reading of READINGS) {
    test(`${id} · ${reading.type}${reading.reverse ? ' reversed' : ''}: in tune, singable, well-formed`, () => {
      const { plan, parts } = read(id, reading);
      assert.equal(plan.bar.length, 16);
      assert.equal(plan.bar[0].chord.fn, 'home');
      assert.equal(plan.bar[15].chord.fn, 'home');
      for (const role of plan.roles) {
        assert.equal(parts[role].length, 16);
        parts[role].forEach((notes, b) => {
          const scale = plan.bar[b].chord.scale;
          let previous = -1;
          for (const note of notes) {
            assert.ok(note.t >= 0 && note.t < 4 && note.d > 0, `${role} bar ${b} timing`);
            assert.ok(note.t >= previous, 'sorted by time'); previous = note.t;
            assert.ok(Number.isInteger(note.p) && Number.isInteger(note.v) && note.v >= 1 && note.v <= 127);
            assert.ok(note.x >= 0 && note.x <= 1 && note.y >= 0 && note.y <= 1);
            if (role === 'stroke') assert.ok(Object.values(DRUMS).includes(note.p));
            else assert.ok(scale.includes(mod12(note.p)), `${role} bar ${b}: ${note.p} is outside the bar's scale`);
          }
        });
      }
      // Lead: singable intervals inside a bar, chord tones on the strong beats, home at the very end.
      let repeatsRun = 0, worstRun = 0;
      const line = parts.lead.flat();
      parts.lead.forEach((notes, b) => {
        const triad = plan.bar[b].chord.pcs.slice(0, 3);
        notes.forEach((note, k) => {
          if (k > 0) assert.ok(Math.abs(note.p - notes[k - 1].p) <= 7, `leap in bar ${b}`);
          if (note.t % 2 === 0 && b < 15) assert.ok(triad.includes(mod12(note.p)), `bar ${b} beat ${note.t + 1} is not a chord tone`);
        });
        assert.ok(notes.length >= 1, 'the lead never drops out for a whole bar');
      });
      for (let k = 1; k < line.length; k++) {
        repeatsRun = line[k].p === line[k - 1].p ? repeatsRun + 1 : 0;
        worstRun = Math.max(worstRun, repeatsRun);
      }
      assert.ok(worstRun <= 3, `the melody repeats one note ${worstRun + 1} times in a row`);
      assert.ok(new Set(line.map(n => n.p)).size >= 6, 'the melody uses a real range of pitches');
      assert.equal(mod12(line[line.length - 1].p), plan.tonicPc, 'the last note is home');
      // Bass plays the root on every downbeat.
      parts.ground.forEach((notes, b) => assert.equal(mod12(notes[0].p), plan.bar[b].chord.rootPc));
    });
  }
}

test('the same painting and choices always give the same notes', () => {
  assert.deepEqual(read('garden').parts, read('garden').parts);
  assert.notDeepEqual(read('garden', { type: 'ripple' }, { seed: 5 }).parts.lead, read('garden', { type: 'ripple' }, { seed: 6 }).parts.lead);
});

test('a variation changes its own bar and nothing else', () => {
  const { plan } = read('live');
  for (const role of plan.roles) {
    for (const b of [0, 5, 15]) assert.deepEqual(composeBar(plan, b, role, 0), composeBar(plan, b, role, 0));
  }
  let changed = 0;
  for (let b = 0; b < 16; b++) if (JSON.stringify(composeBar(plan, b, 'lead', 1)) !== JSON.stringify(composeBar(plan, b, 'lead', 0))) changed++;
  assert.ok(changed >= 12, `only ${changed} of 16 lead bars have a second way of saying it`);
  assert.deepEqual(composeBar(plan, 99, 'lead'), []);
  assert.deepEqual(composeBar(plan, 0, 'nobody'), []);
});

test('density and loudness gestures do what they say', () => {
  const { plan } = read('garden');
  const count = (role, tweak) => Array.from({ length: 16 }, (_, b) => composeBar(plan, b, role, 0, tweak).length).reduce((a, b) => a + b, 0);
  assert.ok(count('lead', { density: -2 }) < count('lead', null));
  assert.ok(count('lead', { density: 2 }) > count('lead', null));
  assert.ok(count('ground', { density: 2 }) > count('ground', { density: -2 }));
  const normal = composeBar(plan, 4, 'lead', 0, null), soft = composeBar(plan, 4, 'lead', 0, { dyn: 0.6 });
  assert.deepEqual(soft.map(n => n.p), normal.map(n => n.p), 'softer keeps the notes');
  assert.ok(soft.every((n, k) => n.v < normal[k].v));
});

test('explicit key, mode and tempo override the reading; a chosen chord replaces the read one', () => {
  const { plan } = read('mist', { type: 'lr' }, { tonicPc: 2, mode: 'minor', tempo: 96 });
  assert.equal(plan.key, 'D 小调');
  assert.equal(plan.tempo, 96);
  assert.deepEqual(plan.scale, SCALES.minor.map(s => (s + 2) % 12));
  const tweaks = []; tweaks[5] = { chord: { degree: 'iv' } };
  const chosen = read('mist', { type: 'lr' }, { tonicPc: 2, mode: 'minor' }, tweaks);
  assert.equal(chosen.plan.bar[5].chord.label.replace(/7.*$/, ''), 'Gm');
  assert.ok(chosen.plan.bar[5].chord.chosen);
  assert.equal(mod12(chosen.parts.ground[5][0].p), 7);
});

test('unusual pictures still make a well-formed piece', () => {
  const cases = {
    flat: synthetic(24, 24, () => [90, 140, 200]),
    black: synthetic(24, 24, () => [0, 0, 0]),
    noise: synthetic(40, 40, (x, y, px, py) => { const v = (px * 73 + py * 151) % 255; return [v, 255 - v, (v * 3) % 255]; }),
    onePixel: synthetic(1, 1, () => [200, 50, 50]),
    sliver: synthetic(300, 2, x => [x * 255, 80, 200 - x * 150]),
  };
  for (const [name, image] of Object.entries(cases)) {
    const palette = extractPalette(image);
    for (const reading of READINGS) {
      const field = buildField(image, reading);
      const plan = makePlan(image, palette, slotStats(image, palette, field, 16));
      const parts = composeScore(plan);
      const all = Object.values(parts).flat(2);
      assert.ok(all.length > 16, `${name}/${reading.type} is nearly silent`);
      assert.ok(all.every(n => [n.t, n.d, n.p, n.v, n.x, n.y].every(Number.isFinite)), `${name}/${reading.type} has a broken note`);
      assert.ok(parts.lead.every(bar => bar.length >= 1));
    }
  }
});

test('8 and 32 bar readings are complete', () => {
  for (const bars of [8, 32]) {
    const { plan, parts } = read('prism', { type: 'ripple', bars });
    assert.equal(plan.bars, bars);
    assert.equal(parts.lead.length, bars);
    assert.equal(plan.bar[bars - 1].chord.fn, 'home');
  }
});
