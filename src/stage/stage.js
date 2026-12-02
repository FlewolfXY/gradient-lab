/*
 * The stage: the painting performs its own music.
 *
 *   - a front of light travels along the reading path (the arrival-time field is a texture,
 *     so every reading — rings, a drawn line, chasing the light — uses the same shader);
 *   - what has been read glows in full colour, what is still to come waits in half-light;
 *   - every note blooms where its colour sits on the canvas, in that colour;
 *   - low notes send a ripple through the surface.
 *
 * WebGL2 when available; otherwise a plain 2D canvas that still shows the painting and the notes.
 */

const VERT = `#version 300 es
in vec2 aPos;
uniform vec4 uRect;      // painting rectangle in clip space: x0, y0, x1, y1
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x, 1.0 - aPos.y);
  gl_Position = vec4(mix(uRect.xy, uRect.zw, aPos), 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uImage, uField, uCluster;
uniform float uPlay, uDim, uCarry, uLive, uTime, uAspect, uBars, uGrid, uSelAmt, uFocusAmt, uFocusCluster, uRadius;
uniform vec2 uSel, uSize;
uniform vec4 uRipples[12];
out vec4 outColor;

void main() {
  vec2 uv = vUv;
  // Ripples bend the surface a little, like light on water.
  vec2 push = vec2(0.0);
  for (int i = 0; i < 12; i++) {
    vec4 r = uRipples[i];
    float age = uTime - r.z;
    if (r.w <= 0.0 || age < 0.0 || age > 3.0) continue;
    vec2 d = (uv - r.xy) * vec2(uAspect, 1.0);
    float dist = length(d), band = dist - age * 0.24;
    float ring = exp(-band * band * 520.0) * exp(-age * 1.5) * r.w;
    push += (d / max(dist, 1e-4)) * ring * sin(band * 70.0) * 0.011;
  }
  uv += push / vec2(uAspect, 1.0);

  vec3 col = texture(uImage, uv).rgb;
  float tq = texture(uField, uv).r;
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  float ahead = tq - uPlay;
  float read = 1.0 - smoothstep(-0.003, 0.003, ahead);
  float front = exp(-ahead * ahead / 0.00004);
  float trail = read * exp(ahead * 16.0);
  vec3 waiting = mix(vec3(lum), col, 0.45) * 0.46;
  vec3 lit = col * (1.0 + 0.1 * trail);
  vec3 reading = mix(mix(waiting, lit, read), col, uCarry);
  vec3 outc = mix(col, reading, uDim);
  // The front glows while the music moves and settles to a quiet line when paused.
  outc += (col * 0.45 + vec3(0.1, 0.095, 0.08)) * front * uDim * (1.0 - uCarry) * (0.3 + 0.7 * uLive);

  // Faint bar lines, shown while choosing a reading or hovering the score.
  float barPos = tq * uBars;
  float barLine = 1.0 - smoothstep(0.0, fwidth(barPos) * 1.3, abs(fract(barPos + 0.5) - 0.5));
  outc += vec3(1.0) * barLine * uGrid * 0.22;

  // The bars you selected in the score, shown as the region of the painting they read.
  float inside = step(uSel.x, tq) * (1.0 - step(uSel.y, tq));
  float edge = 1.0 - smoothstep(0.0, fwidth(tq) * 1.6, min(abs(tq - uSel.x), abs(tq - uSel.y)));
  outc = mix(outc, mix(outc * 0.62, outc * 1.06, inside), uSelAmt);
  outc += vec3(1.0, 0.96, 0.88) * edge * uSelAmt * 0.4;

  // One colour family alone: where this voice lives.
  float family = texture(uCluster, uv).r * 255.0;
  float match = 1.0 - step(0.5, abs(family - uFocusCluster));
  outc = mix(outc, mix(vec3(lum) * 0.16, col * 1.12, match), uFocusAmt);

  // Rounded corners of the frame.
  vec2 q = abs(vUv - 0.5) * uSize - (uSize * 0.5 - uRadius);
  float corner = length(max(q, 0.0)) - uRadius;
  float alpha = 1.0 - smoothstep(-1.0, 0.5, corner);
  outColor = vec4(outc * alpha, alpha);
}`;

const SPRITE_VERT = `#version 300 es
in vec2 aCorner;
in vec4 aSprite;     // x, y (painting space), radius (painting heights), kind
in vec4 aColor;      // premultiplied rgb, alpha
uniform vec4 uRect;
uniform float uAspect;
out vec2 vCorner;
out vec4 vColor;
out float vKind;
void main() {
  vCorner = aCorner; vColor = aColor; vKind = aSprite.w;
  vec2 centre = vec2(aSprite.x, 1.0 - aSprite.y);
  vec2 local = centre + aCorner * aSprite.z * vec2(1.0 / uAspect, 1.0);
  gl_Position = vec4(mix(uRect.xy, uRect.zw, local), 0.0, 1.0);
}`;

