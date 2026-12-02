/* Gradient Lab — the controller: one painting on the stage, one piece in your hands. */
import { Stage } from '../stage/stage.js';
import { Engine } from '../audio/engine.js';
import { resolveTimbres } from '../audio/voices.js';
import { loadImageElement, analyzeElement, shrinkToDataUrl, thumbnailDataUrl } from './images.js';
import { extractPalette } from '../core/palette.js';
import { READINGS, arrivalAt } from '../core/field.js';
import { chordChoices, pitchName, FUNCTION_INFO } from '../core/harmony.js';
import { rgbToLab, rgbToHsv, hsvToRgb } from '../core/color.js';
import {
  createPiece, openPiece, changeReading, rerollBars, setBarLock, tweakBars, setNotes, resetBars, setCast, addMark, markNotes,
} from '../core/piece.js';
import { decodeShare, applyShare } from '../core/share.js';
import { Ribbon } from './ribbon.js';
import { renderBand, hitDot } from './band.js';
import { explainBar, tempoWord, formatTime, escapeHtml } from './explain.js';
import { openGallery, openShelf, openTake, openNotes } from './panels.js';
import { videoComposer } from './exporters.js';
import * as db from '../store/db.js';

export const GALLERY = [
  { id: 'prism', title: '棱镜', by: 'Flewolf · 2025', file: 'assets/paintings/prism.jpg' },
  { id: 'mist', title: '蓝雾', by: 'Flewolf · 2026', file: 'assets/paintings/mist.jpg' },
  { id: 'garden', title: '花园', by: 'Flewolf · 2024', file: 'assets/paintings/garden.jpg' },
  { id: 'live', title: 'LIVE', by: 'Flewolf · 2024', file: 'assets/paintings/live.jpg' },
];

const $ = id => document.getElementById(id);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const stage = new Stage($('glCanvas'), $('frame'), { reducedMotion });
const engine = new Engine();

/** Everything about the present moment. `piece` + `ctx` are replaced, never mutated. */
const S = {
  image: null, element: null, src: '', palette: null, piece: null, ctx: null, field: null,
  past: [], future: [], coalesce: null,
  sel: null, activeRole: 'lead', picked: null, hoverBar: null, focusRole: null, focusUntil: 0,
  tool: 'listen', paintVoice: 'auto', mode: null, fresh: true, played: false, zoom: false, solo: null,
  loadToken: 0, lastBeat: 0, lastBar: -1, stroke: 0, pointer: null, saveTimer: null, busy: false,
};

// ---------- small helpers ----------

let toastTimer = null;
export function toast(message, { error = false, action = null, ms = 3400 } = {}) {
  const el = $('toast');
  el.textContent = message;
  el.classList.toggle('err', error);
  if (action) {
    const button = document.createElement('button');
    button.textContent = action.label;
    button.addEventListener('click', () => { action.run(); el.classList.remove('on'); });
    el.appendChild(button);
  }
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), ms);
}

const popover = $('popover');
/** A small floating panel next to `anchor`; `build(panel)` fills it. Passing null closes it. */
export function showPopover(anchor, build) {
  popover.hidden = true; popover.replaceChildren();
  if (!anchor || !build) return;
  build(popover);
  popover.hidden = false;
  const a = anchor.getBoundingClientRect(), p = popover.getBoundingClientRect();
  const left = Math.max(10, Math.min(window.innerWidth - p.width - 10, a.left + a.width / 2 - p.width / 2));
  const above = a.top - p.height - 8, below = a.bottom + 8;
  popover.style.left = `${left}px`;
  popover.style.top = `${above > 10 ? above : Math.min(window.innerHeight - p.height - 10, below)}px`;
  popover.anchor = anchor;
}
document.addEventListener('pointerdown', event => {
  if (!popover.hidden && !popover.contains(event.target) && !popover.anchor?.contains(event.target)) showPopover(null);
}, true);

/** The interface borrows its accent from the painting. */
function tintFrom(palette) {
  const vivid = [...palette.clusters].sort((a, b) => b.chroma * Math.sqrt(b.share + 0.02) - a.chroma * Math.sqrt(a.share + 0.02))[0];
  const light = [...palette.clusters].sort((a, b) => b.lab[0] - a.lab[0])[0];
  const [h, s] = rgbToHsv(...vivid.rgb);
  const tint = hsvToRgb(h, Math.max(0.28, Math.min(0.62, s)), 0.96);
  const [gh, gs] = rgbToHsv(...light.rgb);
  const glow = hsvToRgb(gh, Math.min(0.5, gs + 0.1), 1);
  const root = document.documentElement.style;
  root.setProperty('--tint', `rgb(${tint.join(',')})`);
  root.setProperty('--tint-ink', `rgb(${hsvToRgb(h, 0.5, 0.12).join(',')})`);
  root.setProperty('--glow', `rgb(${glow.join(',')})`);
}

function backdropFrom(element) {
  const small = document.createElement('canvas');
  small.width = 48; small.height = Math.max(8, Math.round(48 / stage.aspect));
  small.getContext('2d').drawImage(element, 0, 0, small.width, small.height);
  const el = $('backdrop');
  el.style.backgroundImage = `url(${small.toDataURL('image/jpeg', 0.7)})`;
  el.classList.add('on');
}

const timbresNow = () => resolveTimbres(S.piece.cast, S.piece.world, player => rgbToLab(...player.rgb));
const totalBeats = () => S.piece.bars.length * 4;
const selBars = () => (S.sel ? Array.from({ length: S.sel.b - S.sel.a + 1 }, (_, k) => S.sel.a + k) : []);
const currentTitle = () => S.piece?.title || '';

// ---------- never lose work ----------

/** Has anything been done to this piece that a fresh reading would not give back? */
function touched(piece) {
  return piece.marks.length > 0 || piece.bars.some(bar => bar.lock || bar.density || bar.dyn !== 1 || bar.chord)
    || Object.values(piece.hand).some(flags => flags.some(Boolean)) || Object.values(piece.vary).some(values => values.some(Boolean))
    || piece.cast.some(player => player.mute || player.volume !== 1 || player.timbre) || piece.reading.type === 'path';
}

/**
 * Before another painting takes the stage: if the outgoing piece carries work that is not on the shelf,
 * keep a copy there automatically. Returns the title that was kept, or null.
 */
