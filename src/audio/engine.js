/*
 * Playback. One mixing graph is used both live and for offline export, so what
 * you hear is what you take away. The transport reads the piece's stored notes
 * with a short look-ahead; edits made while playing are heard on the next pass
 * of the scheduler without restarting.
 */
import { playTimbre, playDrum, resolveTimbres, SOUND_WORLDS, loadPiano, pianoReady } from './voices.js';
import { rgbToLab } from '../core/color.js';
import { flatten } from '../core/piece.js';

const ROLE_MIX = {
  lead: { level: 0.8, reverb: 0.3, echo: 0.2 },
  mid: { level: 0.46, reverb: 0.26, echo: 0.14 },
  accent: { level: 0.42, reverb: 0.5, echo: 0.4 },
  mass: { level: 0.22, reverb: 0.42, echo: 0 },
  ground: { level: 0.13, reverb: 0.05, echo: 0 },
  stroke: { level: 0.3, reverb: 0.1, echo: 0 },
};
const ROLES = Object.keys(ROLE_MIX);
const LOOKAHEAD = 0.22, TICK_MS = 25;

/** A room: stereo noise that darkens as it decays. Deterministic, so exports repeat exactly. */
function impulse(ac, seconds) {
  const rate = ac.sampleRate, length = Math.max(1, Math.round(seconds * rate));
  const buffer = ac.createBuffer(2, length, rate);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    let seed = 777 + channel * 9973, low = 0;
    const predelay = Math.round(0.012 * rate);
    for (let i = predelay; i < length; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      const white = (seed >>> 8) / 8388608 - 1, t = i / length;
      // High frequencies die first: the low-pass coefficient closes over time.
      const k = 0.55 * Math.pow(1 - t, 1.4) + 0.04;
      low += k * (white - low);
      data[i] = low * Math.pow(1 - t, 2.2) * 2.2;
    }
  }
  return buffer;
}

function softClip(ac) {
  const shaper = ac.createWaveShaper(), curve = new Float32Array(2049);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / 1024 - 1) * 1.6;
    curve[i] = Math.tanh(x) / Math.tanh(1.6);
  }
  shaper.curve = curve; shaper.oversample = '2x';
  return shaper;
}

/** The mixing desk. Works on a live or an offline context. */
export function buildMix(ac, destination) {
  const out = ac.createGain();
  const clip = softClip(ac);
  const makeup = ac.createGain(); makeup.gain.value = 1.5;
  const glue = ac.createDynamicsCompressor();
  glue.threshold.value = -18; glue.knee.value = 16; glue.ratio.value = 2.5; glue.attack.value = 0.015; glue.release.value = 0.28;
  const sum = ac.createGain(), trim = ac.createGain();
  // Nothing useful lives below 35 Hz; removing it keeps the compressor from pumping.
  const rumble = ac.createBiquadFilter(); rumble.type = 'highpass'; rumble.frequency.value = 35; rumble.Q.value = 0.7;
  // A little air on top so bells and plucks stay clear on small speakers.
  const air = ac.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = 4500; air.gain.value = 3;
  sum.connect(trim).connect(rumble).connect(glue).connect(makeup).connect(air).connect(clip).connect(out).connect(destination);

  const room = ac.createConvolver(), roomReturn = ac.createGain();
  room.connect(roomReturn).connect(sum);

  // Ping-pong echo: left, right, left…
  const echoIn = ac.createGain(), left = ac.createDelay(2), right = ac.createDelay(2);
  const feedLeft = ac.createGain(), feedRight = ac.createGain(), merger = ac.createChannelMerger(2), echoReturn = ac.createGain();
  echoIn.connect(left); left.connect(merger, 0, 0); left.connect(feedLeft).connect(right);
  right.connect(merger, 0, 1); right.connect(feedRight).connect(left);
  merger.connect(echoReturn).connect(sum);
  const echoToRoom = ac.createGain(); echoToRoom.gain.value = 0.35;
  echoReturn.connect(echoToRoom).connect(room);

  const strips = {};
  for (const role of ROLES) {
    const input = ac.createGain(), fader = ac.createGain(), toRoom = ac.createGain(), toEcho = ac.createGain();
    fader.gain.value = ROLE_MIX[role].level;
    toRoom.gain.value = ROLE_MIX[role].reverb; toEcho.gain.value = ROLE_MIX[role].echo;
    input.connect(fader);
    fader.connect(sum); fader.connect(toRoom).connect(room); fader.connect(toEcho).connect(echoIn);
    strips[role] = { input, fader };
  }

  let worldId = null, roomSeconds = 0, worldMix = {};
  return {
    ac, out, strips,
    /** Reverb, echo and drum switch of a sound world. Echo time follows the tempo. */
    setWorld(id, tempo) {
      const world = SOUND_WORLDS[id] || SOUND_WORLDS.native;
      if (roomSeconds !== world.reverb) { room.buffer = impulse(ac, world.reverb); roomSeconds = world.reverb; }
      const now = ac.currentTime;
      roomReturn.gain.setTargetAtTime(world.wet * 1.6, now, 0.05);
      const [beats, feedback, wet] = world.echo;
      const time = Math.min(1.9, beats * 60 / tempo);
      left.delayTime.setTargetAtTime(time, now, 0.05); right.delayTime.setTargetAtTime(time, now, 0.05);
      feedLeft.gain.setTargetAtTime(feedback, now, 0.05); feedRight.gain.setTargetAtTime(feedback, now, 0.05);
      echoReturn.gain.setTargetAtTime(wet, now, 0.05);
      trim.gain.setTargetAtTime(world.gain ?? 1, now, 0.05);
      worldMix = world.mix || {};
      worldId = id;
    },
    get world() { return worldId; },
    /** Per-voice faders from the cast; `solo` silences everyone else. */
    setCast(cast, solo = null) {
      const now = ac.currentTime;
      for (const role of ROLES) {
        const player = cast.find(p => p.role === role);
        const audible = player && !player.mute && (!solo || solo === role);
        strips[role].fader.gain.setTargetAtTime(audible ? ROLE_MIX[role].level * player.volume * (worldMix[role] ?? 1) : 0, now, 0.03);
      }
    },
  };
}