const SPRITE_FRAG = `#version 300 es
precision highp float;
in vec2 vCorner;
in vec4 vColor;
in float vKind;
out vec4 outColor;
void main() {
  float d = length(vCorner);
  float shape;
  if (vKind < 0.5) shape = exp(-d * d * 4.5);                                  // soft bloom
  else if (vKind < 1.5) shape = exp(-pow((d - 0.78) / 0.07, 2.0));            // ring
  else {                                                                       // four-point twinkle
    float cross = exp(-abs(vCorner.x) * 26.0) * exp(-abs(vCorner.y) * 3.2) + exp(-abs(vCorner.y) * 26.0) * exp(-abs(vCorner.x) * 3.2);
    shape = cross * 0.9 + exp(-d * d * 22.0);
  }
  shape *= 1.0 - smoothstep(0.85, 1.0, d);
  outColor = vec4(vColor.rgb * shape * vColor.a, 0.0);
}`;

const MAX_SPRITES = 480;
const BLOOM = 0, RING = 1, TWINKLE = 2;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source); gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'shader');
  return shader;
}
function program(gl, vert, frag) {
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, vert));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
  const uniforms = {};
  const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(prog, i).name.replace(/\[0\]$/, '');
    uniforms[name] = gl.getUniformLocation(prog, name);
  }
  return { prog, uniforms };
}

const ease = (current, target, rate, dt) => current + (target - current) * (1 - Math.exp(-rate * dt));

export class Stage {
  /**
   * @param canvas covers the whole stage area  @param frame element laid over the painting (takes the pointer)
   */
  constructor(canvas, frame, { reducedMotion = false } = {}) {
    this.canvas = canvas; this.frame = frame; this.reducedMotion = reducedMotion;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.image = null; this.element = null; this.aspect = 1;
    this.rect = { x: 0, y: 0, w: 1, h: 1 };
    this.sprites = []; this.ripples = []; this.rippleSlot = 0;
    this.state = { dim: 0, carry: 0, grid: 0, selAmt: 0, focusAmt: 0, live: 0 };
    this.target = { dim: 0, grid: 0, sel: null, focus: -1 };
    this.sel = [0, 0]; this.focusCluster = -1; this.bars = 16; this.play = 0;
    this.last = performance.now(); this.clock = 0;
    this.gl = null;
    try { this._initGl(); } catch (error) { this.gl = null; this.fallbackReason = error.message; }
    if (!this.gl) this.ctx2d = canvas.getContext('2d');
  }

  get webgl() { return Boolean(this.gl); }

  _initGl() {
    const gl = this.canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.paint = program(gl, VERT, FRAG);
    this.spark = program(gl, SPRITE_VERT, SPRITE_FRAG);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.paintVao = gl.createVertexArray();
    gl.bindVertexArray(this.paintVao);
    const aPos = gl.getAttribLocation(this.paint.prog, 'aPos');
    gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    this.spriteVao = gl.createVertexArray();
    gl.bindVertexArray(this.spriteVao);
    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aCorner = gl.getAttribLocation(this.spark.prog, 'aCorner');
    gl.enableVertexAttribArray(aCorner); gl.vertexAttribPointer(aCorner, 2, gl.FLOAT, false, 0, 0);
    this.spriteData = new Float32Array(MAX_SPRITES * 8);
    this.spriteBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.spriteData.byteLength, gl.DYNAMIC_DRAW);
    const aSprite = gl.getAttribLocation(this.spark.prog, 'aSprite'), aColor = gl.getAttribLocation(this.spark.prog, 'aColor');
    gl.enableVertexAttribArray(aSprite); gl.vertexAttribPointer(aSprite, 4, gl.FLOAT, false, 32, 0); gl.vertexAttribDivisor(aSprite, 1);
    gl.enableVertexAttribArray(aColor); gl.vertexAttribPointer(aColor, 4, gl.FLOAT, false, 32, 16); gl.vertexAttribDivisor(aColor, 1);
    gl.bindVertexArray(null);