async function keepOutgoing() {
  if (!S.piece || S.piece === S.clean || !(S.past.length || touched(S.piece))) return null;
  try {
    await db.keepAutomatically({ piece: S.piece, image: S.piece.image.kind === 'upload' ? S.src : null, thumb: thumbnailDataUrl(S.element) });
    S.clean = S.piece;                       // one copy is enough if the new painting then fails to open
    return S.piece.title;
  } catch { return null; }
}

// ---------- opening a painting ----------

/**
 * @param options {src, imageRef, title, stored?: piece JSON, share?: decoded link}
 */
async function openPainting({ src, imageRef, title, stored = null, share = null, quiet = false, onShelf = false }) {
  const token = ++S.loadToken;
  engine.stop();
  const kept = await keepOutgoing();
  if (token !== S.loadToken) return false;
  $('playBtn').disabled = true;
  $('frame').classList.remove('ready');
  // If the new picture cannot be opened, whatever was on the stage stays there, usable.
  const giveUp = message => {
    if (token !== S.loadToken) return false;
    if (S.piece) { $('frame').classList.add('ready'); $('playBtn').disabled = false; }
    toast(message, { error: true });
    return false;
  };
  let element;
  try { element = await loadImageElement(src); } catch (error) { return giveUp(error.message); }
  if (token !== S.loadToken) return false;
  let image, palette, made;
  try {
    image = analyzeElement(element);
    palette = extractPalette(image);
    if (stored) made = openPiece(stored, image, palette);
    else {
      made = createPiece(image, { imageRef, title, reading: share?.reading || { type: 'ripple' }, music: share?.music || {}, world: share?.world, lead: share?.lead }, palette);
      if (share) made = applyShare(made.piece, made.ctx, share);
    }
  } catch (error) {
    return giveUp(`没能读懂这张图：${error.message}`);
  }
  Object.assign(S, {
    image, element, src, palette, piece: made.piece, ctx: made.ctx, past: [], future: [], coalesce: null,
    sel: null, picked: null, hoverBar: null, focusRole: null, mode: null, activeRole: 'lead',
    fresh: !stored && !share, played: false, solo: null, lastBar: -1, lastBeat: 0, rolePicked: false,
    clean: (!stored && !share) || onShelf ? made.piece : null,      // "clean" = nothing here that the shelf does not already have
  });
  engine.setSolo(null);
  ribbon.note = null;
  stage.setPainting(element, image, palette);
  tintFrom(palette); backdropFrom(element);
  setTool('listen');
  refresh();
  $('frame').classList.add('ready');
  $('playBtn').disabled = false;
  $('tools').hidden = true;
  // The stage is where the keyboard belongs after a painting opens: space plays it.
  if (!document.querySelector('dialog[open]')) $('frame').focus({ preventScroll: true });
  showInvite();
  saveSoon();
  if (!quiet) announce();
  if (kept) toast(`刚才那首《${kept}》有你的改动，已替你留在小曲集里。`, { ms: 5200 });
  return { kept };
}

function announce() {
  const names = S.piece.cast.filter(p => p.role !== 'stroke').map(p => p.name);
  setCaptionLine(`这幅画里住着 <b>${names.length}</b> 种颜色：${S.piece.cast.filter(p => p.role !== 'stroke').map(p => `<i style="--c:rgb(${p.rgb.join(',')})"></i>${escapeHtml(p.name)}`).join('　')}。`);
}

export function openGalleryPainting(id, extra = {}) {
  const entry = GALLERY.find(p => p.id === id) || GALLERY[0];
  return openPainting({ src: entry.file, imageRef: { kind: 'gallery', id: entry.id }, title: entry.title, ...extra });
}

export async function openFile(file) {
  if (!file) return;
  if (!/^image\/(jpeg|png|webp|gif|avif|bmp)$/.test(file.type)) { toast('请选择 JPG、PNG、WebP、GIF、AVIF 或 BMP 图片', { error: true }); return; }
  if (file.size > 30 * 1024 * 1024) { toast('这张图超过 30 MB，请先缩小一点', { error: true }); return; }
  const url = URL.createObjectURL(file);
  try {
    const original = await loadImageElement(url);
    if (original.naturalWidth * original.naturalHeight > 60e6) throw new Error('这张图尺寸太大，请缩小到 6000 万像素以内');
    // Freeze the upload into a bounded copy first: the piece is read from, saved with and reopened on these exact pixels.
    const dataUrl = shrinkToDataUrl(original);
    const title = (file.name.replace(/\.[^.]+$/, '') || '我的画').slice(0, 120);
    history.replaceState(null, '', location.pathname + location.search);
    const opened = await openPainting({ src: dataUrl, imageRef: { kind: 'upload', name: title }, title });
    if (opened && !opened.kept) toast('这张画只在你的设备上读，不会上传。');
  } catch (error) { toast(error.message, { error: true }); } finally { URL.revokeObjectURL(url); }
}

/** Open the saved session, a shelf entry or a project file: {piece, image: dataUrl|null}. */
export async function openStored(entry, { onShelf = false } = {}) {
  const piece = entry.piece;
  if (piece.image?.kind === 'upload') {
    if (!entry.image) { toast('这份小曲缺少它的画，无法打开', { error: true }); return false; }
    return openPainting({ src: entry.image, imageRef: piece.image, title: piece.title, stored: piece, onShelf });
  }
  const gallery = GALLERY.find(p => p.id === piece.image?.id);
  if (!gallery) { toast('这份小曲用的画不在画廊里了', { error: true }); return false; }
  return openPainting({ src: gallery.file, imageRef: piece.image, title: piece.title, stored: piece, onShelf });
}

// ---------- changing the piece ----------

/** Adopt a new version of the piece. `key` merges a continuous gesture (a drag, a slider) into one undo step. */
function commit(piece, ctx = S.ctx, key = null) {
  if (!(key && key === S.coalesce)) {
    S.past.push({ piece: S.piece, ctx: S.ctx });
    if (S.past.length > 80) S.past.shift();
  }
  S.coalesce = key; S.future = [];
  S.piece = piece; S.ctx = ctx; S.fresh = false;
  refresh();
  saveSoon();
}

