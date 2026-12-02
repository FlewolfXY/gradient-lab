/*
 * Reading a painting: per-pixel colour, lightness and stroke density, then the
 * few global facts the whole piece is built on. Pure functions over RGBA data,
 * so the same code runs in the browser and in `node --test`.
 */
import { clamp } from './rng.js';

export const MAX_ANALYSIS_PIXELS = 460800;

/** Target analysis size: at most 480 wide, 960 tall and MAX_ANALYSIS_PIXELS in total. */
export function analysisSize(sourceWidth, sourceHeight) {
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) throw new Error('图片还没有可读取的尺寸，请换一张图片试试');
  const scale = Math.min(1, 480 / sourceWidth, 960 / sourceHeight, Math.sqrt(MAX_ANALYSIS_PIXELS / sourceWidth / sourceHeight));
  return [Math.max(1, Math.floor(sourceWidth * scale)), Math.max(1, Math.round(sourceHeight * scale))];
}

const linear = c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => linear(i / 255));
const labF = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

/**
 * @param {{data: Uint8ClampedArray|Uint8Array, width: number, height: number}} image RGBA, row-major.
 * Transparent pixels are read as white paper.
 */
export function analyzePixels({ data, width: w, height: h }) {
  const n = w * h;
  if (!n || data.length < n * 4) throw new Error('图片数据不完整');
  const H = new Float32Array(n), S = new Float32Array(n), V = new Float32Array(n);
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  const rgb = new Uint8Array(n * 3), gray = new Float32Array(n);
  let hash = 2166136261;
  for (let i = 0; i < n; i++) {
    const alpha = data[i * 4 + 3] / 255;
    const rr = Math.round(data[i * 4] * alpha + 255 * (1 - alpha));
    const gg = Math.round(data[i * 4 + 1] * alpha + 255 * (1 - alpha));
    const bb = Math.round(data[i * 4 + 2] * alpha + 255 * (1 - alpha));
    rgb[i * 3] = rr; rgb[i * 3 + 1] = gg; rgb[i * 3 + 2] = bb;
    const r = rr / 255, g = gg / 255, b = bb / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let hue = 0;
    if (d > 1e-9) {
      if (mx === r) hue = ((g - b) / d) % 6;
      else if (mx === g) hue = (b - r) / d + 2;
      else hue = (r - g) / d + 4;
      hue *= 60;
      if (hue < 0) hue += 360;
    }
    H[i] = hue; S[i] = mx > 1e-9 ? d / mx : 0; V[i] = mx;
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const R = LINEAR[rr], G = LINEAR[gg], Bl = LINEAR[bb];
    const fx = labF((0.4124564 * R + 0.3575761 * G + 0.1804375 * Bl) / 0.95047);
    const fy = labF(0.2126729 * R + 0.7151522 * G + 0.072175 * Bl);
    const fz = labF((0.0193339 * R + 0.119192 * G + 0.9503041 * Bl) / 1.08883);
    L[i] = 116 * fy - 16; A[i] = 500 * (fx - fy); B[i] = 200 * (fy - fz);
    if ((i & 7) === 0) {
      hash ^= rr + (gg << 8) + (bb << 16);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  }

  // Stroke density: gradient magnitude of the grey image (central differences).
  const edges = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const gx = w === 1 ? 0 : x === 0 ? gray[i + 1] - gray[i] : x === w - 1 ? gray[i] - gray[i - 1] : (gray[i + 1] - gray[i - 1]) / 2;
      const gy = h === 1 ? 0 : y === 0 ? gray[i + w] - gray[i] : y === h - 1 ? gray[i] - gray[i - w] : (gray[i + w] - gray[i - w]) / 2;
      edges[i] = Math.hypot(gx, gy);
    }
  }
  const sorted = Float32Array.from(edges).sort();
  const eRef = sorted[Math.min(n - 1, Math.floor(0.95 * (n - 1)))] + 1e-9;

  const image = { w, h, n, H, S, V, L, A, B, rgb, edges, eRef, strokes: strokeAmount(gray, w, h), hash: hash % 100000 };
  image.global = analyzeGlobal(image);
  return image;
}

/**
 * How much stroke the whole painting carries, independent of upload size and
 * film grain: total gradient of a ≤96-pixel thumbnail, in image-widths.
 */
