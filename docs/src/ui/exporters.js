/* Taking the piece away: MIDI, WAV, a video of the painting performing, a postcard, a project file, a link. */
import { buildMidi } from '../core/midi.js';
import { encodeWav } from '../core/wav.js';
import { flatten, normalizePiece } from '../core/piece.js';
import { encodeShare } from '../core/share.js';
import { ROLE_INFO } from '../core/palette.js';
import { READINGS, SLOTS_PER_BAR } from '../core/field.js';
import { renderPiece } from '../audio/engine.js';
import { SOUND_WORLDS, timbreLabel } from '../audio/voices.js';
import { tempoWord } from './explain.js';

export const PROJECT_FORMAT = 'gradient-lab-project';
const GM_PROGRAM = { keys: 0, epiano: 4, celesta: 8, bell: 9, marimba: 12, kalimba: 108, pluck: 24, harp: 46, flute: 78, pad: 89, air: 91, organ: 20, sawpad: 90, pulse: 80, sub: 38, pbass: 32, sqbass: 38 };
const SERIF = '"Songti SC", "Noto Serif CJK SC", "Noto Serif SC", "Source Han Serif SC", "STSong", serif';
const SANS = '-apple-system, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif';

export const safeName = text => String(text || '小曲').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || '小曲';

export function download(data, filename, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return blob;
}

/** One MIDI track per voice, named the way the band panel names them. `only` exports a single voice. */
export function midiBytes(piece, ctx, timbres, only = null) {
  const tracks = flatten(piece, ctx), list = [];
  for (const player of piece.cast) {
    if (only && only !== player.role) continue;
    const notes = tracks[player.role] || [];
    if (!notes.length) continue;
    const stroke = player.role === 'stroke';
    const job = stroke ? '笔触 · 节奏' : `${ROLE_INFO[player.role].label} · ${ROLE_INFO[player.role].job}`;
    list.push({ name: `${player.name}（${job}）`, notes, drums: stroke, program: GM_PROGRAM[timbres[player.role]] ?? 0 });
  }
  const marks = tracks.marks || [];
  if (marks.length && (!only || only === 'marks')) list.push({ name: '我的笔迹', notes: marks, program: 10 });
  if (!list.length) throw new Error('这里还没有可以导出的音符');
  return buildMidi(list, ctx.plan.tempo);
}

export async function wavBlob(piece, ctx, options) {
  const audio = await renderPiece(piece, ctx, options);
  return { blob: new Blob([encodeWav(audio.channels, audio.sampleRate, { fadeOut: options.seconds ? 1.2 : 0.4 })], { type: 'audio/wav' }), ...audio };
}

export function shareUrl(piece, galleryTitle) {
  const hash = encodeShare(piece, galleryTitle);
  return hash ? `${location.origin}${location.pathname}#${hash}` : null;
}

// ---------- project files ----------

export function projectBlob(piece, imageDataUrl) {
  return new Blob([JSON.stringify({ format: PROJECT_FORMAT, version: 1, exportedAt: new Date().toISOString(), piece, image: piece.image.kind === 'upload' ? imageDataUrl : null })], { type: 'application/json' });
}

const IMAGE_URL = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
/** Read and validate a project file. Returns {piece, image}. */
export async function readProject(file) {
  if (!file || file.size > 24 * 1024 * 1024) throw new Error('这个文件太大了，不像是 Gradient Lab 的工程文件');
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error('这个文件读不出来，它可能不是工程文件'); }
  if (!data || data.format !== PROJECT_FORMAT) throw new Error('这不是 Gradient Lab 的工程文件');
  const piece = normalizePiece(data.piece);
  let image = null;
  if (piece.image.kind === 'upload') {
    if (typeof data.image !== 'string' || data.image.length > 16e6 || !IMAGE_URL.test(data.image)) throw new Error('工程文件里的画损坏了，无法打开');
    image = data.image;
  }
  return { piece, image };
}

// ---------- drawing helpers shared by the postcard and the video ----------

function pigmentStrip(c, ctx, x, y, w, h) {
  const { stats, palette } = ctx, K = stats.K, slotW = w / stats.slots;
  for (let s = 0; s < stats.slots; s++) {
    let top = y;
    for (let k = 0; k < K; k++) {
      const share = stats.share[s * K + k];
      if (share < 0.004) continue;
      c.fillStyle = `rgb(${palette.clusters[k].rgb.join(',')})`;
      c.fillRect(x + s * slotW, top, slotW + 0.7, share * h + 0.5);
      top += share * h;
    }
  }
  c.fillStyle = 'rgba(0,0,0,0.28)';
  for (let b = 1; b < stats.slots / SLOTS_PER_BAR; b++) c.fillRect(Math.round(x + b * SLOTS_PER_BAR * slotW), y, 1, h);
}

function fitText(c, text, maxWidth) {
  let out = String(text);
  while (c.measureText(out).width > maxWidth && out.length > 1) out = out.slice(0, -2) + '…';
  return out;
}