function undo() {
  const step = S.past.pop();
  if (!step) return;
  S.future.push({ piece: S.piece, ctx: S.ctx });
  S.piece = step.piece; S.ctx = step.ctx; S.coalesce = null;
  clampSelection(); refresh(); saveSoon();
}
function redo() {
  const step = S.future.pop();
  if (!step) return;
  S.past.push({ piece: S.piece, ctx: S.ctx });
  S.piece = step.piece; S.ctx = step.ctx; S.coalesce = null;
  clampSelection(); refresh(); saveSoon();
}
function clampSelection() {
  const bars = S.piece.bars.length;
  if (S.sel && S.sel.b >= bars) S.sel = null;
  S.picked = null; ribbon.note = null;
}

function refresh() {
  if (S.field !== S.ctx.field) { S.field = S.ctx.field; stage.setField(S.ctx.field, S.piece.bars.length); }
  engine.load(S.piece, S.ctx);
  ribbon.setPiece(S.piece, S.ctx);
  ribbon.setView({ sel: S.sel, activeRole: S.activeRole, zoom: S.zoom });
  drawBand(); drawCaption(); drawTransport(); drawBarActions(); drawOverlays();
}

function saveSoon() {
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(() => {
    db.setSession({ piece: S.piece, image: S.piece.image.kind === 'upload' ? S.src : null, at: Date.now() }).catch(() => {});
  }, 500);
}

function setReading(reading, music) {
  let made;
  try { made = changeReading(S.piece, S.image, S.palette, { reading, music }); } catch (error) { toast(error.message, { error: true }); return; }
  if (made.piece.bars.length !== S.piece.bars.length) { S.sel = null; S.picked = null; }
  commit(made.piece, made.ctx);
}

// ---------- views ----------

function drawBand() {
  renderBand($('band'), { piece: S.piece, timbres: timbresNow(), solo: S.solo, activeRole: S.rolePicked ? S.activeRole : null }, {
    world: id => { if (id !== S.piece.world) commit({ ...S.piece, world: id, updatedAt: Date.now() }); },
    mute: role => commit(setCast(S.piece, role, { mute: !S.piece.cast.find(p => p.role === role).mute })),
    solo: role => { S.solo = S.solo === role ? null : role; engine.setSolo(S.solo); drawBand(); },
    volume: (role, value, done) => {
      if (done) commit(setCast(S.piece, role, { volume: value }), S.ctx, `volume-${role}`);
      else engine.setCast(setCast(S.piece, role, { volume: value }).cast);
    },
    timbre: (role, id) => {
      commit(setCast(S.piece, role, { timbre: id }));
      const lead = S.piece.parts[role]?.find(notes => notes.length)?.[0];
      if (lead) unlock().then(() => engine.touch(role, lead, 0.6));
    },
    lead: role => {
      // Put another colour in the lead (null hands the choice back to the painting).
      const player = S.piece.cast.find(p => p.role === role);
      let made;
      try { made = changeReading(S.piece, S.image, S.palette, { lead: role === null ? null : S.ctx.plan.roleCluster[role] }); } catch (error) { toast(error.message, { error: true }); return; }
      S.picked = null;
      commit(made.piece, made.ctx);
      toast(role === null ? '主角交还给画来决定。' : `现在由「${player.name}」唱主旋律，其余的颜色重新分了工。留住和亲手改过的小节没有动。`, { ms: 5200 });
    },
    focus: role => { S.focusRole = role; S.focusUntil = 0; },
    pick: role => {
      S.activeRole = role; S.rolePicked = true; S.focusRole = role; S.focusUntil = performance.now() + 2200;
      ribbon.setView({ activeRole: role });
      document.querySelectorAll('.player').forEach(row => row.classList.toggle('focus', row.dataset.role === role));
    },
    popover: showPopover,
  });
}

function setCaptionLine(html) { $('capLine').innerHTML = html; }
function drawCaption() {
  const plan = S.ctx.plan;
  $('capTitle').textContent = `《${S.piece.title}》`;
  $('capKey').textContent = `${plan.key} · ${plan.tempo} BPM · ${tempoWord(plan.tempo)}`;
  if (S.lastBar >= 0 && (engine.playing || engine.beat > 0)) setCaptionLine(explainBar(plan, S.piece, Math.min(S.lastBar, plan.bars - 1)));
}

function drawTransport() {
  const reading = S.piece.reading, box = $('readings');
  box.replaceChildren();
  for (const [type, info] of Object.entries(READINGS)) {
    const button = document.createElement('button');
    button.className = 'reading' + (reading.type === type ? ' active' : '');
    button.textContent = info.name;
    button.title = type === 'ripple' ? '从一个点荡开；再点一次可以重选起点' : type === 'path' ? '在画上画一条线，音乐沿着它走' : info.hint;
    button.setAttribute('aria-pressed', String(reading.type === type));
    button.addEventListener('click', () => chooseReading(type));
    box.appendChild(button);
  }
  const flip = document.createElement('button');
  flip.className = 'reading flip' + (reading.reverse ? ' active' : '');
  flip.textContent = '⇄';
  flip.title = '倒着读';
  flip.setAttribute('aria-label', '倒着读'); flip.setAttribute('aria-pressed', String(reading.reverse));
  flip.addEventListener('click', () => setReading({ reverse: !reading.reverse }));
  box.appendChild(flip);
  $('tuneLabel').textContent = `${S.ctx.plan.key} · ${S.ctx.plan.tempo}`;
  $('undoBtn').disabled = !S.past.length; $('redoBtn').disabled = !S.future.length;
  $('zoomBtn').setAttribute('aria-pressed', String(S.zoom));
}

function chooseReading(type) {
  cancelMode();
  if (type === 'ripple') {
    if (S.piece.reading.type === 'ripple') beginMode('origin');
    else { setReading({ type: 'ripple' }); toast('从最亮的地方荡开。再点一次「涟漪」可以自己选起点。'); }
  } else if (type === 'path') beginMode('path');
  else if (S.piece.reading.type !== type) {
    setReading({ type });
    toast(`${READINGS[type].name}：${READINGS[type].hint}。换了读画的路，没留住的小节按新的路重新读了一遍。`);
  }
}

