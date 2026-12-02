/* Minimal Standard MIDI File (format 1) writer. Events: {beat, d, p, v} in quarter-note beats. */

const TICKS = 480;
const MAX_TICK = 0x0fffffff;
const DRUM_CHANNEL = 9;
const PITCHED_CHANNELS = Array.from({ length: 16 }, (_, i) => i).filter(i => i !== DRUM_CHANNEL);

function vlq(n) {
  const bytes = [n & 0x7f];
  n >>= 7;
  while (n > 0) { bytes.unshift((n & 0x7f) | 0x80); n >>= 7; }
  return bytes;
}
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = n => [(n >> 8) & 255, n & 255];
const text = s => Array.from(new TextEncoder().encode(s));

function trackBytes({ name, notes, program = null, drums = false }, bpm, channel) {
  const out = [];
  const title = text(String(name));
  out.push(0x00, 0xff, 0x03, ...vlq(title.length), ...title);
  const usPerBeat = Math.round(60000000 / bpm);
  out.push(0x00, 0xff, 0x51, 0x03, (usPerBeat >> 16) & 255, (usPerBeat >> 8) & 255, usPerBeat & 255);
  out.push(0x00, 0xff, 0x58, 0x04, 4, 2, 24, 8);
  if (!drums && Number.isInteger(program)) out.push(0x00, 0xc0 | channel, program & 127);
  const messages = [];
  for (const note of notes || []) {
    if (!note || ![note.beat, note.d, note.p, note.v].every(Number.isFinite) || note.d <= 0) continue;
    const on = Math.max(0, Math.round(note.beat * TICKS));
    // Even the shortest note keeps one tick, so no off/on pair collapses into a stuck note.
    const off = Math.max(on + 1, Math.round((Math.max(0, note.beat) + note.d) * TICKS));
    if (off > MAX_TICK) continue;
    const pitch = Math.max(0, Math.min(127, Math.round(note.p)));
    messages.push([on, 1, pitch, Math.max(1, Math.min(127, Math.round(note.v)))], [off, 0, pitch, 0]);
  }
  messages.sort((a, b) => a[0] - b[0] || a[1] - b[1]);   // at the same tick: off before on
  let now = 0;
  for (const [tick, on, pitch, velocity] of messages) {
    out.push(...vlq(tick - now)); now = tick;
    out.push((on ? 0x90 : 0x80) | channel, pitch & 127, velocity & 127);
  }
  out.push(0x00, 0xff, 0x2f, 0x00);
  return new Uint8Array([...text('MTrk'), ...u32(out.length), ...out]);
}

/**
 * @param tracks [{name, notes, program?, drums?}] — drums go to channel 10, everything else gets its own channel.
 * @returns {Uint8Array} the bytes of a .mid file
 */
export function buildMidi(tracks, bpm) {
  if (!Array.isArray(tracks) || tracks.length < 1 || tracks.filter(t => !t.drums).length > PITCHED_CHANNELS.length) {
    throw new RangeError('MIDI 导出需要 1–15 个有音高的声部');
  }
  const tempo = Number.isFinite(bpm) && bpm > 0 ? Math.max(20, Math.min(300, bpm)) : 80;
  let next = 0;
  const body = tracks.map(track => trackBytes(track, tempo, track.drums ? DRUM_CHANNEL : PITCHED_CHANNELS[next++]));
  const header = new Uint8Array([...text('MThd'), ...u32(6), ...u16(1), ...u16(tracks.length), ...u16(TICKS)]);
  const bytes = new Uint8Array(header.length + body.reduce((sum, b) => sum + b.length, 0));
  bytes.set(header, 0);
  let offset = header.length;
  for (const chunk of body) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}
