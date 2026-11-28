import fs from 'node:fs';
import { analyzePixels } from '../src/core/analyze.js';

const SIZES = { prism: [160, 116], mist: [160, 224], garden: [160, 128], live: [160, 226] };
export const PAINTINGS = Object.keys(SIZES);

/** The four gallery paintings, downscaled to 160 px wide raw RGBA. */
export function loadPainting(id) {
  const [width, height] = SIZES[id];
  const data = new Uint8Array(fs.readFileSync(new URL(`./fixtures/${id}.rgba`, import.meta.url)));
  return analyzePixels({ data, width, height });
}

/** A synthetic RGBA image from a per-pixel colour function. */
export function synthetic(width, height, colorAt) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = colorAt(x / Math.max(1, width - 1), y / Math.max(1, height - 1), x, y);
      data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return analyzePixels({ data, width, height });
}
