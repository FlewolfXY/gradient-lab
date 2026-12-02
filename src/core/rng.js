/* Small deterministic random helpers. The same painting, reading and seeds always give the same piece. */

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Order-sensitive integer hash, used to derive independent streams per bar / player / variation. */
export function hashInts(...values) {
  let h = 2166136261;
  for (const value of values) {
    h ^= (Math.trunc(Number(value) || 0) >>> 0);
    h = Math.imul(h, 16777619) >>> 0;
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995) >>> 0;
  }
  return (h ^ (h >>> 15)) >>> 0;
}

export function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export const randInt = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo));
export const pick = (rnd, list) => list[Math.min(list.length - 1, Math.floor(rnd() * list.length))];
export const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
export const lerp = (a, b, t) => a + (b - a) * t;
