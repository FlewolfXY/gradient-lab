/*
 * The painting's palette becomes its band. K-means in Lab finds up to five
 * colour families; each family gets the job a painter would already give it:
 *
 *   主角 lead   – the lightest family (or the figure on a light backdrop) → melody
 *   底色 ground – the darkest family                                   → bass
 *   色块 mass   – the largest remaining family                         → sustained harmony
 *   点睛 accent – a small, vivid family                                → ornaments
 *   过渡 mid    – what is left                                         → broken chords
 */
import { mulberry32 } from './rng.js';
import { deltaE, labChroma, labToRgb, namePalette } from './color.js';

export const ROLE_ORDER = ['lead', 'mid', 'accent', 'mass', 'ground'];
export const ROLE_INFO = {
  lead: { label: '主角', job: '旋律', why: '最抓眼的颜色，唱主旋律' },
  mid: { label: '过渡', job: '分解和弦', why: '连接明暗的颜色，把和弦一粒粒拨开' },
  accent: { label: '点睛', job: '装饰音', why: '少而鲜艳的颜色，光扫到它时闪一下' },
  mass: { label: '色块', job: '长音', why: '面积最大的颜色，铺成和声的底' },
  ground: { label: '底色', job: '低音', why: '最深的颜色，托住整首曲子' },
};

// Painters sort colours by hue family before lightness, so lightness counts for less.
const L_WEIGHT = 0.8;
const dist2 = (l, a, b, c) => ((l - c[0]) * L_WEIGHT) ** 2 + (a - c[1]) ** 2 + (b - c[2]) ** 2;

function kmeans(points, weights, count, k, rnd, iterations = 14) {
  // k-means++ seeding keeps small but distinct colours from being swallowed.
  const centers = [];
  const first = Math.floor(rnd() * count) * 3;
  centers.push([points[first], points[first + 1], points[first + 2]]);
  const nearest = new Float64Array(count).fill(Infinity);
  while (centers.length < k) {
    const c = centers[centers.length - 1];
    let total = 0;
    for (let i = 0; i < count; i++) {
      const d = dist2(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], c) * weights[i];
      if (d < nearest[i]) nearest[i] = d;
      total += nearest[i];
    }
    if (total < 1e-9) break;
    let target = rnd() * total, chosen = count - 1;
    for (let i = 0; i < count; i++) { target -= nearest[i]; if (target <= 0) { chosen = i; break; } }
    centers.push([points[chosen * 3], points[chosen * 3 + 1], points[chosen * 3 + 2]]);
  }
  const sums = new Float64Array(centers.length * 4);
  for (let iteration = 0; iteration < iterations; iteration++) {
    sums.fill(0);
    for (let i = 0; i < count; i++) {
      const l = points[i * 3], a = points[i * 3 + 1], b = points[i * 3 + 2];
      let best = 0, bestD = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const d = dist2(l, a, b, centers[c]);
        if (d < bestD) { bestD = d; best = c; }
      }
      const weight = weights[i];
      sums[best * 4] += l * weight; sums[best * 4 + 1] += a * weight; sums[best * 4 + 2] += b * weight; sums[best * 4 + 3] += weight;
    }
    for (let c = 0; c < centers.length; c++) {
      const m = sums[c * 4 + 3];
      if (m > 0) centers[c] = [sums[c * 4] / m, sums[c * 4 + 1] / m, sums[c * 4 + 2] / m];
    }
  }
  return centers.map((center, c) => ({ lab: center, weight: sums[c * 4 + 3] })).filter(c => c.weight > 0);
}

function mergeClosest(groups, maxColors, mergeBelow) {
  const list = groups.map(g => ({ lab: [...g.lab], weight: g.weight }));
  for (;;) {
    let bestI = -1, bestJ = -1, best = Infinity;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const d = Math.sqrt(dist2(...list[i].lab, list[j].lab));
        if (d < best) { best = d; bestI = i; bestJ = j; }
      }
    }
    if (bestI < 0 || (list.length <= maxColors && best >= mergeBelow)) break;
    const p = list[bestI], q = list[bestJ], total = p.weight + q.weight;
    p.lab = p.lab.map((v, k) => (v * p.weight + q.lab[k] * q.weight) / total);
    p.weight = total;
    list.splice(bestJ, 1);
  }
  return list;
}

/**
 * @returns {{clusters: Array, map: Uint8Array, players: Array, clusterRole: string[]}}
 * `map[i]` is the colour family of pixel i; `players` are the families with jobs and names.
 */
