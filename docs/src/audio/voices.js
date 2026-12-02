/*
 * The instrument shelf. Every timbre is a small hand-built Web Audio patch:
 * no sample downloads except the piano, identical live and in offline export.
 *
 * A voice is `play(ac, out, note)` with note = {f (Hz), t (start), d (seconds),
 * v (0–1)}; it schedules its own nodes and returns the time it falls silent.
 */

const noiseCache = new WeakMap();
function noiseBuffer(ac) {
  let buffer = noiseCache.get(ac);
  if (!buffer) {
    buffer = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 22222;
    for (let i = 0; i < data.length; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;   // fixed noise: exports are repeatable
      data[i] = (seed >>> 8) / 8388608 - 1;
    }
    noiseCache.set(ac, buffer);
  }
  return buffer;
}

function osc(ac, type, freq, t, stopAt, detune = 0) {
  const node = ac.createOscillator();
  node.type = type; node.frequency.value = freq;
  if (detune) node.detune.value = detune;
  node.start(t); node.stop(stopAt);
  return node;
}
function gain(ac, value = 0) { const node = ac.createGain(); node.gain.value = value; return node; }
function filter(ac, type, freq, q = 0.7) {
  const node = ac.createBiquadFilter();
  node.type = type; node.frequency.value = freq; node.Q.value = q;
  return node;
}
/** Struck sound: quick attack, then an exponential ring-out with time constant `tau`. */
function ring(node, t, peak, attack, tau) {
  node.gain.setValueAtTime(0, t);
  node.gain.linearRampToValueAtTime(peak, t + attack);
  node.gain.setTargetAtTime(0, t + attack, tau);
}
/** Held sound: attack, settle to a sustain level, release when the note ends. */
function hold(node, t, d, peak, attack, sustain, settle, release) {
  node.gain.setValueAtTime(0, t);
  node.gain.linearRampToValueAtTime(peak, t + attack);
  node.gain.setTargetAtTime(peak * sustain, t + attack, settle);
  node.gain.setTargetAtTime(0, Math.max(t + attack + 0.01, t + d), release);
}
function noise(ac, t, stopAt, offset = 0) {
  const node = ac.createBufferSource();
  node.buffer = noiseBuffer(ac); node.loop = true;
  node.start(t, offset % 1); node.stop(stopAt);
  return node;
}
// Bright patches are tamed as they climb; low notes get a little help.
const tilt = (f, amount = 0.3) => Math.pow(440 / Math.max(60, f), amount);