function beginMode(mode) {
  S.mode = mode;
  $('frame').classList.add('picking');
  const hint = $('frameHint');
  hint.textContent = mode === 'origin' ? '点画面，选音乐荡开的起点' : '在画上画一条线，音乐会沿着它走';
  hint.hidden = false;
  $('invite').hidden = true;
}
function cancelMode() {
  S.mode = null; S.pointer = null;
  $('frame').classList.remove('picking');
  $('frameHint').hidden = true;
  drawOverlays();
}

/** Reading-path decorations on the painting: the ripple origin, the drawn line, your marks. */
function drawOverlays() {
  const reading = S.piece.reading, dotEl = $('originDot');
  dotEl.hidden = !(reading.type === 'ripple' && reading.focus && (S.played || !S.fresh));
  if (reading.focus) { dotEl.style.left = `${reading.focus[0] * 100}%`; dotEl.style.top = `${reading.focus[1] * 100}%`; }
  drawPath(reading.type === 'path' ? reading.path : null);
  const layer = $('marks');
  layer.replaceChildren();
  S.piece.marks.forEach(mark => {
    const el = document.createElement('i');
    const player = S.piece.cast.find(p => p.role === mark.role);
    el.style.cssText = `left:${mark.x * 100}%;top:${mark.y * 100}%;--c:rgb(${(player?.rgb || [255, 255, 255]).map(c => Math.round(c + (255 - c) * 0.45)).join(',')})`;
    layer.appendChild(el);
  });
  $('markUndo').hidden = $('markClear').hidden = S.tool !== 'paint' || !S.piece.marks.length;
}
function drawPath(points) {
  const svg = $('pathInk'), box = $('frame').getBoundingClientRect();
  svg.setAttribute('viewBox', `0 0 ${Math.max(1, box.width)} ${Math.max(1, box.height)}`);
  $('pathLine').setAttribute('points', (points || []).map(([x, y]) => `${(x * box.width).toFixed(1)},${(y * box.height).toFixed(1)}`).join(' '));
}

function showInvite() {
  const invite = $('invite'), focus = S.piece.reading.focus || [0.5, 0.5];
  invite.style.setProperty('--ix', `${Math.max(18, Math.min(82, focus[0] * 100))}%`);
  invite.style.setProperty('--iy', `${Math.max(14, Math.min(80, focus[1] * 100))}%`);
  invite.hidden = S.played;
}

function drawBarActions() {
  const box = $('barActions');
  box.replaceChildren();
  box.hidden = false;
  if (!S.sel) {
    // The row keeps its place so the painting does not jump; until a bar is chosen it says what it is for.
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.textContent = '点一下乐谱上的小节：把喜欢的留住，其余的换个说法、留白或换个和弦。';
    box.appendChild(hint);
    return;
  }
  const bars = selBars(), plan = S.ctx.plan, single = bars.length === 1;
  const allLocked = bars.every(b => S.piece.bars[b].lock);
  const which = document.createElement('span');
  which.className = 'which';
  which.innerHTML = single ? `第 ${S.sel.a + 1} 小节<small>${escapeHtml(plan.bar[S.sel.a].chord.label)} · ${FUNCTION_INFO[plan.bar[S.sel.a].chord.fn].name}</small>` : `第 ${S.sel.a + 1}–${S.sel.b + 1} 小节`;
  box.appendChild(which);
  const add = (label, title, run, cls = '') => {
    const button = document.createElement('button');
    button.className = `act ${cls}`; button.textContent = label; button.title = title;
    button.addEventListener('click', run);
    box.appendChild(button);
    return button;
  };
  if (S.picked) {
    const note = S.piece.parts[S.picked.role]?.[S.picked.bar]?.[S.picked.k];
    if (note) {
      const player = S.piece.cast.find(p => p.role === S.picked.role);
      const tag = document.createElement('span');
      tag.className = 'which';
      tag.innerHTML = `<small>${escapeHtml(player?.name || '')} 的 ${pitchName(note.p, plan.flats)}</small>`;
      box.appendChild(tag);
      add('删掉这个音', 'Delete', () => ribbon.removeSelected(), 'quiet');
    }
  }
  add(allLocked ? '已留住 ✓' : '留住', '留住之后，换读法、换说法都不会动它 (L)', () => toggleLock(), allLocked ? 'on' : '');
  add('换个说法', '同样的颜色，换一种唱法；留住的和亲手改过的不动 (R)', () => reroll());
  add('只换旋律', '伴奏不动，只让主角换一种唱法', () => reroll(['lead']), 'quiet');
  add('留白', '音符少一点', () => gesture({ densityBy: -1 }));
  add('更满', '音符多一点', () => gesture({ densityBy: 1 }));
  add('轻一点', '这几小节弱一些', () => gesture({ dynBy: 0.8 }));
  add('响一点', '这几小节强一些', () => gesture({ dynBy: 1.25 }));
  if (single) {
    const chord = add(`和弦 ${plan.bar[S.sel.a].chord.label} ▾`, '给这一小节换一个和弦', () => showPopover(chord, panel => chordMenu(panel, S.sel.a)));
  }
  add('从这里听', '', () => playFrom(S.sel.a * 4), 'quiet');
  const touched = bars.some(b => S.piece.bars[b].density || S.piece.bars[b].dyn !== 1 || S.piece.bars[b].chord || S.piece.bars[b].lock
    || Object.values(S.piece.hand).some(flags => flags[b]) || Object.values(S.piece.vary).some(v => v[b]));
  if (touched) add('还原', '交还给画：撤掉这几小节的全部改动', () => { const made = resetBars(S.piece, S.ctx, bars); commit(made.piece, made.ctx); }, 'quiet');
}

function chordMenu(panel, b) {
  const plan = S.ctx.plan, current = plan.bar[b].chord;
  panel.innerHTML = '<h5>这一小节的和弦</h5>';
  const item = (label, hint, run, active) => {
    const button = document.createElement('button');
    button.className = 'item' + (active ? ' active' : '');
    button.innerHTML = `<span>${escapeHtml(label)}</span><small>${escapeHtml(hint)}</small>`;
    button.addEventListener('click', () => { run(); showPopover(null); });
    panel.appendChild(button);
  };
  item('听画的', '让颜色决定', () => { const made = tweakBars(S.piece, S.ctx, [b], { chord: null }); commit(made.piece, made.ctx); auditionBar(b); }, !S.piece.bars[b].chord);
  for (const chord of chordChoices(plan.tonicPc, plan.mode, plan.bar[b].sat)) {
    item(chord.label, `${FUNCTION_INFO[chord.fn].name} · ${FUNCTION_INFO[chord.fn].feel}`, () => {
      const made = tweakBars(S.piece, S.ctx, [b], { chord: { degree: chord.degree, borrowed: chord.borrowed } });
      commit(made.piece, made.ctx); auditionBar(b);
    }, Boolean(S.piece.bars[b].chord) && current.degree === chord.degree && current.borrowed === chord.borrowed);
  }
}