const velocityCurve = v => Math.pow(Math.max(1, Math.min(127, v)) / 127, 1.4);
const panOf = (role, x) => Math.max(-0.75, Math.min(0.75, ((Number.isFinite(x) ? x : 0.5) - 0.5) * (role === 'ground' ? 0.4 : 1.4)));

/** Play one note of one voice into `input` at `time`. Returns when it ends. */
function fire(ac, input, role, timbre, note, time, seconds, drums = true) {
  const pan = ac.createStereoPanner();
  pan.pan.value = panOf(role, note.x);
  pan.connect(input);
  if (role === 'stroke') return drums ? playDrum(ac, pan, note.p, { t: time, v: velocityCurve(note.v) }) : time;
  return playTimbre(ac, pan, timbre, { f: 440 * Math.pow(2, (note.p - 69) / 12), t: time, d: seconds, v: velocityCurve(note.v) });
}

// A player's hands are never perfectly on the grid. Offsets are a fixed function of the note, so a piece
// sounds the same every time it is played or exported.
const LOOSENESS = { lead: 0.007, mid: 0.005, accent: 0.009, mass: 0, ground: 0.002, stroke: 0.003 };
function humanize(role, note, index) {
  let h = Math.imul((Math.round(note.beat * 96) + 1) * 2654435761, (note.p + 7) * 40503) >>> 0;
  h ^= h >>> 15;
  const spread = (((h % 2001) / 1000) - 1) * (LOOSENESS[role] ?? 0.004);
  // Chords are rolled from the bottom, like fingers across strings.
  return role === 'mass' ? index * 0.014 : spread;
}

/** The piece as the transport needs it. */
function prepare(piece, ctx) {
  const tracks = flatten(piece, ctx);
  const marks = tracks.marks || [];
  delete tracks.marks;
  const events = [];
  for (const [role, notes] of Object.entries(tracks)) {
    let chordBeat = -1, chordIndex = 0;
    for (const note of notes) {
      chordIndex = note.beat === chordBeat ? chordIndex + 1 : 0;
      chordBeat = note.beat;
      events.push({ role, note, beat: note.beat, late: humanize(role, note, chordIndex) });
    }
  }
  marks.forEach(mark => events.push({ role: mark.role, note: mark, beat: mark.beat, mark: true, late: 0 }));
  events.sort((a, b) => a.beat - b.beat);
  const world = SOUND_WORLDS[piece.world] ? piece.world : 'native';
  return {
    events, tempo: ctx.plan.tempo, total: piece.bars.length * 4, world, cast: piece.cast,
    drums: SOUND_WORLDS[world].drums !== false,
    timbres: resolveTimbres(piece.cast, world, player => rgbToLab(...player.rgb)),
  };
}

export class Engine {
  constructor() {
    this.ac = null; this.mix = null; this.song = null;
    this.playing = false; this.loop = true; this.solo = null;
    this.onState = () => {}; this.onEnd = () => {};
    this._origin = 0; this._pausedBeat = 0; this._nextAbs = 0; this._timer = null;
    this._session = null; this._live = null; this._queue = []; this._volume = 0.8; this._muted = false;
    // Background tabs throttle timers to about one tick a second: schedule further ahead there.
    this._lookahead = LOOKAHEAD;
    globalThis.document?.addEventListener('visibilitychange', () => {
      this._lookahead = document.hidden ? 2.4 : LOOKAHEAD;
      if (this.playing) this._tick();
    });
  }

