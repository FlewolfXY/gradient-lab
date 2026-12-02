// Dev probe: the piece each gallery painting turns into, as text. `node tools/music.mjs [reading]`
import { loadPainting, PAINTINGS } from '../tests/helpers.mjs';
import { extractPalette } from '../src/core/palette.js';
import { buildField, slotStats } from '../src/core/field.js';
import { makePlan, composeScore } from '../src/core/compose.js';
import { pitchName } from '../src/core/harmony.js';

const type = process.argv[2] || 'ripple';
for (const id of PAINTINGS) {
  const image = loadPainting(id);
  const palette = extractPalette(image);
  const field = buildField(image, { type });
  const stats = slotStats(image, palette, field, 16);
  const plan = makePlan(image, palette, stats);
  const parts = composeScore(plan);
  console.log(`\n== ${id} · ${plan.key} · ${plan.tempo} BPM · busy ${plan.global.busy.toFixed(2)} · phrases ${plan.phrase.map(p => 'ABCDEFGH'[p.type] + (p.occurrence ? "'".repeat(p.occurrence) : '')).join(' ')}`);
  console.log('chords :', plan.bar.map(b => b.chord.label + (b.chord.borrowed ? '*' : '')).join(' | '));
  console.log('levels : mel', plan.bar.map(b => b.level).join(''), ' acc', plan.bar.map(b => b.accLevel).join(''), ' perc', plan.bar.map(b => b.percLevel).join(''));
  for (const role of plan.roles) {
    const counts = parts[role].map(notes => notes.length);
    const pres = role === 'stroke' ? '' : ' presence ' + plan.bar.map(b => Math.round((b.presence[role] ?? 0) * 9)).join('');
    console.log(`${role.padEnd(7)}: notes/bar ${counts.map(c => c.toString(36)).join('')} total ${counts.reduce((a, b) => a + b, 0)}${pres}`);
  }
  const flat = plan.flats;
  console.log('melody :', parts.lead.map(notes => notes.map(n => pitchName(n.p, flat)).join(' ')).join(' | '));
  // quality metrics for the lead line
  const line = parts.lead.flat();
  let steps = 0, repeats = 0, leaps = 0, big = 0;
  for (let i = 1; i < line.length; i++) {
    const d = Math.abs(line[i].p - line[i - 1].p);
    if (d === 0) repeats++; else if (d <= 2) steps++; else if (d <= 7) leaps++; else big++;
  }
  const pitches = line.map(n => n.p);
  console.log(`metrics: ${line.length} notes, range ${pitchName(Math.min(...pitches), flat)}–${pitchName(Math.max(...pitches), flat)}, unique ${new Set(pitches).size}, repeat ${(repeats / (line.length - 1) * 100).toFixed(0)}% step ${(steps / (line.length - 1) * 100).toFixed(0)}% leap ${(leaps / (line.length - 1) * 100).toFixed(0)}% over-fifth ${big}`);
}