export function extractPalette(image, { maxColors = 5 } = {}) {
  const { n, w, h, L, A, B, S, V, edges, eRef } = image;
  const stride = Math.max(1, Math.floor(n / 14000));
  const count = Math.ceil(n / stride);
  const points = new Float32Array(count * 3), weights = new Float32Array(count);
  for (let k = 0, i = 0; k < count; k++, i += stride) {
    points[k * 3] = L[i]; points[k * 3 + 1] = A[i]; points[k * 3 + 2] = B[i];
    // A small vivid patch matters more to the eye than its area suggests.
    weights[k] = 0.6 + Math.min(1.8, Math.hypot(A[i], B[i]) / 40);
  }
  const rnd = mulberry32(image.hash ^ 0x9e3779b9);
  let groups = kmeans(points, weights, count, Math.min(10, count), rnd);
  groups = mergeClosest(groups, maxColors, 12);
  // A speck of colour cannot carry a voice; fold it into its nearest neighbour.
  const total = groups.reduce((sum, g) => sum + g.weight, 0);
  while (groups.length > 2) {
    const tiny = groups.findIndex(g => g.weight / total < 0.012);
    if (tiny < 0) break;
    groups.splice(tiny, 1);
  }

  const K = groups.length;
  const map = new Uint8Array(n);
  const acc = new Float64Array(K * 8); // L a b count x y salience chroma
  for (let i = 0; i < n; i++) {
    let best = 0, bestD = Infinity;
    for (let c = 0; c < K; c++) {
      const d = dist2(L[i], A[i], B[i], groups[c].lab);
      if (d < bestD) { bestD = d; best = c; }
    }
    map[i] = best;
    const o = best * 8;
    acc[o] += L[i]; acc[o + 1] += A[i]; acc[o + 2] += B[i]; acc[o + 3]++;
    acc[o + 4] += i % w; acc[o + 5] += Math.floor(i / w);
    acc[o + 6] += 0.65 * Math.min(1, edges[i] / eRef) + 0.35 * S[i] * V[i];
  }
  let clusters = [];
  for (let c = 0; c < K; c++) {
    const o = c * 8, m = acc[o + 3];
    if (!m) continue;
    const lab = [acc[o] / m, acc[o + 1] / m, acc[o + 2] / m];
    clusters.push({
      source: c, lab, rgb: labToRgb(...lab), share: m / n, chroma: labChroma(lab),
      cx: w > 1 ? acc[o + 4] / m / (w - 1) : 0.5, cy: h > 1 ? acc[o + 5] / m / (h - 1) : 0.5,
      focus: acc[o + 6] / m,
    });
  }
  clusters.sort((p, q) => q.share - p.share);
  const remap = new Uint8Array(K);
  clusters.forEach((cluster, index) => { remap[cluster.source] = index; delete cluster.source; });
  for (let i = 0; i < n; i++) map[i] = remap[map[i]];

  const names = namePalette(clusters.map(c => c.lab));
  clusters.forEach((cluster, index) => { cluster.index = index; cluster.name = names[index]; });
  return { clusters, map, ...assignRoles(clusters) };
}

/** The same palette with another colour family in the lead; the other jobs are dealt again among the rest. */
export function recast(palette, lead) {
  if (!Number.isInteger(lead) || lead < 0 || lead >= palette.clusters.length) return palette;
  return { ...palette, ...assignRoles(palette.clusters, lead), lead };
}

/**
 * Give each colour family the job a painter would give it. One family may hold two jobs in tiny palettes.
 * @param chosenLead index of a family the user put in the lead (optional)
 */
export function assignRoles(clusters, chosenLead = null) {
  const free = new Set(clusters.map(c => c.index));
  const take = (role, cluster) => {
    if (!cluster) return null;
    free.delete(cluster.index);
    return { id: role, role, cluster: cluster.index, rgb: cluster.rgb, lab: cluster.lab, name: cluster.name,
      share: cluster.share, cx: cluster.cx, cy: cluster.cy };
  };
  const pool = () => clusters.filter(c => free.has(c.index));
  const best = (list, score) => list.reduce((winner, c) => (winner === null || score(c) > score(winner) ? c : winner), null);

  const players = [];
  // 主角: the lightest family. When that is a large backdrop, the eye-catching family in front of it.
  const lightest = best(clusters, c => c.lab[0]);
  const backdrop = lightest.share > 0.45 && clusters.length > 1;
  const lead = take('lead', clusters[chosenLead] ?? (backdrop
    ? best(clusters.filter(c => c !== lightest), c => c.focus * Math.sqrt(c.share))
    : lightest));
  players.push(lead);
  // 底色: the darkest of the rest; in a two-colour picture one family does both low jobs.
  const ground = take('ground', best(pool(), c => -c.lab[0])) || { ...lead, id: 'ground', role: 'ground' };
  players.push(ground);
  const mass = take('mass', best(pool(), c => c.share)) || { ...ground, id: 'mass', role: 'mass' };
  players.push(mass);
  // 点睛: of what is left, the rarer and more vivid family; 过渡: the other one.
  const rest = pool();
  if (rest.length >= 2) {
    const accent = best(rest, c => c.chroma / (c.share + 0.05));
    players.push(take('accent', accent));
    players.push(take('mid', best(pool(), c => c.share)));
  } else if (rest.length === 1) {
    players.push(take(rest[0].chroma >= 22 && rest[0].share < 0.14 ? 'accent' : 'mid', rest[0]));
  }
  // Leftover families (only when a caller asks for more than five colours) join their nearest voice.
  const voiceOf = new Int8Array(clusters.length).fill(-1);
  players.forEach((player, index) => { if (voiceOf[player.cluster] < 0) voiceOf[player.cluster] = index; });
  for (const cluster of pool()) {
    const nearest = best(players, p => -deltaE(p.lab, cluster.lab));
    voiceOf[cluster.index] = players.indexOf(nearest);
  }
  return {
    players: ROLE_ORDER.map(role => players.find(p => p.role === role)).filter(Boolean),
    // Which voice a pixel of each colour family belongs to (used when you touch the painting).
    clusterRole: Array.from(voiceOf, index => players[index]?.role ?? 'mass'),
  };
}