function strokeAmount(gray, w, h) {
  const scale = Math.max(1, Math.ceil(Math.max(w, h) / 96));
  const tw = Math.max(1, Math.floor(w / scale)), th = Math.max(1, Math.floor(h / scale));
  const thumb = new Float32Array(tw * th);
  for (let ty = 0; ty < th; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      let sum = 0, count = 0;
      for (let y = ty * scale; y < Math.min(h, (ty + 1) * scale); y++) {
        for (let x = tx * scale; x < Math.min(w, (tx + 1) * scale); x++) { sum += gray[y * w + x]; count++; }
      }
      thumb[ty * tw + tx] = count ? sum / count : 0;
    }
  }
  let total = 0;
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const i = y * tw + x;
      const gx = x + 1 < tw ? thumb[i + 1] - thumb[i] : 0, gy = y + 1 < th ? thumb[i + tw] - thumb[i] : 0;
      total += Math.hypot(gx, gy);
    }
  }
  return total / Math.sqrt(tw * th);
}

const circularDistance = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

/** The painting-wide decisions: dominant hue, warmth, brightness, liveliness. */
export function analyzeGlobal(image) {
  const { H, S, V, n } = image;
  const BINS = 72, bin = 360 / BINS;
  const histogram = new Float64Array(BINS);
  let vSum = 0, v2Sum = 0, vividSum = 0, weightSum = 0, warmSum = 0;
  for (let i = 0; i < n; i++) {
    // Grey and near-black pixels have no trustworthy hue: they do not vote.
    const weight = S[i] * S[i] * V[i];
    histogram[Math.min(BINS - 1, Math.floor(H[i] / bin))] += weight;
    weightSum += weight;
    warmSum += weight * (Math.cos(H[i] * Math.PI / 180) + 1) / 2;
    vSum += V[i]; v2Sum += V[i] * V[i]; vividSum += S[i] * V[i];
  }
  const smooth = new Float64Array(BINS);
  for (let k = 0; k < BINS; k++) {
    for (let d = -3; d <= 3; d++) smooth[k] += histogram[(k + d + BINS) % BINS] * (4 - Math.abs(d));
  }
  let peak = 0;
  for (let k = 1; k < BINS; k++) if (smooth[k] > smooth[peak]) peak = k;
  const colorful = weightSum / n;
  let hue = 0, secondHue = null, secondShare = 0;
  if (colorful > 1e-4) {
    // Refine inside the winning lobe, then look for a rival at least 60° away.
    let c = 0, s = 0;
    for (let d = -4; d <= 4; d++) {
      const k = (peak + d + BINS) % BINS, angle = (k + 0.5) * bin * Math.PI / 180;
      c += Math.cos(angle) * histogram[k]; s += Math.sin(angle) * histogram[k];
    }
    hue = (Math.atan2(s, c) * 180 / Math.PI + 360) % 360;
    let rival = -1;
    for (let k = 0; k < BINS; k++) {
      if (circularDistance((k + 0.5) * bin, hue) < 60) continue;
      if (rival < 0 || smooth[k] > smooth[rival]) rival = k;
    }
    if (rival >= 0 && smooth[peak] > 0) {
      secondShare = smooth[rival] / smooth[peak];
      if (secondShare >= 0.45) secondHue = (rival + 0.5) * bin;
    }
  }
  const brightness = vSum / n;
  // Warmth of all the colour in the picture (red/orange = 1, cyan/blue = 0), not only the winner's.
  const warmth = colorful > 1e-4 ? warmSum / weightSum : 0.5;
  // A bright picture leans major; warmth tips the balance for the in-between ones.
  const modeScore = 0.7 * brightness + 0.3 * warmth;
  const contrast = Math.sqrt(Math.max(0, v2Sum / n - brightness * brightness));
  const vivid = vividSum / n;
  // 0 = a quiet wash, 1 = dense, busy strokes. Calibrated on the gallery paintings.
  const busy = clamp((image.strokes - 2.2) / 8.5, 0, 1);
  const hueIndex = Math.round(hue / 30) % 12;
  return {
    hue, secondHue, secondShare, colorful, warmth, brightness, contrast, vivid, busy, modeScore,
    // Neighbouring hues land on neighbouring keys: the colour wheel walks the circle of fifths.
    tonicPc: colorful > 1e-4 ? (hueIndex * 7) % 12 : (brightness > 0.5 ? 0 : 9),
    mode: modeScore > 0.5 ? 'major' : 'minor',
  };
}
