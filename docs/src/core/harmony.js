/*
 * Harmony: keys, in-key chords and smooth voicings.
 *
 * Hard rules keep every painting in tune before anything expressive happens:
 * the first and last bar sit on the home chord, every fourth bar leans toward
 * the dominant, and every chord tone (sevenths and ninths included) belongs to
 * the scale of its bar.
 */

export const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
const SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const FLAT_KEYS = { major: new Set([5, 10, 3, 8, 1]), minor: new Set([2, 7, 0, 5, 10, 3]) };

export const usesFlats = (tonicPc, mode) => FLAT_KEYS[mode].has(tonicPc);
export const pcName = (pc, flats) => (flats ? FLAT : SHARP)[((pc % 12) + 12) % 12];
export const pitchName = (midi, flats = false) => `${pcName(midi, flats)}${Math.floor(midi / 12) - 1}`;
export const keyName = (tonicPc, mode) => `${pcName(tonicPc, usesFlats(tonicPc, mode))} ${mode === 'major' ? '大调' : '小调'}`;
export const scalePcs = (tonicPc, mode) => SCALES[mode].map(step => (tonicPc + step) % 12);

/** Scale degrees used for chords (the diminished one is left out), grouped by harmonic function. */
const DEGREES = {
  major: [['I', 0], ['ii', 1], ['iii', 2], ['IV', 3], ['V', 4], ['vi', 5]],
  minor: [['i', 0], ['III', 2], ['iv', 3], ['v', 4], ['VI', 5], ['VII', 6]],
};
const FAMILIES = {
  major: { home: ['I', 'vi'], away: ['IV', 'ii'], pull: ['V', 'iii'] },
  minor: { home: ['i', 'VI'], away: ['iv', 'III'], pull: ['VII', 'v'] },
};
export const FUNCTION_INFO = {
  home: { name: '安定', theory: '主功能', feel: '像在家里' },
  away: { name: '走远', theory: '下属功能', feel: '向外走一步' },
  pull: { name: '想回家', theory: '属功能', feel: '悬着，等着落下' },
  borrowed: { name: '借色', theory: '借用和弦', feel: '从隔壁的调借来一抹颜色' },
};

const functionOf = (mode, degree) => Object.keys(FAMILIES[mode]).find(fn => FAMILIES[mode][fn].includes(degree)) || 'home';

/**
 * Build a chord on a scale degree. `tension` 0 = triad, 1 = add the scale's own seventh,
 * 2 = also add the ninth when the scale offers a major ninth.
 */
export function diatonicChord(tonicPc, mode, degreeName, tension = 0) {
  const entry = DEGREES[mode].find(([name]) => name === degreeName) || DEGREES[mode][0];
  const [name, step] = entry;
  const scale = SCALES[mode];
  const tone = k => (tonicPc + scale[(step + k) % 7] + (step + k >= 7 ? 12 : 0)) % 12;
  const rootPc = tone(0), third = (tone(2) - rootPc + 12) % 12, seventh = (tone(6) - rootPc + 12) % 12;
  const ninth = (tone(1) - rootPc + 12) % 12;
  const flats = usesFlats(tonicPc, mode);
  const pcs = [rootPc, tone(2), tone(4)];
  let label = pcName(rootPc, flats) + (third === 3 ? 'm' : '');
  let tensionNote = '';
  if (tension >= 1) {
    pcs.push(tone(6));
    label += seventh === 11 ? 'maj7' : '7';
    tensionNote = '颜色浓 → 加一层七音';
    if (tension >= 2 && ninth === 2) {
      pcs.push(tone(1));
      label += '(9)';
      tensionNote = '颜色很浓 → 再加一层九音';
    }
  }
  return { degree: name, fn: functionOf(mode, name), rootPc, quality: third === 3 ? 'min' : 'maj', pcs, label,
    tension: tensionNote, borrowed: false, scale: scalePcs(tonicPc, mode) };
}

/** One chord from the parallel key: ♭VI / ♭VII in major, a bright IV in minor. */
export function borrowedChord(tonicPc, mode, nextIsHome) {
  const flats = true;
  if (mode === 'major') {
    const interval = nextIsHome ? 10 : 8, rootPc = (tonicPc + interval) % 12;
    return { degree: nextIsHome ? '♭VII' : '♭VI', fn: 'borrowed', rootPc, quality: 'maj',
      pcs: [rootPc, (rootPc + 4) % 12, (rootPc + 7) % 12], label: pcName(rootPc, flats), tension: '',
      borrowed: true, scale: scalePcs(tonicPc, 'minor') };
  }
  const rootPc = (tonicPc + 5) % 12;
  const dorian = [0, 2, 3, 5, 7, 9, 10].map(step => (tonicPc + step) % 12);
  return { degree: 'IV', fn: 'borrowed', rootPc, quality: 'maj', pcs: [rootPc, (rootPc + 4) % 12, (rootPc + 7) % 12],
    label: pcName(rootPc, usesFlats(tonicPc, mode)), tension: '', borrowed: true, scale: dorian };
}

const hueDiff = (a, b) => ((a - b + 180) % 360 + 360) % 360 - 180;

/** How far each bar's colour sits from the painting's overall colour, as a rank 0–1. */
export function departures(bars, global) {
  const meanSat = bars.reduce((sum, bar) => sum + bar.sat, 0) / bars.length;
  const raw = bars.map(bar => 0.5 * Math.min(1, Math.abs(hueDiff(bar.hue, global.hue)) / 90)
    + 0.3 * Math.min(1, Math.abs(bar.val - global.brightness) * 2)
    + 0.2 * Math.min(1, Math.abs(bar.sat - meanSat) * 1.5));
  const order = raw.map((_, i) => i).sort((a, b) => raw[a] - raw[b]);
  const rank = new Array(raw.length);
  order.forEach((bar, position) => { rank[bar] = position / Math.max(1, raw.length - 1); });
  return rank;
}

