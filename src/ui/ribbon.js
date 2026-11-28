/*
 * The score ribbon: the painting unrolled along its reading path.
 *
 *   header      bar number, chord, lock
 *   pigments    how much of each colour family each moment holds (who is playing, and why)
 *   notes       one bead per note, in its voice's colour; drag to change, double-click to add
 *   strokes     the percussion lane
 */
import { SLOTS_PER_BAR } from '../core/field.js';
import { pitchName } from '../core/harmony.js';

const HEAD = 27, PIGMENT = 9, DRUM_LANE = 16, PAD = 6;
const DRUM_ROWS = { 37: 0, 70: 1, 36: 2 };
const mod12 = n => ((n % 12) + 12) % 12;
const css = (rgb, alpha = 1) => `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${alpha})`;
/** Dark pigments are lifted so their beads stay visible on the dark score. */
function beadColor(rgb) {
  const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  const lift = lum < 90 ? (90 - lum) / 150 : 0;
  return rgb.map(c => c + (255 - c) * lift);
}

export class Ribbon {
  constructor(canvas, handlers) {
    this.canvas = canvas; this.h = handlers;
    this.c = canvas.getContext('2d');
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.piece = null; this.ctx = null;
    this.sel = null; this.activeRole = 'lead'; this.note = null; this.zoom = false;
    this.scroll = 0; this.beat = 0; this.playing = false; this.hover = null;
    this.drag = null; this.dirty = true;
    this.layer = document.createElement('canvas');
    canvas.addEventListener('pointerdown', e => this._down(e));
    canvas.addEventListener('pointermove', e => this._move(e));
    canvas.addEventListener('pointerup', e => this._up(e));
    canvas.addEventListener('pointercancel', e => this._up(e));
    canvas.addEventListener('pointerleave', () => { if (!this.drag && this.hover) { this.hover = null; this.h.hoverBar?.(null); } });
    canvas.addEventListener('dblclick', e => this._double(e));
    canvas.addEventListener('contextmenu', e => { const hit = this._hit(e); if (hit?.note) { e.preventDefault(); this._remove(hit.note); } });
    canvas.addEventListener('wheel', e => {
      if (!this.zoom) return;
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
      if (!delta) return;
      e.preventDefault(); this._scrollTo(this.scroll + delta);
    }, { passive: false });
  }

  setPiece(piece, ctx) {
    this.piece = piece; this.ctx = ctx;
    if (this.note && !piece.parts[this.note.role]?.[this.note.bar]?.[this.note.k]) this.note = null;
    this.dirty = true;
  }
  setView({ sel, activeRole, zoom }) {
    if (sel !== undefined) this.sel = sel;
    if (activeRole !== undefined) this.activeRole = activeRole;
    if (zoom !== undefined && zoom !== this.zoom) { this.zoom = zoom; this.resize(); this.reveal(this.sel ? this.sel.a : Math.floor(this.beat / 4)); }
    this.dirty = true;
  }

  resize() {
    const mobile = window.innerWidth <= 860;
    const height = this.zoom ? (mobile ? 228 : 264) : (mobile ? 118 : 132);
    this.canvas.style.height = `${height}px`;
    const box = this.canvas.getBoundingClientRect();
    this.W = Math.max(50, box.width); this.H = height;
    for (const target of [this.canvas, this.layer]) { target.width = Math.round(this.W * this.dpr); target.height = Math.round(this.H * this.dpr); }
    this.visibleBars = this.zoom ? (mobile ? 2 : 4) : null;
    this._scrollTo(this.scroll);
    this.dirty = true;
  }

  get bars() { return this.piece ? this.piece.bars.length : 16; }
  get barW() { return this.visibleBars ? this.W / Math.min(this.visibleBars, this.bars) : this.W / this.bars; }
  _scrollTo(x) { this.scroll = Math.max(0, Math.min(this.barW * this.bars - this.W, x)); this.dirty = true; }
  /** Keep a bar in view when zoomed in. */
  reveal(bar) {
    if (!this.zoom) return;
    const x0 = bar * this.barW;
    if (x0 < this.scroll || x0 + this.barW > this.scroll + this.W) this._scrollTo(x0 - this.barW * 0.5);
  }