    this.textures = { image: gl.createTexture(), field: gl.createTexture(), cluster: gl.createTexture() };
    this.gl = gl;
    if (!this.listening) {
      this.listening = true;
      this.canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); this.lost = true; });
      this.canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this._initGl(); this._upload(); });
    }
  }

  /** Show a painting. `image` is the analysis (for sizes and colours), `element` the <img>. */
  setPainting(element, image, palette) {
    this.element = element; this.image = image; this.palette = palette;
    this.aspect = (element.naturalWidth || element.width) / (element.naturalHeight || element.height);
    this.sprites.length = 0; this.ripples.length = 0;
    this.state.dim = 0; this.state.carry = 0; this.dirty = true;
    this._upload();
    this.layout();
  }

  /** The reading changed: a new arrival-time field. */
  setField(field, bars) {
    this.field = field; this.bars = bars; this.dirty = true;
    const gl = this.gl;
    if (!gl || !this.image) return;
    gl.bindTexture(gl.TEXTURE_2D, this.textures.field);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, this.image.w, this.image.h, 0, gl.RED, gl.FLOAT, field.tq);
    this._params(gl.LINEAR);
  }

  _params(filter) {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  _upload() {
    const gl = this.gl;
    if (!gl || !this.element) return;
    const limit = Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const sw = this.element.naturalWidth || this.element.width, sh = this.element.naturalHeight || this.element.height;
    let source = this.element;
    if (Math.max(sw, sh) > limit) {
      const scale = limit / Math.max(sw, sh);
      source = document.createElement('canvas');
      source.width = Math.round(sw * scale); source.height = Math.round(sh * scale);
      source.getContext('2d').drawImage(this.element, 0, 0, source.width, source.height);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.image);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    this._params(gl.LINEAR);
    if (this.palette) {
      gl.bindTexture(gl.TEXTURE_2D, this.textures.cluster);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this.image.w, this.image.h, 0, gl.RED, gl.UNSIGNED_BYTE, this.palette.map);
      this._params(gl.NEAREST);
    }
    if (this.field) this.setField(this.field, this.bars);
  }

  /** Fit the painting inside the stage area and move the pointer frame over it. */
  layout() {
    const box = this.canvas.parentElement.getBoundingClientRect();
    const W = Math.max(1, box.width), H = Math.max(1, box.height);
    this.canvas.width = Math.round(W * this.dpr); this.canvas.height = Math.round(H * this.dpr);
    this.canvas.style.width = `${W}px`; this.canvas.style.height = `${H}px`;
    // On small screens the tool pill sits above the painting, not on it.
    const padX = Math.min(40, W * 0.05), padTop = window.innerWidth <= 860 ? 46 : Math.min(28, H * 0.04), padBottom = Math.min(64, H * 0.12);
    const availW = W - padX * 2, availH = H - padTop - padBottom;
    const h = Math.max(40, Math.min(availH, availW / this.aspect)), w = h * this.aspect;
    this.rect = { x: (W - w) / 2, y: padTop + (availH - h) / 2, w, h };
    this.size = { W, H }; this.dirty = true;
    Object.assign(this.frame.style, { left: `${this.rect.x}px`, top: `${this.rect.y}px`, width: `${w}px`, height: `${h}px` });
    this.canvas.parentElement.style.setProperty('--painting-bottom', `${this.rect.y + h}px`);
    this.canvas.parentElement.style.setProperty('--painting-left', `${this.rect.x}px`);
    this.canvas.parentElement.style.setProperty('--painting-width', `${w}px`);
  }

  /** Pointer position → painting coordinates (0–1). */
  toPainting(clientX, clientY) {
    const box = this.frame.getBoundingClientRect();
    const x = (clientX - box.left) / box.width, y = (clientY - box.top) / box.height;
    return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)), inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
  }

  /** Colour of the painting at a point, lifted toward light so it glows. */
  colorAt(x, y, lift = 0.35) {
    const image = this.image;
    if (!image) return [1, 1, 1];
    const px = Math.max(0, Math.min(image.w - 1, Math.round(x * (image.w - 1))));
    const py = Math.max(0, Math.min(image.h - 1, Math.round(y * (image.h - 1))));
    const i = (py * image.w + px) * 3;
    return [0, 1, 2].map(k => { const c = image.rgb[i + k] / 255; return c + (1 - c) * lift; });
  }

  /** A note sounded: draw it where it comes from. */
  note(role, note, { mark = false } = {}) {
    if (!this.image) return;
    const x = note.x ?? 0.5, y = note.y ?? 0.5, strength = Math.min(1, (note.v || 80) / 110);
    const calm = this.reducedMotion;
    const add = sprite => { if (this.sprites.length < MAX_SPRITES) this.sprites.push({ age: 0, vx: 0, vy: 0, grow: 0, ...sprite }); };
    if (role === 'lead' || mark) {
      const color = this.colorAt(x, y, 0.3);
      add({ kind: BLOOM, x, y, r: 0.028 + 0.022 * strength, grow: 0.05, life: 1.1, color, alpha: 0.5 * strength });
      add({ kind: TWINKLE, x, y, r: 0.03 + 0.025 * strength, life: 0.65, color: [1, 0.97, 0.9], alpha: 0.7 });
      if (!calm) for (let k = 0; k < 3; k++) {
        const angle = Math.random() * Math.PI * 2, speed = 0.03 + Math.random() * 0.05;
        add({ kind: BLOOM, x, y, r: 0.006 + Math.random() * 0.006, life: 0.8 + Math.random() * 0.7, color, alpha: 0.8,
          vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 0.03 });
      }
    } else if (role === 'accent') {
      const color = this.colorAt(x, y, 0.4);
      add({ kind: TWINKLE, x, y, r: 0.04 + 0.03 * strength, life: 1.0, color, alpha: 0.9 });
      add({ kind: BLOOM, x, y, r: 0.02, grow: 0.04, life: 0.8, color, alpha: 0.45 });
    } else if (role === 'mid') {
      add({ kind: BLOOM, x, y, r: 0.014 + 0.014 * strength, grow: 0.025, life: 0.55, color: this.colorAt(x, y, 0.3), alpha: 0.55 });
    } else if (role === 'mass') {
      add({ kind: BLOOM, x, y, r: 0.16, grow: 0.05, life: 3.2, color: this.colorAt(x, y, 0.1), alpha: 0.09, slow: true });
    } else if (role === 'ground') {
      add({ kind: RING, x, y, r: 0.035, grow: 0.14, life: 1.4, color: this.colorAt(x, y, 0.5), alpha: 0.3 });
      if (!calm) this.ripple(x, y, 0.5 + 0.5 * strength);
    } else if (role === 'stroke') {
      add({ kind: BLOOM, x: x + (Math.random() - 0.5) * 0.08, y: y + (Math.random() - 0.5) * 0.08, r: 0.005 + 0.008 * strength, life: 0.35, color: [1, 1, 1], alpha: 0.5 });
    }
  }

  ripple(x, y, amount = 1) {
    this.last = performance.now();          // the ripple starts now, even if the stage had been resting
    this.ripples[this.rippleSlot] = [x, y, this.clock, amount];
    this.rippleSlot = (this.rippleSlot + 1) % 12;
  }

  /** The loop came round: the lit painting fades back to half-light instead of snapping. */
  wrap() { this.state.carry = 1; }

  /**
   * Does this view need a new frame? A still painting costs nothing: when the music is paused and every
   * glow has faded, the last frame simply stays on screen.
   */
  wants(view) {
    const s = this.state, near = (a, b) => Math.abs(a - b) < 0.003;
    if (this.dirty || this.sprites.length || s.carry > 0.004 || view.play !== this.play) return true;
    if (!near(s.dim, view.active ? 1 : 0) || !near(s.grid, view.grid ? 1 : 0) || !near(s.selAmt, view.sel ? 1 : 0)
      || !near(s.focusAmt, view.focus >= 0 ? 1 : 0) || !near(s.live, (view.live ?? view.active) ? 1 : 0)) return true;
    if (view.sel && (view.sel[0] !== this.sel[0] || view.sel[1] !== this.sel[1])) return true;
    if (view.focus >= 0 && view.focus !== this.focusCluster) return true;
    return this.ripples.some(ripple => ripple && this.clock - ripple[2] < 3);
  }

  /**
   * Draw one frame.
   * @param view {{play: 0–1, active: boolean, grid: boolean, sel: [t0,t1]|null, focus: clusterIndex|-1}}
   * @param step seconds since the previous frame; omitted = wall clock (a fixed step renders film frames)
   */
  render(view, step = null) {
    const now = performance.now(), dt = step ?? Math.min(0.2, (now - this.last) / 1000);
    this.last = now; this.clock += dt;
    this.play = view.play;
    const s = this.state;
    s.dim = ease(s.dim, view.active ? 1 : 0, view.active ? 5 : 2.2, dt);
    s.carry = ease(s.carry, 0, 2.6, dt);
    s.live = ease(s.live, (view.live ?? view.active) ? 1 : 0, 6, dt);
    s.grid = ease(s.grid, view.grid ? 1 : 0, 8, dt);
    s.selAmt = ease(s.selAmt, view.sel ? 1 : 0, 9, dt);
    s.focusAmt = ease(s.focusAmt, view.focus >= 0 ? 1 : 0, 9, dt);
    if (view.sel) this.sel = view.sel;
    if (view.focus >= 0) this.focusCluster = view.focus;
    let alive = 0;
    for (const sprite of this.sprites) {
      sprite.age += dt;
      if (sprite.age >= sprite.life) continue;
      sprite.x += sprite.vx * dt; sprite.y += sprite.vy * dt; sprite.r += sprite.grow * dt;
      this.sprites[alive++] = sprite;
    }
    this.sprites.length = alive;
    this.dirty = false;
    if (this.gl && !this.lost) this._renderGl(); else if (this.ctx2d) this._render2d(view);
  }

  _renderGl() {
    const gl = this.gl, { W, H } = this.size || { W: 1, H: 1 }, r = this.rect, s = this.state;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.image || !this.field) return;
    const rect = [r.x / W * 2 - 1, 1 - (r.y + r.h) / H * 2, (r.x + r.w) / W * 2 - 1, 1 - r.y / H * 2];
    gl.useProgram(this.paint.prog);
    const u = this.paint.uniforms;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.textures.image); gl.uniform1i(u.uImage, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.textures.field); gl.uniform1i(u.uField, 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.textures.cluster); gl.uniform1i(u.uCluster, 2);
    gl.uniform4fv(u.uRect, rect);
    gl.uniform1f(u.uPlay, this.play); gl.uniform1f(u.uDim, s.dim); gl.uniform1f(u.uCarry, s.carry); gl.uniform1f(u.uLive, s.live);
    gl.uniform1f(u.uTime, this.clock); gl.uniform1f(u.uAspect, this.aspect); gl.uniform1f(u.uBars, this.bars);
    gl.uniform1f(u.uGrid, s.grid); gl.uniform1f(u.uSelAmt, s.selAmt); gl.uniform2fv(u.uSel, this.sel);
    gl.uniform1f(u.uFocusAmt, s.focusAmt); gl.uniform1f(u.uFocusCluster, this.focusCluster);
    gl.uniform2f(u.uSize, r.w, r.h); gl.uniform1f(u.uRadius, 6);
    const ripples = new Float32Array(48);
    this.ripples.forEach((ripple, k) => { if (ripple) ripples.set(ripple, k * 4); });
    gl.uniform4fv(u.uRipples, ripples);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.paintVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    const count = Math.min(MAX_SPRITES, this.sprites.length);
    if (!count) return;
    const data = this.spriteData;
    for (let k = 0; k < count; k++) {
      const sprite = this.sprites[k], t = sprite.age / sprite.life;
      const fade = sprite.slow ? Math.sin(Math.PI * Math.min(1, t)) : Math.pow(1 - t, 1.6);
      data.set([sprite.x, sprite.y, sprite.r, sprite.kind, sprite.color[0], sprite.color[1], sprite.color[2], sprite.alpha * fade], k * 8);
    }
    gl.useProgram(this.spark.prog);
    gl.uniform4fv(this.spark.uniforms.uRect, rect);
    gl.uniform1f(this.spark.uniforms.uAspect, this.aspect);
    gl.bindVertexArray(this.spriteVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, count * 8));
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }

  _render2d(view) {
    const c = this.ctx2d, r = this.rect;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.size.W, this.size.H);
    if (!this.element) return;
    c.save();
    c.beginPath(); c.roundRect(r.x, r.y, r.w, r.h, 6); c.clip();
    c.drawImage(this.element, r.x, r.y, r.w, r.h);
    if (view.active) {
      // Without shaders the reading is shown as a simple travelling veil.
      c.fillStyle = 'rgba(8,9,12,0.28)'; c.fillRect(r.x, r.y, r.w, r.h);
    }
    c.globalCompositeOperation = 'lighter';
    for (const sprite of this.sprites) {
      const t = sprite.age / sprite.life, fade = Math.pow(1 - t, 1.6) * sprite.alpha;
      const x = r.x + sprite.x * r.w, y = r.y + sprite.y * r.h, radius = Math.max(1, sprite.r * r.h);
      const rgb = sprite.color.map(v => Math.round(v * 255)).join(',');
      if (sprite.kind === RING) {
        c.strokeStyle = `rgba(${rgb},${fade})`; c.lineWidth = 2;
        c.beginPath(); c.arc(x, y, radius * 0.8, 0, Math.PI * 2); c.stroke();
      } else {
        const glow = c.createRadialGradient(x, y, 0, x, y, radius);
        glow.addColorStop(0, `rgba(${rgb},${fade})`); glow.addColorStop(1, `rgba(${rgb},0)`);
        c.fillStyle = glow; c.beginPath(); c.arc(x, y, radius, 0, Math.PI * 2); c.fill();
      }
    }
    c.restore();
  }
}
