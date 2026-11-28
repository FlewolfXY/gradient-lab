// Dev probe: what the reader sees in each gallery painting. `node tools/inspect.mjs`
import { loadPainting, PAINTINGS } from '../tests/helpers.mjs';
import { extractPalette, ROLE_INFO } from '../src/core/palette.js';
import { buildField, slotStats } from '../src/core/field.js';

for (const id of PAINTINGS) {
  const t0 = performance.now();
  const image = loadPainting(id);
  const palette = extractPalette(image);
  const field = buildField(image, { type: 'ripple' });
  const stats = slotStats(image, palette, field, 16);
  const g = image.global;
  console.log(`\n== ${id}  ${image.w}x${image.h}  ${(performance.now() - t0).toFixed(0)}ms`);
  console.log(`hue ${g.hue.toFixed(0)}° second ${g.secondHue?.toFixed(0) ?? '-'} (${g.secondShare.toFixed(2)})  warmth ${g.warmth.toFixed(2)} bright ${g.brightness.toFixed(2)} contrast ${g.contrast.toFixed(2)} vivid ${g.vivid.toFixed(2)} strokes ${image.strokes.toFixed(2)} busy ${g.busy.toFixed(2)} → tonic ${g.tonicPc} ${g.mode}`);
  for (const c of palette.clusters) {
    const role = palette.players.filter(p => p.cluster === c.index).map(p => ROLE_INFO[p.role].label).join('+') || '—';
    console.log(`  ${c.name.padEnd(4, '　')} rgb(${c.rgb.join(',').padEnd(11)}) share ${(c.share * 100).toFixed(1).padStart(5)}%  L ${c.lab[0].toFixed(0).padStart(3)} chroma ${c.chroma.toFixed(0).padStart(3)} focus ${c.focus.toFixed(3)}  ${role}`);
  }
  const bars = Array.from({ length: 16 }, (_, b) => {
    let e = 0; for (let s = b * 16; s < b * 16 + 16; s++) e += stats.edge[s];
    return (e / 16).toFixed(2);
  });
  console.log('  bar edge:', bars.join(' '));
}