const TIMBRES = {
  bell: { label: '玻璃钟', family: 'struck', play(ac, out, { f, t, d, v }) {
    const tau = Math.min(1.5, 0.55 + d * 0.35), end = t + tau * 6;
    const amp = gain(ac);
    ring(amp, t, 0.2 * v * tilt(f, 0.45), 0.003, tau);
    const carrier = osc(ac, 'sine', f, t, end);
    const mod = osc(ac, 'sine', f * 3.5, t, end), depth = gain(ac);
    depth.gain.setValueAtTime(f * (1.2 + 2.6 * v), t);
    depth.gain.setTargetAtTime(f * 0.25, t, 0.16);
    mod.connect(depth).connect(carrier.frequency);
    const shimmer = osc(ac, 'sine', f * 2, t, end, 4), air = gain(ac, 0.22);
    carrier.connect(amp); shimmer.connect(air).connect(amp);
    amp.connect(out);
    return end;
  } },
  celesta: { label: '八音盒', family: 'struck', play(ac, out, { f, t, d, v }) {
    const tau = Math.min(0.9, 0.34 + d * 0.2), end = t + tau * 6;
    const amp = gain(ac);
    ring(amp, t, 0.26 * v * tilt(f, 0.4), 0.002, tau);
    osc(ac, 'sine', f, t, end).connect(amp);
    const tine = gain(ac); ring(tine, t, 0.3, 0.001, 0.045);
    osc(ac, 'sine', f * 4, t, t + 0.4).connect(tine).connect(amp);
    const ping = gain(ac); ring(ping, t, 0.12, 0.001, 0.02);
    osc(ac, 'sine', f * 6.27, t, t + 0.2).connect(ping).connect(amp);
    amp.connect(out);
    return end;
  } },
  marimba: { label: '木琴', family: 'struck', play(ac, out, { f, t, v }) {
    const end = t + 1.6, amp = gain(ac);
    ring(amp, t, 0.34 * v * tilt(f, 0.3), 0.002, 0.2);
    osc(ac, 'sine', f, t, end).connect(amp);
    const bar = gain(ac); ring(bar, t, 0.32, 0.001, 0.035);
    osc(ac, 'sine', f * 3.93, t, t + 0.3).connect(bar).connect(amp);
    const click = gain(ac); ring(click, t, 0.2, 0.001, 0.006);
    noise(ac, t, t + 0.06, f).connect(filter(ac, 'bandpass', 2200, 1.2)).connect(click).connect(amp);
    amp.connect(out);
    return end;
  } },
  kalimba: { label: '拇指琴', family: 'struck', play(ac, out, { f, t, d, v }) {
    const tau = Math.min(0.7, 0.3 + d * 0.2), end = t + tau * 6, amp = gain(ac);
    ring(amp, t, 0.3 * v * tilt(f, 0.35), 0.002, tau);
    const body = osc(ac, 'sine', f * 1.012, t, end);
    body.frequency.setTargetAtTime(f, t, 0.02);
    body.connect(amp);
    const reed = gain(ac); ring(reed, t, 0.2, 0.001, 0.09);
    osc(ac, 'triangle', f * 2, t, t + 0.7).connect(reed).connect(amp);
    const tick = gain(ac); ring(tick, t, 0.14, 0.001, 0.02);
    osc(ac, 'sine', f * 5.4, t, t + 0.2).connect(tick).connect(amp);
    amp.connect(out);
    return end;
  } },
  pluck: { label: '拨弦', family: 'struck', play(ac, out, { f, t, d, v }) {
    const tau = Math.min(0.8, 0.28 + d * 0.3), end = t + tau * 6, amp = gain(ac);
    ring(amp, t, 0.2 * v * tilt(f, 0.3), 0.003, tau);
    const lp = filter(ac, 'lowpass', Math.min(9000, f * (3 + 5 * v)), 1.2);
    lp.frequency.setTargetAtTime(Math.min(4000, f * 1.6), t, 0.09);
    osc(ac, 'sawtooth', f, t, end).connect(lp);
    osc(ac, 'sawtooth', f, t, end, 7).connect(lp);
    lp.connect(amp).connect(out);
    return end;
  } },
  harp: { label: '竖琴', family: 'struck', play(ac, out, { f, t, d, v }) {
    const tau = Math.min(1.2, 0.5 + d * 0.3), end = t + tau * 6, amp = gain(ac);
    ring(amp, t, 0.26 * v * tilt(f, 0.3), 0.004, tau);
    const lp = filter(ac, 'lowpass', Math.min(7000, f * 5), 0.6);
    lp.frequency.setTargetAtTime(Math.min(3000, f * 2), t, 0.25);
    osc(ac, 'triangle', f, t, end).connect(lp);
    const octave = gain(ac, 0.28);
    osc(ac, 'sine', f * 2, t, end, 3).connect(octave).connect(lp);
    lp.connect(amp).connect(out);
    return end;
  } },
  epiano: { label: '电钢琴', family: 'struck', play(ac, out, { f, t, d, v }) {
    const release = 0.35, end = t + d + release * 5, amp = gain(ac);
    hold(amp, t, d, 0.24 * v * tilt(f, 0.3), 0.004, 0.25, 0.5, release / 3);
    const carrier = osc(ac, 'sine', f, t, end);
    const mod = osc(ac, 'sine', f, t, end), depth = gain(ac);
    depth.gain.setValueAtTime(f * (0.6 + 1.6 * v), t);
    depth.gain.setTargetAtTime(f * 0.15, t, 0.25);
    mod.connect(depth).connect(carrier.frequency);
    const tine = gain(ac); ring(tine, t, 0.1 * v, 0.001, 0.05);
    osc(ac, 'sine', f * 7, t, t + 0.3).connect(tine).connect(amp);
    carrier.connect(amp).connect(out);
    return end;
  } },
  flute: { label: '口哨', family: 'held', play(ac, out, { f, t, d, v }) {
    const release = 0.16, end = t + d + release * 5, amp = gain(ac);
    hold(amp, t, d, 0.2 * v * tilt(f, 0.35), 0.05, 0.86, 0.2, release / 3);
    const tone = osc(ac, 'sine', f, t, end);
    const vibrato = osc(ac, 'sine', 5.2, t, end), depth = gain(ac);
    depth.gain.setValueAtTime(0, t);
    depth.gain.setTargetAtTime(f * 0.006, t + 0.16, 0.2);
    vibrato.connect(depth).connect(tone.frequency);
    const second = gain(ac, 0.1);
    osc(ac, 'sine', f * 2, t, end).connect(second).connect(amp);
    const breath = gain(ac, 0.035);
    noise(ac, t, end, f).connect(filter(ac, 'bandpass', Math.min(8000, f * 2), 1.5)).connect(breath).connect(amp);
    tone.connect(amp).connect(out);
    return end;
  } },
  pad: { label: '暖弦', family: 'held', play(ac, out, { f, t, d, v }) {
    const attack = Math.min(0.7, 0.2 + d * 0.2), release = 1.1, end = t + d + release * 4, amp = gain(ac);
    hold(amp, t, d, 0.1 * v * tilt(f, 0.2), attack, 0.85, 0.6, release / 3);
    const lp = filter(ac, 'lowpass', 700 + 900 * v, 0.6);
    lp.frequency.setTargetAtTime(1000 + 1100 * v, t, attack);
    for (const cents of [-9, 0, 8]) osc(ac, 'sawtooth', f, t, end, cents).connect(lp);
    lp.connect(amp).connect(out);
    return end;
  } },
  air: { label: '雾', family: 'held', play(ac, out, { f, t, d, v }) {
    const attack = Math.min(0.9, 0.3 + d * 0.2), release = 1.6, end = t + d + release * 4, amp = gain(ac);
    hold(amp, t, d, 0.17 * v * tilt(f, 0.2), attack, 0.9, 0.8, release / 3);
    const lp = filter(ac, 'lowpass', 1500, 0.5);
    osc(ac, 'triangle', f, t, end, -5).connect(lp);
    osc(ac, 'triangle', f, t, end, 6).connect(lp);
    const octave = gain(ac, 0.2);
    osc(ac, 'sine', f * 2, t, end).connect(octave).connect(lp);
    const breath = gain(ac, 0.02);
    noise(ac, t, end, f * 3).connect(filter(ac, 'bandpass', Math.min(6000, f * 3), 0.8)).connect(breath).connect(amp);
    lp.connect(amp).connect(out);
    return end;
  } },
  organ: { label: '簧风琴', family: 'held', play(ac, out, { f, t, d, v }) {
    const release = 0.5, end = t + d + release * 4, amp = gain(ac);
    hold(amp, t, d, 0.12 * v * tilt(f, 0.25), 0.09, 0.9, 0.4, release / 3);
    [[1, 1], [2, 0.45], [3, 0.2], [4, 0.08]].forEach(([ratio, level], k) => {
      const partial = gain(ac, level);
      osc(ac, 'sine', f * ratio, t, end, k * 2 - 2).connect(partial).connect(amp);
    });
    amp.connect(out);
    return end;
  } },
  sawpad: { label: '电气长音', family: 'held', play(ac, out, { f, t, d, v }) {
    const release = 0.8, end = t + d + release * 4, amp = gain(ac);
    hold(amp, t, d, 0.085 * v, 0.25, 0.8, 0.4, release / 3);
    const lp = filter(ac, 'lowpass', 500, 2);
    lp.frequency.setTargetAtTime(900 + 500 * v, t, 0.5);
    for (const cents of [-14, 0, 13]) osc(ac, 'sawtooth', f, t, end, cents).connect(lp);
    lp.connect(amp).connect(out);
    return end;
  } },
  pulse: { label: '脉冲', family: 'held', play(ac, out, { f, t, d, v }) {
    const release = 0.18, end = t + d + release * 5, amp = gain(ac);
    hold(amp, t, d, 0.11 * v * tilt(f, 0.4), 0.003, 0.4, 0.08, release / 3);
    const lp = filter(ac, 'lowpass', Math.min(5000, f * 5), 1);
    osc(ac, 'square', f, t, end).connect(lp);
    osc(ac, 'square', f, t, end, 9).connect(lp);
    lp.connect(amp).connect(out);
    return end;
  } },
  sub: { label: '低吟', family: 'bass', play(ac, out, { f, t, d, v }) {
    const release = 0.22, end = t + d + release * 5, amp = gain(ac);
    hold(amp, t, d, 0.42 * v, 0.014, 0.8, 0.3, release / 3);
    const lp = filter(ac, 'lowpass', 520, 0.5);
    osc(ac, 'sine', f, t, end).connect(lp);
    const body = gain(ac, 0.22);
    osc(ac, 'triangle', f, t, end).connect(body).connect(lp);
    // An octave shadow keeps the bass audible on phone speakers.
    const shadow = gain(ac, 0.3);
    osc(ac, 'sine', f * 2, t, end).connect(shadow).connect(lp);
    lp.connect(amp).connect(out);
    return end;
  } },
  pbass: { label: '拨弦低音', family: 'bass', play(ac, out, { f, t, d, v }) {
    const tau = Math.min(0.7, 0.3 + d * 0.3), end = t + tau * 6, amp = gain(ac);
    ring(amp, t, 0.5 * v, 0.006, tau);
    const lp = filter(ac, 'lowpass', 1500, 0.8);
    lp.frequency.setTargetAtTime(320, t, 0.1);
    osc(ac, 'triangle', f, t, end).connect(lp);
    const shadow = gain(ac, 0.35);
    osc(ac, 'sine', f * 2, t, end).connect(shadow).connect(lp);
    lp.connect(amp).connect(out);
    return end;
  } },
  sqbass: { label: '方波低音', family: 'bass', play(ac, out, { f, t, d, v }) {
    const release = 0.12, end = t + d + release * 5, amp = gain(ac);
    hold(amp, t, d, 0.2 * v, 0.004, 0.6, 0.12, release / 3);
    const lp = filter(ac, 'lowpass', 900, 2.5);
    lp.frequency.setTargetAtTime(260, t, 0.09);
    osc(ac, 'square', f, t, end).connect(lp);
    const shadow = gain(ac, 0.25);
    osc(ac, 'sine', f * 2, t, end).connect(shadow).connect(amp);
    lp.connect(amp).connect(out);
    return end;
  } },
};

