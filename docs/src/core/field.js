/*
 * Reading paths. Every way of reading a painting is one scalar field: the
 * "arrival time" of each pixel. Bars and note slots are equal-area quantile
 * bands of that field, so every bar reads the same amount of paint.
 *
 *   lr     卷轴  left → right            ripple 涟漪  rings from a chosen point
 *   tb     瀑布  top → bottom            path   视线  along a line you draw
 *   light  追光  brightest → darkest
 */
import { clamp } from './rng.js';

export const READINGS = {
  ripple: { name: '涟漪', hint: '从一个点荡开' },
  lr: { name: '卷轴', hint: '从左读到右' },
  tb: { name: '瀑布', hint: '从上读到下' },
  path: { name: '视线', hint: '沿你画的线走' },
  light: { name: '追光', hint: '从最亮处读到最暗处' },
};
export const SLOTS_PER_BAR = 16;

/** A point on the canvas, 0–1, kept to a thousandth so stored pieces and links agree to the last digit. */
export function normalizePoint(point) {
  if (!Array.isArray(point) || point.length < 2 || !point.slice(0, 2).every(Number.isFinite)) return null;
  return [Math.round(clamp(point[0], 0, 1) * 1000) / 1000, Math.round(clamp(point[1], 0, 1) * 1000) / 1000];
}

/** Keeps a drawn line small and well-formed: 2–48 points, no duplicates. */
export function normalizePath(path) {
  if (!Array.isArray(path)) return null;
  const points = [];
  for (const raw of path) {
    const point = normalizePoint(raw);
    if (!point) continue;
    const last = points[points.length - 1];
    if (!last || Math.hypot(point[0] - last[0], point[1] - last[1]) > 0.004) points.push(point);
  }
  if (points.length < 2) return null;
  if (points.length <= 48) return points;
  return Array.from({ length: 48 }, (_, k) => points[Math.round(k * (points.length - 1) / 47)]);
}

export function normalizeReading(reading = {}) {
  const type = Object.hasOwn(READINGS, reading.type) ? reading.type : 'ripple';
  const bars = [8, 16, 32].includes(reading.bars) ? reading.bars : 16;
  const path = type === 'path' ? normalizePath(reading.path) : null;
  return {
    type: type === 'path' && !path ? 'lr' : type, bars, reverse: Boolean(reading.reverse),
    focus: type === 'ripple' ? normalizePoint(reading.focus) : null, path,
  };
}

/** Default ripple origin: centre of the brightest cell of a coarse grid. */
export function brightestPoint(image) {
  const { w, h, V } = image;
  const gw = Math.min(32, w), gh = Math.min(h, 64, Math.max(4, Math.round(32 * h / w)));
  let best = -1, bx = 0.5, by = 0.5;
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor(gx * w / gw), x1 = Math.max(x0 + 1, Math.floor((gx + 1) * w / gw));
      const y0 = Math.floor(gy * h / gh), y1 = Math.max(y0 + 1, Math.floor((gy + 1) * h / gh));
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += V[y * w + x];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      if (mean > best) { best = mean; bx = (gx + 0.5) / gw; by = (gy + 0.5) / gh; }
    }
  }
  return [bx, by];
}

function blurred(values, w, h, radius) {
  const tmp = new Float32Array(values.length), out = new Float32Array(values.length);
  const pass = (src, dst, len, step, lines, lineStep) => {
    for (let line = 0; line < lines; line++) {
      const base = line * lineStep;
      let sum = 0, cnt = 0;
      for (let k = 0; k <= radius && k < len; k++) { sum += src[base + k * step]; cnt++; }
      for (let k = 0; k < len; k++) {
        dst[base + k * step] = sum / cnt;
        const add = k + radius + 1, drop = k - radius;
        if (add < len) { sum += src[base + add * step]; cnt++; }
        if (drop >= 0) { sum -= src[base + drop * step]; cnt--; }
      }
    }
  };
  pass(values, tmp, w, 1, h, w);
  pass(tmp, out, h, w, w, 1);
  return out;
}

/**
 * Arrival time along a drawn line. Every pixel listens to the whole line, nearest parts loudest
 * (inverse-distance weights), so the front sweeps smoothly along the stroke and bends around its
 * curves instead of breaking into wedges where two segments are equally near.
 */
function pathField(F, w, h, path) {
  const pts = path.map(([x, y]) => [x * (w - 1), y * (h - 1)]);
  const cumulative = [0];
  for (let k = 1; k < pts.length; k++) cumulative.push(cumulative[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  const total = cumulative[cumulative.length - 1] || 1;
  // Resample the stroke evenly by length.
  const COUNT = 56, sx = new Float32Array(COUNT), sy = new Float32Array(COUNT);
  for (let i = 0, k = 0; i < COUNT; i++) {
    const at = i / (COUNT - 1) * total;
    while (k < pts.length - 2 && cumulative[k + 1] < at) k++;
    const span = cumulative[k + 1] - cumulative[k] || 1, t = Math.min(1, Math.max(0, (at - cumulative[k]) / span));
    sx[i] = pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t; sy[i] = pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t;
  }
  const soft = (Math.hypot(w, h) * 0.012) ** 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0, weight = 0;
      for (let i = 0; i < COUNT; i++) {
        const d = (x - sx[i]) ** 2 + (y - sy[i]) ** 2 + soft, k = 1 / (d * d);
        sum += k * i; weight += k;
      }
      F[y * w + x] = sum / weight;
    }
  }
}