  _geometry() {
    const hasDrums = (this.piece.parts.stroke || []).some(notes => notes.length);
    const rollTop = HEAD + PIGMENT + PAD, rollBottom = this.H - PAD - (hasDrums ? DRUM_LANE + 4 : 0);
    let lo = 127, hi = 0;
    const consider = role => {
      for (const notes of this.piece.parts[role] || []) for (const note of notes) { if (note.p < lo) lo = note.p; if (note.p > hi) hi = note.p; }
    };
    if (this.zoom && this.piece.parts[this.activeRole] && this.activeRole !== 'stroke') { consider(this.activeRole); lo -= 5; hi += 5; }
    else { for (const role of Object.keys(this.piece.parts)) if (role !== 'stroke') consider(role); lo -= 2; hi += 2; }
    if (lo > hi) { lo = 48; hi = 84; }
    if (hi - lo < 14) { const mid = (hi + lo) / 2; lo = Math.floor(mid - 7); hi = Math.ceil(mid + 7); }
    const row = (rollBottom - rollTop) / (hi - lo + 1);
    return { hasDrums, rollTop, rollBottom, lo, hi, row, drumTop: this.H - PAD - DRUM_LANE };
  }
  _x(beat) { return beat / 4 * this.barW - this.scroll; }
  _beatAt(x) { return Math.max(0, Math.min(this.bars * 4 - 0.001, (x + this.scroll) / this.barW * 4)); }
  _y(g, pitch) { return g.rollTop + (g.hi - pitch) * g.row; }
  _pitchAt(g, y) { return Math.round(g.hi - (y - g.rollTop) / g.row + 0.5); }

  _colors() {
    const map = {};
    for (const player of this.piece.cast) map[player.role] = beadColor(player.rgb);
    return map;
  }

  _drawLayer() {
    const c = this.layer.getContext('2d'), { W, H } = this, piece = this.piece, plan = this.ctx.plan, stats = this.ctx.stats;
    const g = this.g = this._geometry(), barW = this.barW, colors = this._colors();
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    c.textBaseline = 'middle';
    const first = Math.max(0, Math.floor(this.scroll / barW)), last = Math.min(this.bars - 1, Math.ceil((this.scroll + W) / barW));

    for (let b = first; b <= last; b++) {
      const x = b * barW - this.scroll, selected = this.sel && b >= this.sel.a && b <= this.sel.b;
      if (selected) { c.fillStyle = 'rgba(255,255,255,0.075)'; c.fillRect(x, 0, barW, H); }
      else if (b % 8 >= 4) { c.fillStyle = 'rgba(255,255,255,0.018)'; c.fillRect(x, 0, barW, H); }
      c.fillStyle = b % 4 === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.07)';
      c.fillRect(Math.round(x), b % 4 === 0 ? 0 : HEAD, 1, H);
      // header: number, chord, lock
      const chord = plan.bar[b].chord, narrow = barW < 54;
      c.font = '10.5px ui-monospace, Menlo, monospace'; c.fillStyle = 'rgba(255,255,255,0.42)'; c.textAlign = 'left';
      if (!narrow || barW > 30) c.fillText(String(b + 1), x + 5, 14);
      if (barW > 40) {
        c.font = `${narrow ? 11 : 13}px -apple-system, "PingFang SC", system-ui, sans-serif`;
        c.fillStyle = chord.chosen ? 'rgba(255,236,190,0.98)' : chord.borrowed ? 'rgba(190,214,255,0.98)' : 'rgba(236,231,220,0.9)';
        c.textAlign = 'right';
        c.fillText(chord.label, x + barW - (piece.bars[b].lock ? 21 : 6), 14);
      }
      if (piece.bars[b].lock) this._lock(c, x + barW - 15, 7);
      const tweak = piece.bars[b];
      if (tweak.density || tweak.dyn !== 1) {
        c.fillStyle = 'rgba(255,236,190,0.9)';
        c.beginPath(); c.arc(x + (narrow ? barW / 2 : 24), 14, 2, 0, Math.PI * 2); c.fill();
      }
    }