  /** Must be called from a user gesture: browsers only start audio on request. */
  async unlock() {
    if (!this.ac) {
      const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Context) throw new Error('这个浏览器不支持网页声音');
      this.ac = new Context({ latencyHint: 'interactive' });
      this.mix = buildMix(this.ac, this.ac.destination);
      this.mix.out.gain.value = this._muted ? 0 : this._volume;
      this._live = this._openSession();
      if (this.song) this._applySong();
      loadPiano(this.ac);
    }
    if (this.ac.state !== 'running') await this.ac.resume();
  }

  get ready() { return Boolean(this.ac) && this.ac.state === 'running'; }
  get latency() { return this.ac ? (this.ac.outputLatency || this.ac.baseLatency || 0) : 0; }
  get tempo() { return this.song?.tempo ?? 80; }
  get total() { return this.song?.total ?? 64; }

  /** Current position in beats, as heard (output latency taken off). */
  get beat() {
    if (!this.song) return 0;
    if (!this.playing) return this._pausedBeat;
    const abs = Math.max(0, (this.ac.currentTime - this.latency - this._origin) * this.tempo / 60);
    return this.loop ? abs % this.total : Math.min(this.total, abs);
  }

  /** Point the transport at a (possibly edited) piece. Keeps playing from the same beat. */
  load(piece, ctx) {
    const wasPlaying = this.playing, oldTempo = this.tempo, oldTotal = this.total;
    let position = this._pausedBeat, ahead = 0;
    if (wasPlaying) {
      const heard = Math.max(0, (this.ac.currentTime - this.latency - this._origin) * oldTempo / 60);
      ahead = Math.max(0, this._nextAbs - heard);     // beats already handed to the audio clock
      position = heard % oldTotal;
    }
    this.song = prepare(piece, ctx);
    if (this.ac) this._applySong();
    position %= this.total;
    if (wasPlaying) {
      this._origin = this.ac.currentTime - this.latency - position * 60 / this.tempo;
      this._nextAbs = position + ahead * this.tempo / oldTempo;
    } else {
      this._pausedBeat = position;
    }
  }

  _applySong() {
    this.mix.setWorld(this.song.world, this.song.tempo);
    this.mix.setCast(this.song.cast, this.solo);
    if (Object.values(this.song.timbres).includes('keys')) loadPiano(this.ac);
  }

  _openSession() {
    const inputs = {};
    for (const role of ROLES) {
      inputs[role] = this.ac.createGain();
      inputs[role].connect(this.mix.strips[role].input);
    }
    return inputs;
  }

  _closeSession() {
    const session = this._session;
    if (!session) return;
    this._session = null;
    const now = this.ac.currentTime;
    // Fade what is sounding and drop what was scheduled ahead; room and echo tails ring on.
    for (const node of Object.values(session)) node.gain.setTargetAtTime(0, now, 0.03);
    setTimeout(() => { for (const node of Object.values(session)) node.disconnect(); }, 400);
  }

  play(fromBeat = null) {
    if (!this.song || !this.ready) return;
    if (this.playing) this._halt();
    const start = fromBeat === null ? this._pausedBeat : Math.max(0, Math.min(this.total - 0.001, fromBeat));
    this._session = this._openSession();
    this._origin = this.ac.currentTime + 0.06 - start * 60 / this.tempo;
    this._nextAbs = start;
    this.playing = true;
    this._tick();
    this._timer = setInterval(() => this._tick(), TICK_MS);
    this.onState(true);
  }

  _halt() {
    clearInterval(this._timer); this._timer = null;
    this._pausedBeat = this.beat;
    this.playing = false;
    this._closeSession();
    this._queue.length = 0;
  }

  pause() { if (this.playing) { this._halt(); this.onState(false); } }
  stop() { if (this.playing) this._halt(); this._pausedBeat = 0; this.onState(false); }
  toggle() { if (this.playing) this.pause(); else this.play(); }
  seek(beat) {
    const target = Math.max(0, Math.min(this.total - 0.001, beat));
    if (this.playing) this.play(target); else this._pausedBeat = target;
  }

  _tick() {
    if (!this.playing) return;
    const { events, tempo, total, timbres, drums } = this.song;
    const spb = 60 / tempo, now = this.ac.currentTime;
    const untilAbs = (now + this._lookahead - this._origin) / spb;
    let from = this._nextAbs;
    while (from < untilAbs) {
      const loopIndex = Math.floor(from / total + 1e-9), loopStart = loopIndex * total;
      if (!this.loop && loopIndex >= 1) break;
      const lo = from - loopStart, hi = Math.min(total, untilAbs - loopStart);
      for (const event of events) {
        if (event.beat < lo) continue;
        if (event.beat >= hi) break;
        const time = Math.max(now + 0.005, this._origin + (loopStart + event.beat) * spb + event.late);
        const role = event.role;
        fire(this.ac, this._session[role], role, timbres[role], event.note, time, event.note.d * spb, drums);
        if ((role !== 'stroke' || drums) && this._queue.length < 2000) this._queue.push({ time, role, note: event.note, mark: Boolean(event.mark) });
      }
      from = loopStart + hi;
      if (hi < total) break;
    }
    this._nextAbs = Math.max(this._nextAbs, Math.min(untilAbs, from));
    if (!this.loop && (now - this.latency - this._origin) / spb >= total) {
      clearInterval(this._timer); this._timer = null;
      this.playing = false; this._pausedBeat = 0;
      const session = this._session;   // let the last notes and the room ring out, then tidy up
      this._session = null;
      setTimeout(() => { for (const node of Object.values(session || {})) node.disconnect(); }, 9000);
      this.onState(false); this.onEnd();
    }
  }

  /** Notes that have just become audible, for the stage to draw. Call once per frame. */
  drain() {
    if (!this._queue.length) return [];
    const heard = this.ac.currentTime - this.latency, due = [];
    let keep = 0;
    for (const event of this._queue) {
      // Notes that sounded while the tab was in the background are not replayed as a burst of light.
      if (event.time <= heard) { if (event.time > heard - 0.4) due.push(event); } else this._queue[keep++] = event;
    }
    this._queue.length = keep;
    return due;
  }

  /** Play one note right now (touching the painting, auditioning an edit). */
  touch(role, note, seconds = 0.5) {
    if (!this.ready || !this.song || !this._live[role]) return;
    fire(this.ac, this._live[role], role, this.song.timbres[role], note, this.ac.currentTime + 0.004, seconds, true);
  }

  setCast(cast) { if (this.song) this.song.cast = cast; if (this.mix && this.song) this.mix.setCast(cast, this.solo); }
  setSolo(role) { this.solo = role; if (this.mix && this.song) this.mix.setCast(this.song.cast, role); }
  setVolume(value) { this._volume = Math.max(0, Math.min(1, Number(value) || 0)); this._applyVolume(); }
  setMuted(muted) { this._muted = Boolean(muted); this._applyVolume(); }
  _applyVolume() { if (this.mix) this.mix.out.gain.setTargetAtTime(this._muted ? 0 : this._volume, this.ac.currentTime, 0.02); }
  get volume() { return this._volume; }
  get muted() { return this._muted; }

  /** A stream of the master output, for recording a video with sound. */
  captureStream() {
    if (!this._capture) {
      this._capture = this.ac.createMediaStreamDestination();
      this.mix.out.connect(this._capture);
    }
    return this._capture.stream;
  }
}