/** Let a changed bar be heard at once when nothing is playing. */
function auditionBar(b) {
  if (engine.playing) return;
  unlock().then(() => {
    for (const role of ['mass', 'ground']) for (const note of (S.piece.parts[role]?.[b] || []).filter(n => n.t === 0)) engine.touch(role, note, 1.4);
  });
}

function toggleLock() {
  const bars = selBars();
  if (!bars.length) return;
  commit(setBarLock(S.piece, bars, !bars.every(b => S.piece.bars[b].lock)));
}
function reroll(roles = null) {
  const bars = selBars().length ? selBars() : S.piece.bars.map((_, b) => b);
  const open = bars.filter(b => !S.piece.bars[b].lock);
  if (!open.length) { toast('这几小节都留住了。先松开「留住」，才能换个说法。'); return; }
  commit(rerollBars(S.piece, S.ctx, bars, roles));
  if (!engine.playing && S.sel) playFrom(S.sel.a * 4);
}
function gesture(change) {
  const made = tweakBars(S.piece, S.ctx, selBars(), change);
  commit(made.piece, made.ctx);
}

// ---------- transport ----------

async function unlock() {
  try { await engine.unlock(); } catch (error) { toast(`声音没能启动：${error.message}`, { error: true }); throw error; }
}
function markPlayed() {
  if (S.played) return;
  S.played = true;
  $('invite').hidden = true; $('tools').hidden = false;
  drawOverlays();
  coach();
}

/** A single nudge, the first time anyone hears a painting in this browser. */
function coach() {
  let seen = true;
  try { seen = localStorage.getItem('gradient-lab:coached') === '1'; } catch { /* storage blocked: stay quiet */ }
  if (seen) return;
  try { localStorage.setItem('gradient-lab:coached', '1'); } catch { return; }
  setTimeout(() => { if (engine.playing) toast('这支乐队是这幅画自己的。换一条「读画的路」，或点乐谱上的小节把喜欢的留住、其余的换个说法。', { ms: 7000 }); }, 9000);
}
async function playFrom(beat = null) {
  try { await unlock(); } catch { return; }
  markPlayed();
  engine.play(beat);
}
async function togglePlay() {
  if (engine.playing) { engine.pause(); return; }
  await playFrom();
}
engine.onState = playing => {
  $('playBtn').classList.toggle('on', playing);
  $('playBtn').setAttribute('aria-label', playing ? '暂停' : '播放');
  $('playIcon').setAttribute('d', playing ? 'M7 5.5h3.6v13H7zM13.4 5.5H17v13h-3.6z' : 'M8 5.5v13l11-6.5z');
};

// ---------- the painting as an instrument ----------

function setTool(tool) {
  S.tool = tool;
  document.querySelectorAll('.tool[data-tool]').forEach(button => {
    const on = button.dataset.tool === tool;
    button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on));
  });
  $('frame').classList.toggle('painting', tool === 'paint');
  const voices = $('toolVoices');
  voices.hidden = tool !== 'paint';
  if (tool === 'paint' && S.piece) {
    voices.replaceChildren();
    const make = (id, label, rgb) => {
      const button = document.createElement('button');
      button.className = `voice-pick${id === 'auto' ? ' auto' : ''}${S.paintVoice === id ? ' active' : ''}`;
      button.innerHTML = `<i${rgb ? ` style="--c:rgb(${rgb.join(',')})"` : ''}></i>${escapeHtml(label)}`;
      button.title = id === 'auto' ? '笔落在什么颜色上，就用那个颜色的乐器' : `用 ${label} 的乐器`;
      button.addEventListener('click', () => { S.paintVoice = id; setTool('paint'); });
      voices.appendChild(button);
    };
    make('auto', '跟随画面');
    for (const player of S.piece.cast) if (player.role !== 'stroke') make(player.role, player.name, player.rgb);
  }
  if (S.piece) drawOverlays();
}

function roleAt(x, y) {
  if (S.paintVoice !== 'auto') return S.paintVoice;
  const { image } = S, palette = S.ctx.palette;
  const px = Math.round(x * (image.w - 1)), py = Math.round(y * (image.h - 1));
  return palette.clusterRole[palette.map[py * image.w + px]] || 'lead';
}

function paintAt(x, y) {
  const role = roleAt(x, y);
  const next = addMark(S.piece, S.ctx, { x, y, role, stroke: S.stroke });
  if (next === S.piece) return;
  const mark = next.marks[next.marks.length - 1];
  engine.touch(role, mark, 0.5);
  stage.note(role, mark, { mark: true });
  hitDot($('band'), role);
  commit(next, S.ctx, `stroke-${S.stroke}`);
}

/** Dragging over the painting while paused plays whatever the reading passes, like running a finger over strings. */
function strumTo(beat) {
  const from = S.pointer.beat, lo = Math.min(from, beat), hi = Math.max(from, beat);
  S.pointer.beat = beat;
  engine.seek(beat);
  if (hi - lo > totalBeats() / 2) return;                 // a jump across the picture is not a strum
  let fired = 0;
  for (const event of engine.song.events) {
    if (event.beat < lo) continue;
    if (event.beat >= hi || fired >= 14) break;
    if (event.role === 'stroke') continue;
    engine.touch(event.role, event.note, Math.min(1.2, event.note.d * 60 / engine.tempo));
    stage.note(event.role, event.note, { mark: Boolean(event.mark) });
    hitDot($('band'), event.role);
    fired++;
  }
}