function ambient(c, element, W, H) {
  const small = document.createElement('canvas');
  small.width = 24; small.height = 24;
  small.getContext('2d').drawImage(element, 0, 0, 24, 24);
  c.fillStyle = '#0b0c10'; c.fillRect(0, 0, W, H);
  c.save();
  c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'; c.globalAlpha = 0.5;
  c.drawImage(small, -W * 0.15, -H * 0.15, W * 1.3, H * 1.3);
  c.restore();
  const shade = c.createRadialGradient(W / 2, H * 0.42, W * 0.2, W / 2, H * 0.5, Math.max(W, H) * 0.75);
  shade.addColorStop(0, 'rgba(8,9,12,0.25)'); shade.addColorStop(1, 'rgba(6,7,10,0.9)');
  c.fillStyle = shade; c.fillRect(0, 0, W, H);
}

function describe(piece, ctx) {
  return `${ctx.plan.key}  ·  ${ctx.plan.tempo} BPM ${tempoWord(ctx.plan.tempo)}  ·  ${READINGS[piece.reading.type].name}${piece.reading.reverse ? '（倒读）' : ''}  ·  ${SOUND_WORLDS[piece.world].name}`;
}

/** A still keepsake: the painting, its band, and the pigment strip that is this piece's fingerprint. */
export function postcardBlob({ piece, ctx, element, timbres }) {
  const W = 1200, margin = 72, pictureW = W - margin * 2;
  const aspect = element.naturalWidth / element.naturalHeight;
  const pictureH = Math.round(Math.min(1300, pictureW / aspect)), drawW = Math.min(pictureW, pictureH * aspect);
  const players = piece.cast.filter(p => p.role !== 'stroke');
  const H = margin + 40 + pictureH + 56 + 70 + 44 + 40 + Math.ceil(players.length / 3) * 54 + 96;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const c = canvas.getContext('2d');
  ambient(c, element, W, H);
  c.textBaseline = 'alphabetic';
  c.fillStyle = 'rgba(236,231,220,0.55)'; c.font = `500 19px ${SANS}`;
  c.fillText('GRADIENT LAB', margin, margin + 6);
  c.textAlign = 'right'; c.fillText('听见一幅画', W - margin, margin + 6); c.textAlign = 'left';
  const px = (W - drawW) / 2, py = margin + 40;
  c.save();
  c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 60; c.shadowOffsetY = 24;
  c.fillStyle = '#000'; c.fillRect(px, py, drawW, pictureH);
  c.restore();
  c.drawImage(element, px, py, drawW, pictureH);
  for (const mark of piece.marks) {
    const player = piece.cast.find(p => p.role === mark.role);
    c.fillStyle = `rgb(${(player?.rgb || [255, 255, 255]).map(v => Math.round(v + (255 - v) * 0.45)).join(',')})`;
    c.strokeStyle = 'rgba(0,0,0,0.4)'; c.lineWidth = 1.5;
    c.beginPath(); c.arc(px + mark.x * drawW, py + mark.y * pictureH, 6, 0, Math.PI * 2); c.fill(); c.stroke();
  }
  let y = py + pictureH + 56;
  pigmentStrip(c, ctx, margin, y - 34, pictureW, 22);
  y += 44;
  c.fillStyle = '#ece7dc'; c.font = `44px ${SERIF}`;
  c.fillText(fitText(c, `《${piece.title}》`, pictureW), margin - 12, y);
  y += 44;
  c.fillStyle = 'rgba(236,231,220,0.66)'; c.font = `22px ${SANS}`;
  c.fillText(fitText(c, describe(piece, ctx), pictureW), margin, y);
  y += 50;
  players.forEach((player, k) => {
    const col = k % 3, row = Math.floor(k / 3), x = margin + col * (pictureW / 3), cy = y + row * 54;
    c.fillStyle = `rgb(${player.rgb.join(',')})`;
    c.beginPath(); c.arc(x + 13, cy - 8, 13, 0, Math.PI * 2); c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.3)'; c.lineWidth = 1.5; c.stroke();
    c.fillStyle = '#ece7dc'; c.font = `25px ${SERIF}`;
    c.fillText(player.name, x + 38, cy);
    c.fillStyle = 'rgba(236,231,220,0.5)'; c.font = `17px ${SANS}`;
    c.fillText(`${ROLE_INFO[player.role].job} · ${timbreLabel(timbres[player.role])}`, x + 38 + c.measureText(player.name).width * 1.5 + 12, cy - 1);
  });
  c.fillStyle = 'rgba(236,231,220,0.42)'; c.font = `18px ${SANS}`;
  c.fillText('我把一幅画，读成了一段声音。颜色是乐手，读画的路是时间。', margin, H - 54);
  return new Promise((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('明信片没有生成，请再试一次'))), 'image/png'));
}

// ---------- video: the painting performing its piece, with sound ----------