const tensionOf = sat => (sat > 0.62 ? 2 : sat > 0.4 ? 1 : 0);

/**
 * The chord of every bar, each with a one-line reason in the painter's words.
 * @param bars [{hue, sat, val}] per-bar colour facts
 */
export function chooseChords(bars, global, tonicPc, mode) {
  const rank = departures(bars, global);
  const family = FAMILIES[mode];
  const total = bars.length;
  const chords = [];
  bars.forEach((bar, index) => {
    const previous = chords[index - 1];
    const tension = tensionOf(bar.sat);
    let degree, reason;
    if (index === 0) {
      degree = family.home[0]; reason = '第一小节先回到主和弦，让耳朵知道“家”在哪';
    } else if (index === total - 1) {
      degree = family.home[0]; reason = '最后一小节回到主和弦，把话说完';
    } else if (index % 4 === 3) {
      degree = family.pull[0];
      if (previous?.degree === degree) degree = family.pull[1];
      reason = '一句话说到末尾，和弦悬起来，等下一句接住';
    } else {
      const tier = Math.min(2, Math.floor(rank[index] * 3));
      const fn = ['home', 'away', 'pull'][tier];
      const side = hueDiff(bar.hue, global.hue) >= 0 ? 0 : 1;
      degree = family[fn][side];
      if (previous?.degree === degree) degree = family[fn][1 - side];
      reason = [`这一段的颜色贴近整幅画的基调，和弦留在家附近`, `颜色开始偏离基调，和弦向外走一步`,
        `颜色离基调最远，和弦也走到最想回家的位置`][tier];
    }
    chords.push({ ...diatonicChord(tonicPc, mode, degree, tension), reason, departure: rank[index] });
  });

  // A picture with two rival hues borrows one chord where the second hue is strongest.
  if (global.secondHue !== null && total >= 8) {
    let best = -1, bestScore = 0;
    for (let index = 1; index < total - 1; index++) {
      if (index % 4 === 3 || index % 4 === 0) continue;
      const near = 1 - Math.min(1, Math.abs(hueDiff(bars[index].hue, global.secondHue)) / 60);
      const score = near * bars[index].sat;
      if (near > 0.35 && score > bestScore) { bestScore = score; best = index; }
    }
    if (best > 0) {
      const nextIsHome = chords[best + 1].fn === 'home';
      chords[best] = { ...borrowedChord(tonicPc, mode, nextIsHome),
        reason: '画里的第二种主色在这里最浓，和弦向隔壁的调借一抹颜色', departure: rank[best] };
    }
  }
  return chords;
}

/** Other chords a bar could take, grouped by how they feel. */
export function chordChoices(tonicPc, mode, sat = 0.3) {
  const tension = tensionOf(sat);
  const list = [];
  for (const fn of ['home', 'away', 'pull']) {
    for (const degree of FAMILIES[mode][fn]) list.push(diatonicChord(tonicPc, mode, degree, tension));
  }
  list.push(borrowedChord(tonicPc, mode, false));
  if (mode === 'major') list.push(borrowedChord(tonicPc, mode, true));
  return list;
}

/** Rebuild a stored chord choice ({degree, borrowed}) for the current key. */
export function chordFromChoice(choice, tonicPc, mode, sat = 0.3) {
  if (!choice || typeof choice.degree !== 'string') return null;
  if (choice.borrowed) {
    if (mode === 'major' && (choice.degree === '♭VII' || choice.degree === '♭VI')) return borrowedChord(tonicPc, mode, choice.degree === '♭VII');
    if (mode === 'minor' && choice.degree === 'IV') return borrowedChord(tonicPc, mode, false);
    return null;
  }
  if (!DEGREES[mode].some(([name]) => name === choice.degree)) return null;
  return diatonicChord(tonicPc, mode, choice.degree, tensionOf(sat));
}

/**
 * A close voicing of the chord between `lo` and `hi` that moves as little as
 * possible from the previous voicing. Ninth chords drop their fifth.
 */
export function voiceChord(chord, previous = null, lo = 52, hi = 74, shift = 0) {
  const pcs = chord.pcs.length >= 5 ? [chord.pcs[0], chord.pcs[1], chord.pcs[3], chord.pcs[4]] : chord.pcs.slice(0, 4);
  const candidates = [];
  for (let rotation = 0; rotation < pcs.length; rotation++) {
    for (let base = lo; base <= lo + 11; base++) {
      if (((base % 12) + 12) % 12 !== pcs[rotation]) continue;
      const notes = [base];
      for (let k = 1; k < pcs.length; k++) {
        const pc = pcs[(rotation + k) % pcs.length];
        let note = notes[k - 1] + 1;
        while (((note % 12) + 12) % 12 !== pc) note++;
        notes.push(note);
      }
      if (notes[notes.length - 1] <= hi + 4) candidates.push(notes);
    }
  }
  if (!candidates.length) return pcs.map(pc => lo + ((pc - lo) % 12 + 12) % 12);
  const centre = (lo + hi) / 2;
  const score = notes => {
    let cost = Math.abs((notes[0] + notes[notes.length - 1]) / 2 - centre) * 0.35;
    if (previous?.length) {
      for (const note of notes) cost += Math.min(...previous.map(p => Math.abs(p - note)));
      for (const p of previous) cost += Math.min(...notes.map(note => Math.abs(p - note))) * 0.5;
    }
    return cost;
  };
  candidates.sort((a, b) => score(a) - score(b));
  return candidates[Math.min(candidates.length - 1, Math.max(0, shift))];
}