/**
 * @returns {{reading, order: Uint32Array, tq: Float32Array, focus: number[]|null}}
 * `order` lists pixels in reading order; `tq[i]` ∈ [0,1) is when pixel i is reached.
 */
export function buildField(image, readingInput) {
  const reading = normalizeReading(readingInput);
  const { w, h, n, V } = image;
  const F = new Float32Array(n);
  let focus = null;
  if (reading.type === 'ripple') {
    focus = reading.focus || normalizePoint(brightestPoint(image));
    const fx = focus[0] * (w - 1), fy = focus[1] * (h - 1);
    for (let i = 0; i < n; i++) F[i] = Math.hypot((i % w) - fx, Math.floor(i / w) - fy);
  } else if (reading.type === 'tb') {
    for (let i = 0; i < n; i++) F[i] = Math.floor(i / w);
  } else if (reading.type === 'path') {
    pathField(F, w, h, reading.path);
  } else if (reading.type === 'light') {
    const soft = blurred(V, w, h, Math.max(2, Math.round(Math.max(w, h) / 80)));
    for (let i = 0; i < n; i++) F[i] = -soft[i];
  } else {
    for (let i = 0; i < n; i++) F[i] = i % w;
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { if (F[i] < lo) lo = F[i]; if (F[i] > hi) hi = F[i]; }
  const span = hi - lo || 1;

  // Counting sort on a 16-bit quantised field: linear time, stable by pixel index.
  const BUCKETS = 65536;
  const keys = new Uint16Array(n), counts = new Uint32Array(BUCKETS + 1);
  for (let i = 0; i < n; i++) {
    let key = Math.min(BUCKETS - 1, Math.floor((F[i] - lo) / span * BUCKETS));
    if (reading.reverse) key = BUCKETS - 1 - key;
    keys[i] = key; counts[key + 1]++;
  }
  for (let k = 0; k < BUCKETS; k++) counts[k + 1] += counts[k];
  const starts = counts.slice(0, BUCKETS);
  const order = new Uint32Array(n), tq = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    tq[i] = starts[keys[i]] / n;           // pixels of one bucket light up together
    order[counts[keys[i]]++] = i;
  }
  return { reading: { ...reading, focus: reading.type === 'ripple' ? focus : null }, order, tq, focus };
}

/**
 * Per-slot facts along the reading path. Slot s covers pixels order[s·n/S … (s+1)·n/S).
 * Colour-family columns: share of the slot and where that family sits (for stereo and light).
 */
export function slotStats(image, palette, field, bars) {
  const { w, h, n, H, S, V, edges, eRef } = image;
  const K = palette.clusters.length, slots = bars * SLOTS_PER_BAR;
  const stats = {
    slots, bars, K, reading: field.reading,
    hue: new Float32Array(slots), sat: new Float32Array(slots), val: new Float32Array(slots),
    edge: new Float32Array(slots), salience: new Float32Array(slots),
    eyeX: new Float32Array(slots), eyeY: new Float32Array(slots),
    share: new Float32Array(slots * K), cx: new Float32Array(slots * K), cy: new Float32Array(slots * K),
  };
  const kx = new Float64Array(K), ky = new Float64Array(K), kc = new Float64Array(K);
  for (let s = 0; s < slots; s++) {
    const k0 = Math.floor(s * n / slots), k1 = Math.max(k0 + 1, Math.floor((s + 1) * n / slots));
    let c = 0, sn = 0, sat = 0, val = 0, edge = 0, sal = 0, sx = 0, sy = 0;
    kx.fill(0); ky.fill(0); kc.fill(0);
    for (let k = k0; k < k1 && k < n; k++) {
      const i = field.order[k], x = i % w, y = (i - x) / w;
      const weight = S[i] * S[i] + 1e-6, angle = H[i] * Math.PI / 180;
      c += Math.cos(angle) * weight; sn += Math.sin(angle) * weight;
      sat += S[i]; val += V[i]; edge += edges[i];
      // Where the eye goes: strong strokes first, then vivid light.
      const eye = 0.65 * Math.min(1, edges[i] / eRef) + 0.35 * S[i] * V[i] + 0.02;
      sal += eye; sx += eye * x; sy += eye * y;
      const cluster = palette.map[i];
      kc[cluster]++; kx[cluster] += x; ky[cluster] += y;
    }
    const count = Math.max(1, Math.min(k1, n) - k0);
    stats.hue[s] = (Math.atan2(sn, c) * 180 / Math.PI + 360) % 360;
    stats.sat[s] = sat / count; stats.val[s] = val / count;
    stats.edge[s] = Math.min(1, edge / count / eRef * 2.5);
    stats.salience[s] = sal / count;
    stats.eyeX[s] = w > 1 ? sx / sal / (w - 1) : 0.5;
    stats.eyeY[s] = h > 1 ? sy / sal / (h - 1) : 0.5;
    for (let q = 0; q < K; q++) {
      stats.share[s * K + q] = kc[q] / count;
      stats.cx[s * K + q] = kc[q] && w > 1 ? kx[q] / kc[q] / (w - 1) : 0.5;
      stats.cy[s * K + q] = kc[q] && h > 1 ? ky[q] / kc[q] / (h - 1) : 0.5;
    }
  }
  return stats;
}

/** Arrival time (0–1) of the pixel under a normalised point. */
export function arrivalAt(image, field, x, y) {
  const px = clamp(Math.round(x * (image.w - 1)), 0, image.w - 1);
  const py = clamp(Math.round(y * (image.h - 1)), 0, image.h - 1);
  return field.tq[py * image.w + px];
}
