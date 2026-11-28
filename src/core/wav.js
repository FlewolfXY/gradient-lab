/* 16-bit PCM WAV encoder. Takes plain channel arrays, so it is testable without a browser. */

const MAX_SECONDS = 600;

/**
 * @param channels Float32Array[] (1 or 2), equal length, values in −1…1
 * @returns {Uint8Array} the bytes of a .wav file
 */
export function encodeWav(channels, sampleRate, { fadeIn = 0.005, fadeOut = 0.3 } = {}) {
  const count = channels?.length, frames = channels?.[0]?.length;
  if (!(count === 1 || count === 2) || !Number.isInteger(frames) || frames < 1 || channels.some(c => c.length !== frames)
    || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000 || frames / sampleRate > MAX_SECONDS) {
    throw new Error('声音数据无效，请重试。');
  }
  const dataSize = frames * count * 2;
  const bytes = new Uint8Array(44 + dataSize), view = new DataView(bytes.buffer);
  const tag = (offset, value) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  tag(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); tag(8, 'WAVE');
  tag(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, count, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * 2, true); view.setUint16(32, count * 2, true);
  view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, dataSize, true);
  const inFrames = Math.min(frames / 2, Math.round(fadeIn * sampleRate)), outFrames = Math.min(frames / 2, Math.round(fadeOut * sampleRate));
  let offset = 44;
  for (let frame = 0; frame < frames; frame++) {
    const envelope = Math.min(1, inFrames ? frame / inFrames : 1, outFrames ? (frames - 1 - frame) / outFrames : 1);
    for (let c = 0; c < count; c++, offset += 2) {
      const raw = channels[c][frame];
      const value = Math.max(-1, Math.min(1, Number.isFinite(raw) ? raw * envelope : 0));
      view.setInt16(offset, Math.round(value * (value < 0 ? 32768 : 32767)), true);
    }
  }
  return bytes;
}