export function videoSupport() {
  if (!globalThis.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return null;
  // H.264 + AAC in MP4 plays everywhere; otherwise an honest WebM. Plain 'video/mp4' last: some browsers fill it with VP9/Opus.
  for (const type of ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']) {
    if (MediaRecorder.isTypeSupported(type)) return { type, extension: type.startsWith('video/mp4') ? 'mp4' : 'webm' };
  }
  return null;
}

/**
 * The picture a video is made of: the room, the live painting with its light, title, pigment strip, progress.
 * `paint(progress)` must be called right after the stage has rendered a frame.
 */
export function videoComposer(api) {
  const { stage } = api, { piece, ctx, element } = api.state;
  const aspect = stage.aspect, W = 1080, side = 64;
  const pictureW = W - side * 2, pictureH = Math.round(Math.min(1340, pictureW / aspect)), drawW = Math.min(pictureW, pictureH * aspect);
  const H = Math.ceil((side + pictureH + 190) / 2) * 2;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const c = canvas.getContext('2d');
  const still = document.createElement('canvas');
  still.width = W; still.height = H;
  const sc = still.getContext('2d');
  ambient(sc, element, W, H);
  const px = (W - drawW) / 2, py = side;
  sc.save(); sc.shadowColor = 'rgba(0,0,0,0.6)'; sc.shadowBlur = 50; sc.shadowOffsetY = 20; sc.fillStyle = '#000'; sc.fillRect(px, py, drawW, pictureH); sc.restore();
  sc.textBaseline = 'alphabetic';
  sc.fillStyle = '#ece7dc'; sc.font = `40px ${SERIF}`;
  sc.fillText(fitText(sc, `《${piece.title}》`, pictureW), side - 10, py + pictureH + 92);
  sc.fillStyle = 'rgba(236,231,220,0.62)'; sc.font = `21px ${SANS}`;
  sc.fillText(fitText(sc, describe(piece, ctx), pictureW - 170), side, py + pictureH + 132);
  sc.textAlign = 'right'; sc.fillStyle = 'rgba(236,231,220,0.4)'; sc.font = `500 17px ${SANS}`;
  sc.fillText('GRADIENT LAB', W - side, py + pictureH + 132);
  pigmentStrip(sc, ctx, side, py + pictureH + 22, pictureW, 16);
  const paint = progress => {
    c.drawImage(still, 0, 0);
    // The live stage, glow included: copy the painting plus a margin for light that spills past the frame.
    const r = stage.rect, d = stage.dpr, spill = 0.1;
    const sx = (r.x - r.w * spill) * d, sy = (r.y - r.h * spill) * d, sw = r.w * (1 + spill * 2) * d, sh = r.h * (1 + spill * 2) * d;
    c.drawImage(stage.canvas, sx, sy, sw, sh, px - drawW * spill, py - pictureH * spill, drawW * (1 + spill * 2), pictureH * (1 + spill * 2));
    c.fillStyle = 'rgba(255,250,235,0.95)';
    c.fillRect(side + Math.min(1, Math.max(0, progress)) * pictureW - 1, py + pictureH + 18, 2, 24);
  };
  return { canvas, paint };
}

/**
 * Records one pass of the piece in real time from the live stage.
 * @param api the app (state, engine, stage)  @param hooks {onProgress(0–1), signal: AbortSignal}
 */
export async function recordVideo(api, { onProgress = () => {}, signal = null } = {}) {
  const support = videoSupport();
  if (!support) throw new Error('这个浏览器不能录制视频，可以改用声音或明信片');
  const { engine } = api;
  await engine.unlock();
  const { canvas, paint: compose } = videoComposer(api);
  const total = engine.total;
  const paint = () => compose(engine.beat / total);

  const stream = canvas.captureStream(30);
  for (const track of engine.captureStream().getAudioTracks()) stream.addTrack(track);
  const recorder = new MediaRecorder(stream, { mimeType: support.type, videoBitsPerSecond: 6_000_000, audioBitsPerSecond: 192_000 });
  const chunks = [];
  recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
  const stopped = new Promise(resolve => { recorder.onstop = resolve; });

  const wasLoop = engine.loop, previousEnd = engine.onEnd;
  let failure = null;
  const seconds = total * 60 / engine.tempo, tail = 3.2, began = performance.now();
  try {
    engine.stop();
    engine.loop = false;
    // Painted from the app's own frame loop, right after the stage has drawn, so every video frame is complete.
    api.setFrameHook(() => { paint(); onProgress(Math.min(1, (performance.now() - began) / 1000 / (seconds + tail + 0.4))); });
    recorder.start(500);
    const ended = new Promise((resolve, reject) => {
      engine.onEnd = resolve;
      signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true });
    });
    await new Promise(resolve => setTimeout(resolve, 400));        // a breath of the still painting first
    engine.play(0);
    await ended;
    await new Promise(resolve => setTimeout(resolve, tail * 1000));
  } catch (error) { failure = error; } finally {
    api.setFrameHook(null);
    engine.loop = wasLoop; engine.onEnd = previousEnd;
    if (failure) engine.stop();
    if (recorder.state !== 'inactive') recorder.stop();
    await stopped;
    stream.getVideoTracks().forEach(track => track.stop());
  }
  if (failure) throw failure;
  const blob = new Blob(chunks, { type: support.type.split(';')[0] });
  if (blob.size < 20000) throw new Error('视频没有录下来，请再试一次');
  return { blob, extension: support.extension, seconds: seconds + tail };
}