/**
 * Render the piece to audio without playing it.
 * @param options {seconds?: number, loops?: number, tail?: number, sampleRate?: number}
 * @returns {{channels: Float32Array[], sampleRate: number, duration: number, musicDuration: number, pianoFallback: boolean}}
 */
export async function renderPiece(piece, ctx, { seconds = null, loops = 1, tail = 4.5, sampleRate = 44100 } = {}) {
  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Offline) throw new Error('这个浏览器不支持离线渲染声音');
  const song = prepare(piece, ctx);
  const spb = 60 / song.tempo, loopSeconds = song.total * spb;
  const musicDuration = seconds ?? loopSeconds * Math.max(1, Math.min(8, Math.round(loops)));
  const duration = seconds ?? musicDuration + tail;
  if (!(duration > 0) || duration > 600) throw new Error('这段声音太长了，请缩短后再试');
  const ac = new Offline(2, Math.ceil(duration * sampleRate), sampleRate);
  let pianoFallback = false;
  if (Object.values(song.timbres).includes('keys') && !pianoReady()) pianoFallback = !(await loadPiano(ac));
  const mix = buildMix(ac, ac.destination);
  mix.setWorld(song.world, song.tempo);
  mix.setCast(song.cast, null);
  mix.out.gain.value = 0.8;
  for (let offset = 0; offset < musicDuration - 1e-6; offset += loopSeconds) {
    for (const event of song.events) {
      const time = offset + event.beat * spb;
      if (time >= musicDuration) break;
      fire(ac, mix.strips[event.role].input, event.role, song.timbres[event.role], event.note, time + 0.03 + event.late,
        Math.min(event.note.d * spb, Math.max(0.05, duration - time)), song.drums);
    }
  }
  const buffer = await ac.startRendering();
  const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
  return { channels, sampleRate, duration, musicDuration, pianoFallback };
}