const frame = $('frame');
frame.addEventListener('pointerdown', async event => {
  if (!S.piece || S.busy || event.button > 0) return;
  event.preventDefault();
  try { frame.setPointerCapture(event.pointerId); } catch { /* synthetic events */ }
  const { x, y } = stage.toPainting(event.clientX, event.clientY);
  const audio = unlock().catch(() => null);            // must start inside the gesture
  if (S.mode === 'path') { S.pointer = { kind: 'path', points: [[x, y]] }; drawPath(S.pointer.points); return; }
  if (S.mode === 'origin') {
    cancelMode();
    setReading({ type: 'ripple', focus: [x, y] });
    stage.ripple(x, y, 1);
    await audio; markPlayed(); engine.play(0);
    return;
  }
  if (!S.played) {
    // The very first touch of a new painting chooses where the music starts from.
    if (S.fresh && S.piece.reading.type === 'ripple') {
      const made = changeReading(S.piece, S.image, S.palette, { reading: { focus: [x, y] } });
      S.piece = made.piece; S.ctx = made.ctx; S.fresh = true; S.clean = made.piece;
      refresh(); saveSoon();
    }
    stage.ripple(x, y, 1);
    await audio; markPlayed(); engine.play(0);
    return;
  }
  await audio;
  if (S.tool === 'paint') {
    S.stroke = (S.piece.marks.reduce((max, mark) => Math.max(max, mark.stroke || 0), 0)) + 1;
    S.pointer = { kind: 'paint', x, y };
    paintAt(x, y);
    return;
  }
  const beat = arrivalAt(S.image, S.ctx.field, x, y) * totalBeats();
  if (engine.playing) { engine.seek(beat); return; }
  S.pointer = { kind: 'strum', beat: Math.max(0, beat - 0.3) };
  strumTo(beat + 0.01);
});
frame.addEventListener('pointermove', event => {
  const pointer = S.pointer;
  if (!pointer) return;
  const samples = event.getCoalescedEvents?.();
  for (const sample of (samples?.length ? samples : [event])) {
    const { x, y } = stage.toPainting(sample.clientX, sample.clientY);
    if (pointer.kind === 'path') {
      const last = pointer.points[pointer.points.length - 1];
      if (Math.hypot(x - last[0], y - last[1]) > 0.012) pointer.points.push([x, y]);
    } else if (pointer.kind === 'paint') {
      if (Math.hypot(x - pointer.x, y - pointer.y) > 0.035) { pointer.x = x; pointer.y = y; paintAt(x, y); }
    } else if (pointer.kind === 'strum' && !engine.playing) {
      strumTo(arrivalAt(S.image, S.ctx.field, x, y) * totalBeats());
    }
  }
  if (pointer.kind === 'path') drawPath(pointer.points);
});
const endPointer = async () => {
  const pointer = S.pointer;
  S.pointer = null;
  if (pointer?.kind !== 'path') return;
  if (pointer.points.length < 3) { toast('线太短了，再画长一点。'); drawPath(pointer.points); return; }
  cancelMode();
  setReading({ type: 'path', path: pointer.points });
  if (S.piece.reading.type !== 'path') { toast('这条线没能读出来，换个画法试试。', { error: true }); return; }
  markPlayed();
  try { await unlock(); engine.play(0); } catch { /* reported by unlock */ }
};
frame.addEventListener('pointerup', endPointer);
frame.addEventListener('pointercancel', () => { if (S.pointer?.kind === 'path') { S.pointer = null; drawOverlays(); } else S.pointer = null; });
frame.addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); togglePlay(); }
});

document.querySelectorAll('.tool[data-tool]').forEach(button => button.addEventListener('click', () => {
  setTool(button.dataset.tool);
  if (button.dataset.tool === 'paint') toast('在画上点或划。笔落在什么颜色上，就是那个颜色的乐器；越高越亮。光扫到它时就会响。');
}));
$('markUndo').addEventListener('click', () => {
  const last = S.piece.marks[S.piece.marks.length - 1]?.stroke;
  if (last !== undefined) commit({ ...S.piece, marks: S.piece.marks.filter(mark => mark.stroke !== last), updatedAt: Date.now() });
});
$('markClear').addEventListener('click', () => { if (S.piece.marks.length) commit({ ...S.piece, marks: [], updatedAt: Date.now() }); });

// ---------- score ribbon ----------

const ribbon = new Ribbon($('ribbon'), {
  seek: beat => { markPlayed(); engine.seek(beat); },
  select: range => { S.sel = range; if (!range) S.picked = null; ribbon.setView({ sel: range }); if (range) ribbon.reveal(range.a); drawBarActions(); },
  playFrom: bar => playFrom(bar * 4),
  hoverBar: bar => { S.hoverBar = bar; },
  audition: (role, note) => unlock().then(() => { engine.touch(role, note, Math.min(1, note.d * 60 / engine.tempo)); stage.note(role, note); }).catch(() => {}),
  pickNote: (ref, note) => {
    S.picked = ref;
    if (ref) {
      S.activeRole = ref.role; S.rolePicked = true;
      if (!S.sel || ref.bar < S.sel.a || ref.bar > S.sel.b) S.sel = { a: ref.bar, b: ref.bar };
      ribbon.setView({ sel: S.sel, activeRole: ref.role });
      document.querySelectorAll('.player').forEach(row => row.classList.toggle('focus', row.dataset.role === ref.role));
    }
    drawBarActions();
    void note;
  },
  editNotes: (role, bar, notes, key) => commit(setNotes(S.piece, role, bar, notes), S.ctx, key),
  marks: () => (S.piece ? markNotes(S.piece, S.ctx) : []),
});

// ---------- tune popover ----------