/** Percussion for the 笔触 voice, keyed by the GM drum numbers the arranger writes. */
const DRUM_KIT = {
  70(ac, out, { t, v }) {       // shaker: beads in a box
    const amp = gain(ac); ring(amp, t, 0.2 * v, 0.004, 0.016);
    noise(ac, t, t + 0.12, t * 7).connect(filter(ac, 'highpass', 6200, 0.7)).connect(amp).connect(out);
    return t + 0.15;
  },
  36(ac, out, { t, v }) {       // thump: a soft felt beat
    const amp = gain(ac); ring(amp, t, 0.55 * v, 0.004, 0.075);
    const tone = osc(ac, 'sine', 105, t, t + 0.6);
    tone.frequency.setTargetAtTime(46, t, 0.035);
    tone.connect(amp).connect(out);
    return t + 0.6;
  },
  37(ac, out, { t, v }) {       // tick: the wood of the brush handle
    const amp = gain(ac); ring(amp, t, 0.2 * v, 0.001, 0.014);
    osc(ac, 'triangle', 1180, t, t + 0.1).connect(amp);
    const snap = gain(ac); ring(snap, t, 0.12 * v, 0.001, 0.008);
    noise(ac, t, t + 0.05, t * 3).connect(filter(ac, 'bandpass', 3200, 1.5)).connect(snap).connect(out);
    amp.connect(out);
    return t + 0.12;
  },
};