    // pigments: the share of each colour family, slot by slot
    const K = stats.K, slotW = barW / SLOTS_PER_BAR;
    for (let s = first * SLOTS_PER_BAR; s < (last + 1) * SLOTS_PER_BAR; s++) {
      const x = s * slotW - this.scroll;
      let y = HEAD;
      for (let k = 0; k < K; k++) {
        const share = stats.share[s * K + k];
        if (share < 0.01) continue;
        c.fillStyle = css(this.ctx.palette.clusters[k].rgb);
        c.fillRect(x, y, slotW + 0.6, share * PIGMENT + 0.4);
        y += share * PIGMENT;
      }
    }

    // scale-tone guides when zoomed in
    if (this.zoom) {
      for (let p = g.lo; p <= g.hi; p++) {
        const y = this._y(g, p), rel = mod12(p - plan.tonicPc);
        if (rel === 0) { c.fillStyle = 'rgba(255,255,255,0.07)'; c.fillRect(0, y, W, g.row); }
        else if (!plan.scale.includes(mod12(p))) { c.fillStyle = 'rgba(0,0,0,0.22)'; c.fillRect(0, y, W, g.row); }
      }
      for (let b = first; b <= last; b++) for (let q = 1; q < 4; q++) {
        c.fillStyle = 'rgba(255,255,255,0.04)'; c.fillRect(Math.round(b * barW + q * barW / 4 - this.scroll), g.rollTop, 1, g.rollBottom - g.rollTop);
      }
      c.font = '9.5px ui-monospace, Menlo, monospace'; c.textAlign = 'left'; c.fillStyle = 'rgba(255,255,255,0.3)';
      for (let p = g.lo; p <= g.hi; p++) if (mod12(p - plan.tonicPc) === 0) c.fillText(pitchName(p, plan.flats), 4, this._y(g, p) + g.row / 2);
    }

    // notes: quiet voices first, the active voice on top
    const order = Object.keys(piece.parts).filter(role => role !== 'stroke' && role !== this.activeRole);
    if (piece.parts[this.activeRole] && this.activeRole !== 'stroke') order.push(this.activeRole);
    const muted = Object.fromEntries(piece.cast.map(p => [p.role, p.mute]));
    c.save();
    c.beginPath(); c.rect(0, g.rollTop - 2, W, g.rollBottom - g.rollTop + 4); c.clip();
    for (const role of order) {
      const active = role === this.activeRole, color = colors[role] || [220, 220, 220];
      const height = Math.max(active ? 3 : 2, Math.min(9, g.row - (g.row > 4 ? 1 : 0)));
      for (let b = first; b <= last; b++) {
        const notes = piece.parts[role][b], hand = piece.hand[role]?.[b];
        for (let k = 0; k < notes.length; k++) {
          const note = notes[k], x = this._x(b * 4 + note.t), w = Math.max(2.5, note.d / 4 * barW - 1.2);
          const y = this._y(g, note.p) + (g.row - height) / 2;
          const strength = 0.35 + 0.65 * note.v / 127;
          const alpha = (muted[role] ? 0.22 : active ? 1 : this.zoom ? 0.28 : 0.74) * (role === 'mass' && !active ? 0.6 : 1) * strength;
          c.fillStyle = css(color, alpha);
          c.beginPath(); c.roundRect(x, y, w, height, Math.min(height / 2, 3)); c.fill();
          if (hand && (active || !this.zoom)) { c.fillStyle = 'rgba(255,255,255,0.9)'; c.fillRect(x, y + height, Math.min(w, 5), 1); }
          if (this.note && this.note.role === role && this.note.bar === b && this.note.k === k) {
            c.strokeStyle = '#fff'; c.lineWidth = 1.5;
            c.beginPath(); c.roundRect(x - 1.5, y - 1.5, w + 3, height + 3, 4); c.stroke();
          }
        }
      }
    }
    c.restore();