$('tuneBtn').addEventListener('click', () => showPopover($('tuneBtn'), panel => {
  const plan = S.ctx.plan, music = S.piece.music;
  panel.innerHTML = `<h5>这首小曲的性格</h5><div class="pad">
    <label><span>明暗</span><div class="seg" data-k="mode"><button data-v="">听画的</button><button data-v="major">大调 · 明亮</button><button data-v="minor">小调 · 内敛</button></div></label>
    <label><span>速度 <b id="tuneTempo">${plan.tempo} BPM${music.tempo === null ? ' · 听画的' : ''}</b></span><input type="range" id="tuneSlider" min="50" max="140" value="${plan.tempo}"></label>
    <label><span>读多细</span><div class="seg" data-k="bars"><button data-v="8">8 小节</button><button data-v="16">16 小节</button><button data-v="32">32 小节</button></div></label>
  </div>`;
  const mark = () => {
    panel.querySelectorAll('[data-k="mode"] button').forEach(b => b.classList.toggle('active', (S.piece.music.mode || '') === b.dataset.v));
    panel.querySelectorAll('[data-k="bars"] button').forEach(b => b.classList.toggle('active', String(S.piece.bars.length) === b.dataset.v));
  };
  mark();
  panel.querySelectorAll('[data-k="mode"] button').forEach(b => b.addEventListener('click', () => { setReading(null, { mode: b.dataset.v || null }); mark(); }));
  panel.querySelectorAll('[data-k="bars"] button').forEach(b => b.addEventListener('click', () => {
    const bars = Number(b.dataset.v);
    if (bars === S.piece.bars.length) return;
    const kept = S.piece.bars.some(bar => bar.lock) || Object.values(S.piece.hand).some(flags => flags.some(Boolean));
    setReading({ bars });
    mark();
    if (kept) toast('换了小节数，整幅画重新读了一遍，留住和改过的小节也重写了。', { action: { label: '撤销', run: undo } });
  }));
  const slider = panel.querySelector('#tuneSlider'), read = panel.querySelector('#tuneTempo');
  slider.addEventListener('input', () => { read.textContent = `${slider.value} BPM`; });
  slider.addEventListener('change', () => setReading(null, { tempo: Number(slider.value) }));
  const item = (label, hint, run) => {
    const button = document.createElement('button');
    button.className = 'item'; button.innerHTML = `<span>${label}</span><small>${hint}</small>`;
    button.addEventListener('click', () => { run(); showPopover(null); });
    panel.appendChild(button);
  };
  item('速度听画的', '回到笔触决定的快慢', () => setReading(null, { tempo: null }));
  item('整首换个说法', '留住的和亲手改过的不动', () => { S.sel = null; reroll(); });
  item('全部交还给画', '撤掉所有改动，重新读一遍', () => {
    const blank = { ...S.piece, bars: S.piece.bars.map(() => ({ lock: false, density: 0, dyn: 1, chord: null })), vary: {}, hand: {}, parts: {} };
    const made = changeReading(blank, S.image, S.palette, {});
    S.sel = null; S.picked = null;
    commit(made.piece, made.ctx);
    toast('已经重新读了一遍。', { action: { label: '撤销', run: undo } });
  });
}));

// ---------- buttons, keyboard, files ----------

$('playBtn').addEventListener('click', togglePlay);
$('restartBtn').addEventListener('click', () => { if (engine.playing) engine.play(0); else { engine.stop(); S.lastBar = -1; } });
$('undoBtn').addEventListener('click', undo);
$('redoBtn').addEventListener('click', redo);
$('zoomBtn').addEventListener('click', () => {
  S.zoom = !S.zoom;
  ribbon.setView({ zoom: S.zoom });
  $('zoomBtn').setAttribute('aria-pressed', String(S.zoom));
  stage.layout(); drawOverlays();
  if (S.zoom) toast('拖动音符改高低和先后，拖右端改长短；双击空白添一个音，右键或 Delete 删掉。改过的小节就归你了。', { ms: 5200 });
});
$('volume').addEventListener('input', event => engine.setVolume(event.target.value / 100));
engine.setVolume(0.8);

const api = {
  get state() { return S; }, engine, stage, ribbon, GALLERY, toast, showPopover, openGalleryPainting, openFile, openStored, commit, currentTitle,
  rename: title => { commit({ ...S.piece, title: String(title).slice(0, 120) || '未命名', updatedAt: Date.now() }, S.ctx, 'rename'); },
  setBusy: busy => { S.busy = busy; },
  markKept: () => { S.clean = S.piece; },
  setFrameHook: hook => { S.frameHook = hook; },
  /**
   * Frame-by-frame rendering for tools/film.mjs: the stage is stepped with a fixed time step instead of the
   * wall clock, so a film is smooth however slow the machine is. begin() → frame(beat, dt) … → end().
   */
  film: {
    begin() { engine.stop(); S.film = { composer: videoComposer(api), beat: -1 }; stage.sprites.length = 0; stage.state.dim = 0; return S.film.composer.canvas.width + 'x' + S.film.composer.canvas.height; },
    frame(beat, dt, active = true) {
      const total = engine.total, film = S.film;
      for (const event of engine.song.events) {
        if (event.beat <= film.beat) continue;
        if (event.beat > beat) break;
        if (event.role !== 'stroke' || engine.song.drums) stage.note(event.role, event.note, { mark: Boolean(event.mark) });
      }
      film.beat = beat;
      stage.render({ play: Math.min(1, beat / total), active, live: active, grid: false, sel: null, focus: -1 }, dt);
      film.composer.paint(beat / total);
      return film.composer.canvas.toDataURL('image/jpeg', 0.93);
    },
    end() { S.film = null; },
  },
  timbresNow,
};
$('openGallery').addEventListener('click', () => openGallery(api));
$('openShelf').addEventListener('click', () => openShelf(api));
$('openTake').addEventListener('click', () => openTake(api));
$('openNotes').addEventListener('click', () => openNotes(api));
$('sheetClose').addEventListener('click', () => $('sheet').close());
$('sheet').addEventListener('click', event => { if (event.target === $('sheet')) $('sheet').close(); });
$('sheet').addEventListener('close', () => { if (S.loadToken && !S.element?.isConnected && document.activeElement?.closest('.top-actions')) $('frame').focus({ preventScroll: true }); });
$('fileInput').addEventListener('change', event => { openFile(event.target.files[0]); event.target.value = ''; $('sheet').close(); });