// ---------- piano samples (Salamander Grand, CC BY 3.0) ----------

const PIANO_NOTES = [['A1', 33], ['C2', 36], ['Fs2', 42], ['C3', 48], ['Fs3', 54], ['C4', 60], ['Fs4', 66], ['C5', 72], ['Fs5', 78], ['C6', 84], ['Fs6', 90], ['C7', 96]];
const piano = { buffers: null, loading: null, failed: false };

/** Starts (once) loading the piano. Resolves true when samples are ready, false if they cannot be had. */
export function loadPiano(ac, baseUrl = new URL('../../assets/piano/', import.meta.url).href) {
  if (piano.buffers) return Promise.resolve(true);
  if (!piano.loading) {
    piano.loading = Promise.all(PIANO_NOTES.map(async ([name, midi]) => {
      const response = await fetch(`${baseUrl}${name}.mp3`);
      if (!response.ok) throw new Error(`piano sample ${name}: ${response.status}`);
      return { midi, buffer: await ac.decodeAudioData(await response.arrayBuffer()) };
    })).then(buffers => { piano.buffers = buffers; return true; })
      .catch(() => { piano.failed = true; piano.loading = null; return false; });
  }
  return piano.loading;
}
export const pianoReady = () => Boolean(piano.buffers);

TIMBRES.keys = { label: '钢琴', family: 'struck', play(ac, out, note) {
  if (!piano.buffers) return TIMBRES.epiano.play(ac, out, note);   // honest fallback while samples load
  const { f, t, d, v } = note;
  const midi = 69 + 12 * Math.log2(f / 440);
  const sample = piano.buffers.reduce((best, s) => (Math.abs(s.midi - midi) < Math.abs(best.midi - midi) ? s : best));
  const source = ac.createBufferSource();
  source.buffer = sample.buffer;
  source.playbackRate.value = Math.pow(2, (midi - sample.midi) / 12);
  const release = 0.28, end = t + d + release * 5, amp = gain(ac);
  amp.gain.setValueAtTime(0.9 * Math.pow(v, 1.3), t);
  amp.gain.setTargetAtTime(0, t + Math.max(0.12, d), release);
  // Softer playing is also darker, like felt on the hammers.
  source.connect(filter(ac, 'lowpass', 1800 + 7000 * v, 0.4)).connect(amp).connect(out);
  source.start(t); source.stop(end);
  return end;
} };