    // hand-painted marks, as small diamonds on the roll
    for (const mark of this.h.marks?.() || []) {
      if (mark.p < g.lo || mark.p > g.hi) continue;
      const x = this._x(mark.beat), y = this._y(g, mark.p) + g.row / 2;
      c.fillStyle = css(colors[mark.role] || [255, 255, 255]); c.strokeStyle = 'rgba(255,255,255,0.9)'; c.lineWidth = 1;
      c.beginPath(); c.moveTo(x, y - 3.5); c.lineTo(x + 3.5, y); c.lineTo(x, y + 3.5); c.lineTo(x - 3.5, y); c.closePath(); c.fill(); c.stroke();
    }

    if (g.hasDrums) {
      const lane = DRUM_LANE / 3, stroke = this.activeRole === 'stroke';
      c.fillStyle = 'rgba(255,255,255,0.03)'; c.fillRect(0, g.drumTop, W, DRUM_LANE);
      for (let b = first; b <= last; b++) for (const note of piece.parts.stroke[b]) {
        c.fillStyle = `rgba(233,227,210,${(muted.stroke ? 0.2 : stroke ? 0.95 : 0.5) * (0.3 + 0.7 * note.v / 127)})`;
        c.fillRect(this._x(b * 4 + note.t), g.drumTop + (DRUM_ROWS[note.p] ?? 1) * lane + 1, Math.max(2, barW / 16 - 1.5), lane - 2);
      }
    }
    this.dirty = false;
  }

  _lock(c, x, y) {
    c.strokeStyle = 'rgba(255,236,190,0.98)'; c.fillStyle = 'rgba(255,236,190,0.98)'; c.lineWidth = 1.5;
    c.beginPath(); c.arc(x + 5, y + 5, 3.2, Math.PI, 0); c.stroke();
    c.beginPath(); c.roundRect(x, y + 5, 10, 8, 2); c.fill();
  }

  /** Called every frame. */
  draw(beat, playing) {
    if (!this.piece || !this.W) return;
    // Follow the music when zoomed in — but never pull the score away from under a hand that is working on it.
    if (this.zoom && playing && !this.drag && this.hover === null) {
      const x = beat / 4 * this.barW;
      if (x < this.scroll || x > this.scroll + this.W - this.barW * 0.25) this._scrollTo(Math.floor(beat / 4) * this.barW);
    }
    if (this.dirty) this._drawLayer();
    else if (beat === this.beat && playing === this.playing && !this.hoverDirty) return;
    this.beat = beat; this.playing = playing; this.hoverDirty = false;
    const c = this.c;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    c.drawImage(this.layer, 0, 0);
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.hover !== null && !this.drag) {
      c.fillStyle = 'rgba(255,255,255,0.04)';
      c.fillRect(this.hover * this.barW - this.scroll, 0, this.barW, HEAD + PIGMENT);
    }
    const x = this._x(beat);
    if (playing || beat > 0) {
      const glow = c.createLinearGradient(x - 26, 0, x, 0);
      glow.addColorStop(0, 'rgba(255,250,235,0)'); glow.addColorStop(1, 'rgba(255,250,235,0.10)');
      c.fillStyle = glow; c.fillRect(x - 26, 0, 26, this.H);
      c.fillStyle = 'rgba(255,250,235,0.92)'; c.fillRect(Math.round(x) - 0.75, 0, 1.5, this.H);
    }
  }

  // ---------- pointer ----------

  _local(e) { const box = this.canvas.getBoundingClientRect(); return { x: e.clientX - box.left, y: e.clientY - box.top }; }

  _hit(e) {
    if (!this.piece || !this.g) return null;
    const { x, y } = this._local(e), g = this.g;
    const beat = this._beatAt(x), bar = Math.floor(beat / 4);
    if (y < HEAD + PIGMENT) return { zone: 'head', bar, beat };
    if (g.hasDrums && y >= g.drumTop - 2) return { zone: 'drums', bar, beat };
    // Beads of the active voice win; then any other voice under the pointer.
    const roles = [this.activeRole, ...Object.keys(this.piece.parts).filter(r => r !== this.activeRole)].filter(r => r !== 'stroke' && this.piece.parts[r]);
    const reach = this.zoom ? 6 : 5;      // beads are small: forgive a near miss
    for (const role of roles) {
      for (const b of [bar, bar - 1]) {
        const notes = this.piece.parts[role][b];
        if (!notes) continue;
        for (let k = notes.length - 1; k >= 0; k--) {
          const note = notes[k], nx = this._x(b * 4 + note.t), w = Math.max(2.5, note.d / 4 * this.barW - 1.2);
          const ny = this._y(g, note.p) + g.row / 2;
          if (x >= nx - reach && x <= nx + w + reach && Math.abs(y - ny) <= Math.max(7, g.row / 2 + 3)) {
            return { zone: 'roll', bar: b, beat, note: { role, bar: b, k }, edge: this.zoom && x > nx + w - 5 && w > 10 };
          }
        }
      }
    }
    return { zone: 'roll', bar, beat, pitch: this._pitchAt(g, y) };
  }

  _snapPitch(pitch, bar, chromatic) {
    if (chromatic) return pitch;
    const scale = this.ctx.plan.bar[bar].chord.scale;
    for (let d = 0; d < 7; d++) {
      if (scale.includes(mod12(pitch + d))) return pitch + d;
      if (scale.includes(mod12(pitch - d))) return pitch - d;
    }
    return pitch;
  }

  _down(e) {
    const hit = this._hit(e);
    if (!hit) return;
    this.canvas.focus({ preventScroll: true });
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    const start = this._local(e);
    if (hit.zone === 'head') {
      this.drag = { kind: 'bars', anchor: e.shiftKey && this.sel ? this.sel.a : hit.bar, moved: false, start, wasSingle: this.sel && this.sel.a === hit.bar && this.sel.b === hit.bar };
      this.h.select({ a: Math.min(this.drag.anchor, hit.bar), b: Math.max(this.drag.anchor, hit.bar) });
      return;
    }
    if (hit.note) {
      const note = this.piece.parts[hit.note.role][hit.note.bar][hit.note.k];
      // Zoomed in, the roll is scaled to one voice. Touching a bead of another voice brings that voice
      // forward first (the roll re-scales); the next touch moves it.
      const foreign = this.zoom && hit.note.role !== this.activeRole;
      this.note = hit.note; this.dirty = true;
      this.h.pickNote({ ...hit.note }, note);
      this.h.audition(hit.note.role, note);
      this.drag = foreign ? { kind: 'none' }
        : { kind: hit.edge ? 'length' : 'note', ref: hit.note, origin: { ...note }, start, beat: hit.beat, pitch: this._pitchAt(this.g, start.y), moved: false, stamp: Date.now() };
      return;
    }
    if (this.note) { this.note = null; this.h.pickNote(null); this.dirty = true; }
    if (this.zoom && e.pointerType !== 'mouse') {
      this.drag = { kind: 'pan', start, scroll: this.scroll, beat: hit.beat, moved: false };
      return;
    }
    this.drag = { kind: 'seek' };
    this.h.seek(hit.beat);
  }

  _move(e) {
    const hit = this._hit(e);
    if (!this.drag) {
      const bar = hit ? hit.bar : null;
      if (bar !== this.hover) { this.hover = bar; this.hoverDirty = true; this.h.hoverBar?.(bar); }
      this.canvas.style.cursor = hit?.note ? (hit.edge ? 'ew-resize' : 'grab') : hit?.zone === 'head' ? 'pointer' : 'default';
      return;
    }
    const drag = this.drag, now = this._local(e);
    if (drag.kind === 'bars' && hit) {
      const a = Math.min(drag.anchor, hit.bar), b = Math.max(drag.anchor, hit.bar);
      if (!this.sel || a !== this.sel.a || b !== this.sel.b) { drag.moved = true; this.h.select({ a, b }); }
    } else if (drag.kind === 'seek' && hit) {
      this.h.seek(hit.beat);
    } else if (drag.kind === 'pan') {
      if (Math.abs(now.x - drag.start.x) > 4) drag.moved = true;
      this._scrollTo(drag.scroll - (now.x - drag.start.x));
    } else if (drag.kind === 'note' || drag.kind === 'length') {
      if (!drag.moved && Math.hypot(now.x - drag.start.x, now.y - drag.start.y) < 4) return;
      drag.moved = true;
      const { role, bar, k } = drag.ref, notes = this.piece.parts[role][bar], original = drag.origin;
      const beats = (now.x - drag.start.x) / this.barW * 4;
      let next;
      if (drag.kind === 'length') {
        next = { ...original, d: Math.max(0.25, Math.min(4 - original.t + 2, Math.round((original.d + beats) * 4) / 4)) };
      } else {
        const t = Math.max(0, Math.min(3.75, Math.round((original.t + beats) * 4) / 4));
        const raw = original.p + (this._pitchAt(this.g, now.y) - drag.pitch);
        next = { ...original, t, p: this._snapPitch(Math.max(24, Math.min(108, raw)), bar, e.altKey) };
      }
      const current = notes[k];
      if (!current || (next.t === current.t && next.p === current.p && next.d === current.d)) return;
      if (next.p !== current.p) this.h.audition(role, next);
      // Keep the bar sorted and follow the bead to its new index.
      const rest = notes.filter((_, index) => index !== k);
      const merged = [...rest, next].sort((a, b) => a.t - b.t || a.p - b.p);
      this.note = { role, bar, k: merged.indexOf(next) };
      drag.ref = this.note;
      this.h.editNotes(role, bar, merged, `drag-${drag.stamp}`);
    }
  }

  _up(e) {
    const drag = this.drag;
    this.drag = null;
    try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
    if (!drag) return;
    if (drag.kind === 'bars' && !drag.moved && drag.wasSingle) this.h.select(null);       // tap a selected bar again to let go
    if (drag.kind === 'pan' && !drag.moved) this.h.seek(drag.beat);
  }

  _double(e) {
    const hit = this._hit(e);
    if (!hit) return;
    if (hit.zone === 'head') { this.h.playFrom(hit.bar); return; }
    if (hit.zone !== 'roll' || hit.note) return;
    const role = this.activeRole;
    if (!this.piece.parts[role] || role === 'stroke') return;
    const t = Math.floor((hit.beat - hit.bar * 4) * 4) / 4;
    const lead = this.ctx.plan.position(role, hit.bar * SLOTS_PER_BAR + Math.round(t * 4));
    const note = { t, d: this.zoom ? 0.5 : 1, p: this._snapPitch(Math.max(this.g.lo, Math.min(this.g.hi, hit.pitch)), hit.bar, e.altKey), v: 84, x: lead[0], y: lead[1] };
    const merged = [...this.piece.parts[role][hit.bar], note].sort((a, b) => a.t - b.t || a.p - b.p);
    this.note = { role, bar: hit.bar, k: merged.indexOf(note) };
    this.h.audition(role, note);
    this.h.editNotes(role, hit.bar, merged, null);
    this.h.pickNote({ ...this.note }, note);
  }

  _remove(ref) {
    const notes = this.piece.parts[ref.role][ref.bar].filter((_, index) => index !== ref.k);
    this.note = null; this.h.pickNote(null);
    this.h.editNotes(ref.role, ref.bar, notes, null);
  }
  removeSelected() { if (this.note) this._remove(this.note); }

  /** Arrow keys on a selected bead: pitch by scale step, time by a sixteenth. */
  nudge(dPitch, dTime) {
    if (!this.note) return false;
    const { role, bar, k } = this.note, notes = this.piece.parts[role][bar], note = notes[k];
    if (!note) return false;
    let p = note.p;
    if (dPitch) { p += dPitch; p = this._snapPitch(p, bar, false); if (p === note.p) p = this._snapPitch(note.p + dPitch * 2, bar, false); }
    const next = { ...note, p: Math.max(24, Math.min(108, p)), t: Math.max(0, Math.min(3.75, note.t + dTime * 0.25)) };
    const merged = [...notes.filter((_, index) => index !== k), next].sort((a, b) => a.t - b.t || a.p - b.p);
    this.note = { role, bar, k: merged.indexOf(next) };
    if (dPitch) this.h.audition(role, next);
    this.h.editNotes(role, bar, merged, `nudge-${role}-${bar}`);
    return true;
  }
}