document.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open]')) return;
  const typing = event.target.closest?.('input, textarea, select, [contenteditable="true"]');
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); return; }
  if (mod && event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); return; }
  if (typing || mod || event.altKey || !S.piece) return;
  // Space always means play / pause on the stage, wherever the focus was left; Enter still presses buttons.
  if (event.code === 'Space') { event.preventDefault(); if (!event.repeat) togglePlay(); return; }
  if (event.key === 'Escape') {
    if (!popover.hidden) showPopover(null);
    else if (S.mode) cancelMode();
    else if (S.sel) { S.sel = null; S.picked = null; ribbon.note = null; ribbon.setView({ sel: null }); drawBarActions(); }
    return;
  }
  const arrows = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [1, 0], ArrowDown: [-1, 0] }[event.key];
  if (arrows && event.target.closest?.('input')) return;
  if (arrows && S.picked) { event.preventDefault(); ribbon.nudge(arrows[0], arrows[1]); return; }
  if (arrows && arrows[1] && (S.sel || event.target === $('ribbon'))) {
    event.preventDefault();
    const bar = Math.max(0, Math.min(S.piece.bars.length - 1, (S.sel ? (arrows[1] > 0 ? S.sel.b : S.sel.a) : -1) + arrows[1]));
    S.sel = event.shiftKey && S.sel ? { a: Math.min(S.sel.a, bar), b: Math.max(S.sel.b, bar) } : { a: bar, b: bar };
    ribbon.setView({ sel: S.sel }); ribbon.reveal(bar); drawBarActions();
    return;
  }
  if ((event.key === 'Delete' || event.key === 'Backspace') && S.picked) { event.preventDefault(); ribbon.removeSelected(); return; }
  if (event.key.toLowerCase() === 'l' && S.sel) { toggleLock(); return; }
  if (event.key.toLowerCase() === 'r' && S.sel) { reroll(); return; }
  if (event.key === 'Enter' && S.sel && event.target === $('ribbon')) { playFrom(S.sel.a * 4); }
});

// The painting only shows a focus ring for people who are actually navigating by keyboard.
document.addEventListener('keydown', event => { if (event.key === 'Tab') document.body.classList.add('keys'); }, true);
document.addEventListener('pointerdown', () => document.body.classList.remove('keys'), true);
document.addEventListener('keyup', event => {
  if (event.code === 'Space' && !document.querySelector('dialog[open]') && !event.target.closest?.('input, textarea, select, [contenteditable="true"]')) event.preventDefault();
});

// Bring your own picture: drop it anywhere, or paste it.
let dragDepth = 0;
const veil = $('dropVeil');
document.addEventListener('dragenter', event => { if (![...(event.dataTransfer?.types || [])].includes('Files')) return; event.preventDefault(); dragDepth++; veil.hidden = false; });
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; veil.hidden = true; } });
document.addEventListener('drop', event => {
  event.preventDefault(); dragDepth = 0; veil.hidden = true;
  const file = [...(event.dataTransfer?.files || [])].find(f => f.type.startsWith('image/'));
  if (file) { $('sheet').close(); openFile(file); }
});
document.addEventListener('paste', event => {
  if (event.target.closest?.('input, textarea')) return;
  const item = [...(event.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
  if (item) openFile(item.getAsFile());
});

// ---------- the frame loop ----------

let timeStamp = 0;
function tick(now) {
  if (S.piece && !document.hidden && !S.film) {
    const beat = engine.beat, total = engine.total, playing = engine.playing;
    if (playing && beat < S.lastBeat - 2) stage.wrap();
    S.lastBeat = beat;
    for (const event of engine.drain()) {
      stage.note(event.role, event.note, { mark: event.mark });
      hitDot($('band'), event.role);
      if (event.mark) { const el = $('marks').children[event.note.index]; if (el) { el.classList.remove('ping'); void el.offsetWidth; el.classList.add('ping'); } }
    }
    const bars = S.piece.bars.length, bar = Math.min(bars - 1, Math.floor(beat / 4));
    const active = playing || beat > 0 || Boolean(S.pointer?.kind === 'strum');
    const range = S.hoverBar !== null && !S.sel ? { a: S.hoverBar, b: S.hoverBar } : S.sel;
    if (S.focusUntil && now > S.focusUntil) { S.focusRole = null; S.focusUntil = 0; }
    const view = {
      play: beat / total, active, live: playing || Boolean(S.pointer), grid: Boolean(S.mode),
      sel: range && !playing ? [range.a / bars, (range.b + 1) / bars] : null,
      focus: S.focusRole ? (S.ctx.plan.roleCluster[S.focusRole] ?? -1) : -1,
    };
    // A resting painting is not redrawn: no fan noise, no battery drain while you look at it.
    if (playing || S.frameHook || stage.wants(view)) stage.render(view);
    if (S.frameHook) { try { S.frameHook(); } catch { S.frameHook = null; } }
    ribbon.draw(beat, playing);
    if (active && bar !== S.lastBar) { S.lastBar = bar; setCaptionLine(explainBar(S.ctx.plan, S.piece, bar)); }
    if (now - timeStamp > 200) {
      timeStamp = now;
      $('timeRead').textContent = `${formatTime(beat * 60 / engine.tempo)} / ${formatTime(total * 60 / engine.tempo)}`;
    }
  }
  requestAnimationFrame(tick);
}

function relayout() {
  stage.layout(); ribbon.resize();
  if (S.piece) drawOverlays();
}
window.addEventListener('resize', relayout);
document.addEventListener('visibilitychange', () => { stage.dirty = true; });
new ResizeObserver(relayout).observe($('stage'));

// ---------- start ----------

async function start() {
  ribbon.resize();
  requestAnimationFrame(tick);
  const share = decodeShare(location.hash);
  let session = null;
  try { session = await db.getSession(); } catch { /* storage unavailable: start fresh */ }
  if (share && GALLERY.some(p => p.id === share.painting)) {
    // A link takes the stage; whatever was being worked on here goes to the shelf first.
    let kept = null;
    try {
      if (session?.piece && touched(session.piece)) {
        const thumb = session.image || GALLERY.find(p => p.id === session.piece.image?.id)?.file;
        if (thumb) { await db.keepAutomatically({ piece: session.piece, image: session.image || null, thumb }); kept = session.piece.title; }
      }
    } catch { /* the link still opens */ }
    if (await openGalleryPainting(share.painting, { share })) {
      if (kept) toast(`打开了链接里的小曲。你之前的《${kept}》已留在小曲集里。`, { ms: 6000 });
      else if (share.stale) toast('这条链接来自旧版的读法，声音可能和当时略有不同。');
      return;
    }
  }
  if (session?.piece) {
    try {
      if (await openStored(session)) {
        const touched = session.piece.marks?.length || Object.values(session.piece.hand || {}).some(flags => flags.some(Boolean));
        if (touched) toast(`接着上次的《${session.piece.title}》。`);
        return;
      }
    } catch { /* fall through to the gallery */ }
  }
  await openGalleryPainting(GALLERY[0].id);
}
start();
window.__lab = api;