export const TIMBRE_IDS = Object.keys(TIMBRES);
export const timbreLabel = id => TIMBRES[id]?.label ?? id;
export const timbreFamily = id => TIMBRES[id]?.family ?? 'struck';

/** Timbres a voice may choose from, by the job it does. */
export const TIMBRE_SHELF = {
  lead: ['keys', 'bell', 'celesta', 'flute', 'kalimba', 'epiano', 'pulse', 'harp'],
  mid: ['harp', 'pluck', 'kalimba', 'celesta', 'marimba', 'keys', 'epiano'],
  accent: ['bell', 'celesta', 'marimba', 'kalimba', 'pluck', 'keys'],
  mass: ['pad', 'air', 'organ', 'sawpad', 'keys'],
  ground: ['sub', 'pbass', 'sqbass', 'keys'],
};

export function playTimbre(ac, out, id, note) {
  return (TIMBRES[id] || TIMBRES.keys).play(ac, out, note);
}
export function playDrum(ac, out, drum, note) {
  return (DRUM_KIT[drum] || DRUM_KIT[70])(ac, out, note);
}

// ---------- sound gradients: one skeleton, different worlds ----------

const labHue = lab => (Math.atan2(lab[2], lab[1]) * 180 / Math.PI + 360) % 360;
function temperature(lab) {
  if (Math.hypot(lab[1], lab[2]) < 10) return 'neutral';
  const hue = labHue(lab);
  return hue >= 330 || hue <= 110 ? 'warm' : 'cool';
}

/** 原色: each colour picks the instrument that suits its nature. Cool → glass and air, warm → wood and string. */
function nativeTimbre(role, lab, taken) {
  const temp = temperature(lab), light = lab[0];
  let options;
  if (role === 'lead') options = light < 45 ? ['flute', 'keys'] : temp === 'cool' ? ['bell', 'keys'] : temp === 'warm' ? ['celesta', 'keys'] : ['keys', 'bell'];
  else if (role === 'mid') options = temp === 'warm' ? ['pluck', 'harp'] : temp === 'cool' ? ['kalimba', 'harp'] : ['harp', 'kalimba'];
  else if (role === 'accent') options = light > 55 ? ['bell', 'celesta', 'marimba'] : ['marimba', 'kalimba', 'celesta'];
  else if (role === 'mass') options = temp === 'warm' ? ['pad', 'organ'] : temp === 'cool' ? ['air', 'pad'] : ['organ', 'air'];
  else options = temp === 'warm' ? ['pbass'] : ['sub'];
  return options.find(id => !taken.has(id)) || options[0];
}

// `gain` and `mix` level the worlds against each other (measured on the gallery, about −17 LUFS each).
export const SOUND_WORLDS = {
  native: { name: '原色', desc: '每种颜色用自己的音色', reverb: 3.0, wet: 0.3, echo: [0.75, 0.26, 0.5], gain: 1 },
  piano: { name: '钢琴', desc: '干净琴音 · 听见线条', reverb: 2.4, wet: 0.24, echo: [0.75, 0.2, 0.15], gain: 1.45,
    mix: { ground: 2.2, mass: 1.25 }, roles: { lead: 'keys', mid: 'keys', accent: 'keys', mass: 'keys', ground: 'keys' }, drums: false },
  ice: { name: '冰蓝透明', desc: '玻璃钟声 · 柔长回响', reverb: 6.5, wet: 0.5, echo: [0.75, 0.34, 0.8], gain: 0.88,
    roles: { lead: 'bell', mid: 'celesta', accent: 'bell', mass: 'air', ground: 'sub' } },
  forest: { name: '潮湿森林', desc: '温暖木质 · 轻柔回声', reverb: 3.2, wet: 0.38, echo: [0.5, 0.22, 0.4], gain: 1.3,
    roles: { lead: 'keys', mid: 'kalimba', accent: 'marimba', mass: 'organ', ground: 'pbass' } },
  machine: { name: '冷紫机械', desc: '跳动脉冲 · 电子颗粒', reverb: 1.6, wet: 0.2, echo: [0.25, 0.38, 0.9], gain: 1.3,
    mix: { ground: 1.5 }, roles: { lead: 'pulse', mid: 'pluck', accent: 'pulse', mass: 'sawpad', ground: 'sqbass' } },
};

/**
 * Which timbre each voice of the cast plays in a sound world. A timbre the user chose by hand wins.
 * @param cast [{role, timbre, lab?, rgb}] @returns {{[role]: timbreId}}
 */
export function resolveTimbres(cast, worldId, labOf) {
  const world = SOUND_WORLDS[worldId] || SOUND_WORLDS.native;
  const out = {}, taken = new Set();
  for (const role of ['lead', 'mass', 'ground', 'mid', 'accent']) {
    const player = cast.find(p => p.role === role);
    if (!player) continue;
    const chosen = player.timbre && TIMBRES[player.timbre] ? player.timbre
      : world.roles ? world.roles[role] : nativeTimbre(role, labOf(player), taken);
    out[role] = chosen;
    if (!world.roles) taken.add(chosen);
  }
  return out;
}
