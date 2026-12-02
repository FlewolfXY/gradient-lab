// End-to-end probe: drives the real app in headless Chrome with real pointer and keyboard input.
//   NODE_PATH=/path/to/node_modules node tools/e2e.mjs [outDir] [--only=name,name]
// Needs puppeteer-core and Chrome; ffprobe is used when present. Serves the repo itself on a private port.
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const out = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '/tmp/gl-e2e';
const only = process.argv.find(a => a.startsWith('--only='))?.slice(7).split(',');
const root = path.resolve(new URL('..', import.meta.url).pathname);
const PORT = 8793, base = `http://127.0.0.1:${PORT}/`;
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(`${out}/downloads`, { recursive: true });

const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
await new Promise(resolve => setTimeout(resolve, 800));
const launch = () => puppeteer.launch({ executablePath: process.env.CHROME || '/usr/local/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let browser = await launch();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [], problems = [];
let page;

async function newPage({ mobile = false, url = base, before = null } = {}) {
  const p = await browser.newPage();
  p.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
  p.on('console', message => { if (message.type() === 'error') problems.push(`console: ${message.text()}`); });
  await p.setViewport(mobile ? { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { width: 1440, height: 900, deviceScaleFactor: 1 });
  const client = await p.createCDPSession();
  await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: `${out}/downloads` });
  if (before) await p.evaluateOnNewDocument(before);
  await p.goto(url, { waitUntil: 'networkidle0' });
  await ready(p);
  return p;
}
const ready = p => p.waitForFunction(() => window.__lab?.state?.piece && document.getElementById('frame').classList.contains('ready') && !document.getElementById('playBtn').disabled, { timeout: 30000 });
const st = (fn, ...args) => page.evaluate(fn, ...args);
const frameBox = () => st(() => { const r = document.getElementById('frame').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
async function tapPainting(fx, fy) { const b = await frameBox(); await page.mouse.click(b.x + b.w * fx, b.y + b.h * fy); }
async function dragPainting(points, steps = 6) {
  const b = await frameBox();
  await page.mouse.move(b.x + b.w * points[0][0], b.y + b.h * points[0][1]);
  await page.mouse.down();
  for (const [fx, fy] of points.slice(1)) await page.mouse.move(b.x + b.w * fx, b.y + b.h * fy, { steps });
  await page.mouse.up();
}
const clickText = (selector, text) => page.evaluate((sel, t) => {
  const el = [...document.querySelectorAll(sel)].find(n => n.textContent.trim().startsWith(t));
  if (!el) throw new Error(`no ${sel} starting with "${t}"`);
  el.click();
}, selector, text);
const snapshot = () => st(() => { const S = window.__lab.state; return JSON.stringify({ parts: S.piece.parts, bars: S.piece.bars, hand: S.piece.hand, marks: S.piece.marks, reading: S.piece.reading, cast: S.piece.cast, world: S.piece.world }); });
const ribbonPoint = (bar, yFrac, xFrac = 0.5) => st((b, yf, xf) => {
  const r = document.getElementById('ribbon').getBoundingClientRect(), rb = window.__lab.ribbon;
  return { x: r.x + (b + xf) * rb.barW - rb.scroll, y: r.y + r.height * yf };
}, bar, yFrac, xFrac);
const assert = (condition, message) => { if (!condition) throw new Error(message); };

async function step(name, run) {
  if (only && !only.includes(name)) return;
  const before = problems.length, started = Date.now();
  try {
    const note = await run();
    const fresh = problems.slice(before);
    if (fresh.length) throw new Error(`page reported: ${fresh.join(' | ')}`);
    results.push({ name, ok: true, note, ms: Date.now() - started });
    console.log(`  ok  ${name}${note ? ` — ${note}` : ''}`);
  } catch (error) {
    results.push({ name, ok: false, note: error.message });
    console.log(`FAIL  ${name} — ${error.message}`);
    try { await page.screenshot({ path: `${out}/fail-${name.replace(/\W+/g, '_')}.png` }); } catch { /* page may be gone */ }
  }
}

try {
  page = await newPage();

  await step('boot', async () => {
    const info = await st(() => ({ webgl: window.__lab.stage.webgl, invite: !document.getElementById('invite').hidden, tools: document.getElementById('tools').hidden,
      roles: window.__lab.state.piece.cast.map(p => p.role).join(','), bars: window.__lab.state.piece.bars.length, title: document.getElementById('capTitle').textContent }));
    assert(info.webgl, 'WebGL stage did not start');
    assert(info.invite && info.tools, 'invitation should show and tools stay hidden before the first touch');
    assert(info.bars === 16 && info.roles.split(',').length === 6, `unexpected cast ${info.roles}`);
    await page.screenshot({ path: `${out}/01-idle.png` });
    return `${info.title} · ${info.roles}`;
  });

  await step('first touch chooses the origin and starts the music', async () => {
    await tapPainting(0.3, 0.62);
    await page.waitForFunction(() => window.__lab.engine.playing, { timeout: 8000 });
    const info = await st(() => ({ focus: window.__lab.state.piece.reading.focus, invite: document.getElementById('invite').hidden, tools: !document.getElementById('tools').hidden, past: window.__lab.state.past.length }));
    assert(Math.abs(info.focus[0] - 0.3) < 0.02 && Math.abs(info.focus[1] - 0.62) < 0.02, `origin is ${info.focus}`);
    assert(info.invite && info.tools, 'invitation should hide and tools appear');
    assert(info.past === 0, 'choosing the first origin should not create an undo step');
  });

  await step('playback advances, notes bloom, the caption explains', async () => {
    const a = await st(() => window.__lab.engine.beat);
    await wait(2500);
    const info = await st(() => ({ beat: window.__lab.engine.beat, sprites: window.__lab.stage.sprites.length, line: document.getElementById('capLine').textContent, time: document.getElementById('timeRead').textContent }));
    assert(info.beat > a + 2, `beat went ${a} → ${info.beat}`);
    assert(info.sprites > 0, 'no note is drawn on the stage');
    assert(/第 \d+ 小节/.test(info.line), `caption is "${info.line}"`);
    await page.screenshot({ path: `${out}/02-playing.png` });
    return info.line.slice(0, 40);
  });

  await step('space pauses; dragging over the paused painting strums it', async () => {
    await page.keyboard.press('Space');
    await wait(250);
    const paused = await st(() => ({ playing: window.__lab.engine.playing, beat: window.__lab.engine.beat }));
    assert(!paused.playing, 'space did not pause');
    await st(() => { window.__touches = 0; const e = window.__lab.engine, old = e.touch.bind(e); e.touch = (...a) => { window.__touches++; return old(...a); }; });
    await dragPainting([[0.3, 0.62], [0.45, 0.5], [0.7, 0.35], [0.9, 0.2]], 10);
    const after = await st(() => ({ touches: window.__touches, beat: window.__lab.engine.beat, playing: window.__lab.engine.playing }));
    assert(after.touches >= 5, `only ${after.touches} notes were strummed`);
    assert(after.beat > paused.beat + 4 || after.beat < paused.beat - 4, 'the reading position did not follow the finger');
    assert(!after.playing, 'strumming should not start the transport');
    return `${after.touches} notes under the finger`;
  });

  await step('readings: scroll, undo/redo, reverse, chase the light', async () => {
    const ripple = await snapshot();
    await clickText('.reading', '卷轴');
    const lr = await st(() => ({ type: window.__lab.state.piece.reading.type, past: window.__lab.state.past.length }));
    assert(lr.type === 'lr' && lr.past === 1, `reading ${lr.type}, undo steps ${lr.past}`);
    assert(await snapshot() !== ripple, 'the notes did not change with the reading');
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
    assert(await snapshot() === ripple, 'undo did not restore the ripple reading exactly');
    await page.keyboard.down('Control'); await page.keyboard.down('Shift'); await page.keyboard.press('z'); await page.keyboard.up('Shift'); await page.keyboard.up('Control');
    assert(await st(() => window.__lab.state.piece.reading.type) === 'lr', 'redo failed');
    const forward = await st(() => JSON.stringify(window.__lab.state.piece.parts.lead[0]));
    await clickText('.reading', '⇄');
    const reversed = await st(() => ({ reverse: window.__lab.state.piece.reading.reverse, lead: JSON.stringify(window.__lab.state.piece.parts.lead[0]) }));
    assert(reversed.reverse && reversed.lead !== forward, 'reverse reading had no effect');
    await clickText('.reading', '追光');
    assert(await st(() => window.__lab.state.piece.reading.type) === 'light', 'chase-the-light not applied');
    await clickText('.reading', '⇄');
  });

  await step('ripple origin can be re-picked; a drawn line becomes the reading path', async () => {
    await clickText('.reading', '涟漪');
    await clickText('.reading', '涟漪');
    assert(await st(() => window.__lab.state.mode) === 'origin', 'origin mode did not start');
    await tapPainting(0.8, 0.3);
    const focus = await st(() => window.__lab.state.piece.reading.focus);
    assert(Math.abs(focus[0] - 0.8) < 0.02 && Math.abs(focus[1] - 0.3) < 0.02, `origin is ${focus}`);
    await clickText('.reading', '视线');
    assert(await st(() => window.__lab.state.mode) === 'path', 'path mode did not start');
    await dragPainting([[0.08, 0.85], [0.3, 0.55], [0.55, 0.6], [0.8, 0.3], [0.94, 0.12]], 8);
    await wait(300);
    const reading = await st(() => window.__lab.state.piece.reading);
    assert(reading.type === 'path' && reading.path.length >= 5, `reading is ${reading.type} with ${reading.path?.length} points`);
    assert(await st(() => window.__lab.engine.playing), 'the new path should start playing');
    await wait(1500);
    await page.screenshot({ path: `${out}/03-path.png` });
    await page.keyboard.press('Space');
    return `${reading.path.length} points`;
  });

  await step('bars: select, keep, say it another way, gestures, chord, restore', async () => {
    const head = await ribbonPoint(4, 0.08);
    await page.mouse.click(head.x, head.y);
    assert(JSON.stringify(await st(() => window.__lab.state.sel)) === '{"a":4,"b":4}', 'bar 5 was not selected');
    assert(await st(() => !document.getElementById('barActions').hidden), 'bar actions did not appear');
    const before = JSON.parse(await snapshot());
    await clickText('.act', '留住');
    assert(await st(() => window.__lab.state.piece.bars[4].lock), 'lock not set');
    await clickText('.act', '换个说法');
    assert(JSON.stringify(JSON.parse(await snapshot()).parts) === JSON.stringify(before.parts), 'a kept bar was rewritten');
    await clickText('.act', '已留住');
    await clickText('.act', '换个说法');
    const rolled = JSON.parse(await snapshot());
    assert(JSON.stringify(rolled.parts.lead[4]) !== JSON.stringify(before.parts.lead[4]), 'the bar did not change');
    for (const role of Object.keys(rolled.parts)) for (let b = 0; b < 16; b++) if (b !== 4) assert(JSON.stringify(rolled.parts[role][b]) === JSON.stringify(before.parts[role][b]), `${role} bar ${b + 1} changed too`);
    await page.keyboard.press('Space'); await wait(200); await page.keyboard.press('Space');     // the re-roll started playback; stop it
    const count = p => Object.values(p.parts).reduce((sum, bars) => sum + bars[4].length, 0);
    await clickText('.act', '留白');
    const sparse = JSON.parse(await snapshot());
    assert(sparse.bars[4].density === -1 && count(sparse) <= count(rolled), 'leaving space did not thin the bar');
    await clickText('.act', '响一点');
    assert(JSON.parse(await snapshot()).bars[4].dyn === 1.25, 'louder not applied');
    await clickText('.act', '和弦');
    await page.waitForSelector('#popover:not([hidden]) .item');
    const chosen = await st(() => { const items = [...document.querySelectorAll('#popover .item')]; const pick = items.find(i => !i.classList.contains('active') && !i.textContent.startsWith('听画的') && !i.textContent.startsWith(window.__lab.state.ctx.plan.bar[4].chord.label)); pick.click(); return pick.querySelector('span').textContent; });
    const chord = await st(() => ({ label: window.__lab.state.ctx.plan.bar[4].chord.label, chosen: window.__lab.state.ctx.plan.bar[4].chord.chosen, stored: window.__lab.state.piece.bars[4].chord }));
    assert(chord.chosen && chord.label === chosen && chord.stored, `chord is ${chord.label}, wanted ${chosen}`);
    await clickText('.act', '还原');
    const restored = JSON.parse(await snapshot());
    assert(restored.bars[4].density === 0 && restored.bars[4].dyn === 1 && restored.bars[4].chord === null, 'restore left tweaks behind');
    return `chord → ${chosen}`;
  });

  await step('keyboard: arrows move the selection, L keeps, R re-rolls, Esc lets go', async () => {
    await page.focus('#ribbon');
    await page.keyboard.press('ArrowRight');
    assert(JSON.stringify(await st(() => window.__lab.state.sel)) === '{"a":5,"b":5}', 'arrow did not move the selection');
    await page.keyboard.down('Shift'); await page.keyboard.press('ArrowRight'); await page.keyboard.up('Shift');
    assert(JSON.stringify(await st(() => window.__lab.state.sel)) === '{"a":5,"b":6}', 'shift+arrow did not extend');
    await page.keyboard.press('l');
    assert(await st(() => window.__lab.state.piece.bars[5].lock && window.__lab.state.piece.bars[6].lock), 'L did not keep the bars');
    await page.keyboard.press('l');
    const before = await st(() => JSON.stringify(window.__lab.state.piece.parts.lead[5]));
    await page.keyboard.press('r');
    assert(await st(() => JSON.stringify(window.__lab.state.piece.parts.lead[5])) !== before, 'R did not re-roll');
    await wait(150); if (await st(() => window.__lab.engine.playing)) await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    assert(await st(() => window.__lab.state.sel) === null, 'Esc did not clear the selection');
  });

  await step('notes: zoom in, drag a bead, add one, delete one, undo all', async () => {
    const start = await snapshot();
    const steps = await st(() => window.__lab.state.past.length);
    await page.click('#zoomBtn');
    await wait(200);
    assert(await st(() => document.getElementById('ribbon').getBoundingClientRect().height > 200), 'the score did not grow');
    const target = await st(() => {
      const rb = window.__lab.ribbon, S = window.__lab.state, r = document.getElementById('ribbon').getBoundingClientRect();
      rb.draw(window.__lab.engine.beat, false);
      const bar = Math.floor(rb.scroll / rb.barW) + 1, note = S.piece.parts.lead[bar][0];
      return { bar, p: note.p, x: r.x + rb._x(bar * 4 + note.t) + 6, y: r.y + rb._y(rb.g, note.p) + rb.g.row / 2, row: rb.g.row };
    });
    await page.mouse.move(target.x, target.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y - target.row * 3.2, { steps: 5 });
    await page.mouse.up();
    const moved = await st(bar => { const S = window.__lab.state; return { pitches: S.piece.parts.lead[bar].map(n => n.p), hand: S.piece.hand.lead[bar], picked: S.picked, scale: S.ctx.plan.bar[bar].chord.scale }; }, target.bar);
    assert(moved.hand, 'the bar was not marked as hand-edited');
    assert(moved.picked && moved.pitches[moved.picked.k] > target.p, `pitch did not rise: ${target.p} → ${moved.pitches}`);
    assert(moved.scale.includes(((moved.pitches[moved.picked.k] % 12) + 12) % 12), 'the dragged note left the scale');
    assert(await st(() => window.__lab.state.past.length) === steps + 1, 'one drag should be one undo step');
    const countBefore = await st(bar => window.__lab.state.piece.parts.lead[bar].length, target.bar);
    const empty = await st(bar => { const rb = window.__lab.ribbon, r = document.getElementById('ribbon').getBoundingClientRect(); return { x: r.x + rb._x(bar * 4 + 3.6), y: r.y + rb.g.rollTop + 6 }; }, target.bar);
    await page.mouse.click(empty.x, empty.y, { count: 2 });
    assert(await st(bar => window.__lab.state.piece.parts.lead[bar].length, target.bar) === countBefore + 1, 'double-click did not add a note');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Delete');
    assert(await st(bar => window.__lab.state.piece.parts.lead[bar].length, target.bar) === countBefore, 'Delete did not remove the note');
    await page.screenshot({ path: `${out}/04-zoom.png` });
    for (let k = 0; k < 6 && await st(() => window.__lab.state.past.length) > steps; k++) { await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control'); }
    assert(await snapshot() === start, 'undo did not return to the state before editing');
    await page.click('#zoomBtn');
  });

  await step('paint: dabs of sound, one stroke at a time', async () => {
    await page.click('.tool[data-tool="paint"]');
    await tapPainting(0.2, 0.2);
    await wait(100);
    const one = await st(() => window.__lab.state.piece.marks.map(m => m.role + ':' + m.p));
    assert(one.length === 1, `expected 1 mark, got ${one.length}`);
    await dragPainting([[0.4, 0.8], [0.5, 0.6], [0.6, 0.4], [0.7, 0.2]], 8);
    const many = await st(() => ({ marks: window.__lab.state.piece.marks, dots: document.getElementById('marks').children.length, roles: window.__lab.state.piece.cast.map(p => p.role) }));
    assert(many.marks.length >= 4 && many.dots === many.marks.length, `marks ${many.marks.length}, dots ${many.dots}`);
    const stroke = many.marks.filter(m => m.stroke === many.marks.at(-1).stroke);
    assert(stroke[0].p < stroke.at(-1).p || stroke[0].role !== stroke.at(-1).role, 'painting upward should climb in pitch within a voice');
    await page.click('#toolVoices .voice-pick:nth-child(2)');
    await tapPainting(0.9, 0.9);
    const forced = await st(() => window.__lab.state.piece.marks.at(-1).role);
    assert(forced === 'lead', `a chosen voice should be used, got ${forced}`);
    await page.click('#markUndo');
    await page.click('#markUndo');
    assert(await st(() => window.__lab.state.piece.marks.length) === 1, 'undoing strokes failed');
    await page.screenshot({ path: `${out}/05-paint.png` });
    await page.click('#markClear');
    assert(await st(() => window.__lab.state.piece.marks.length) === 0, 'clear failed');
    await page.click('.tool[data-tool="listen"]');
    return `${many.marks.length} dabs`;
  });

  await step('band: rest, solo, fader, another instrument, another world', async () => {
    await page.click('.player[data-role="mid"] .dot');
    assert(await st(() => window.__lab.state.piece.cast.find(p => p.role === 'mid').mute), 'mute failed');
    await page.click('.player[data-role="mid"] .dot');
    await page.click('.player[data-role="lead"] .solo');
    assert(await st(() => window.__lab.state.solo) === 'lead', 'solo failed');
    await page.click('.player[data-role="lead"] .solo');
    await st(() => { const s = document.querySelector('.player[data-role="mass"] input'); s.value = 40; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); });
    assert(await st(() => window.__lab.state.piece.cast.find(p => p.role === 'mass').volume) === 0.4, 'fader failed');
    await page.click('.player[data-role="lead"] .timbre');
    await page.waitForSelector('#popover:not([hidden]) .item');
    await clickText('#popover .item', '口哨');
    assert(await st(() => window.__lab.state.piece.cast.find(p => p.role === 'lead').timbre) === 'flute', 'timbre failed');
    await clickText('.world', '冰蓝透明');
    assert(await st(() => window.__lab.state.piece.world === 'ice' && window.__lab.engine.mix.world === 'ice'), 'world failed');
    await page.hover('.player[data-role="accent"]');
    await wait(400);
    await page.screenshot({ path: `${out}/06-focus-colour.png` });
    await page.mouse.move(10, 300);
    await clickText('.world', '原色');
  });

  await step('another colour takes the lead, and can hand it back', async () => {
    const before = await st(() => ({ lead: window.__lab.state.piece.cast.find(p => p.role === 'lead').name, mid: window.__lab.state.piece.cast.find(p => p.role === 'mid').name, melody: JSON.stringify(window.__lab.state.piece.parts.lead) }));
    await page.click('.player[data-role="mid"] [data-lead]');
    const after = await st(() => ({ lead: window.__lab.state.piece.cast.find(p => p.role === 'lead').name, chosen: window.__lab.state.piece.lead, melody: JSON.stringify(window.__lab.state.piece.parts.lead), names: window.__lab.state.piece.cast.map(p => p.name) }));
    assert(after.lead === before.mid && after.chosen !== null, `lead is ${after.lead}, expected ${before.mid}`);
    assert(after.melody !== before.melody && new Set(after.names).size === after.names.length, 'the band was not re-dealt');
    await page.click('.player[data-role="lead"] [data-lead]');
    const back = await st(() => ({ lead: window.__lab.state.piece.cast.find(p => p.role === 'lead').name, chosen: window.__lab.state.piece.lead, melody: JSON.stringify(window.__lab.state.piece.parts.lead) }));
    assert(back.lead === before.lead && back.chosen === null && back.melody === before.melody, 'handing the lead back did not restore the piece');
    return `${before.lead} → ${after.lead} → ${back.lead}`;
  });

  await step('tune: mode, tempo, bar count', async () => {
    const before = await st(() => ({ mode: window.__lab.state.ctx.plan.mode, lead: JSON.stringify(window.__lab.state.piece.parts.lead) }));
    await page.click('#tuneBtn');
    await page.waitForSelector('#popover:not([hidden])');
    await clickText('#popover [data-k="mode"] button', before.mode === 'major' ? '小调' : '大调');
    const after = await st(() => ({ mode: window.__lab.state.ctx.plan.mode, lead: JSON.stringify(window.__lab.state.piece.parts.lead), key: window.__lab.state.ctx.plan.key, label: document.getElementById('tuneLabel').textContent }));
    assert(after.mode !== before.mode && after.lead !== before.lead && after.label.includes(after.key), 'mode change failed');
    await st(() => { const s = document.getElementById('tuneSlider'); s.value = 120; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); });
    assert(await st(() => window.__lab.state.ctx.plan.tempo === 120 && window.__lab.engine.tempo === 120), 'tempo failed');
    await page.click('#tuneBtn');
    await page.waitForSelector('#popover:not([hidden])');
    await clickText('#popover [data-k="bars"] button', '8 小节');
    assert(await st(() => window.__lab.state.piece.bars.length === 8 && window.__lab.state.piece.parts.lead.length === 8 && window.__lab.engine.total === 32), 'bar count failed');
    await page.keyboard.press('Escape');
    return after.key;
  });

  await step('take away: MIDI, WAV, postcard, project file', async () => {
    await page.click('#openTake');
    await page.waitForSelector('#sheet[open] .take');
    await clickText('#sheet .act', '全部声部');
    await clickText('#sheet .act', '开头 30 秒');
    await page.waitForSelector('#sheet audio', { timeout: 90000 });
    await clickText('#sheet .act', '保存30秒');
    await clickText('#sheet .act', '做一张');
    await page.waitForSelector('#sheet .take img', { timeout: 20000 });
    await clickText('#sheet .act', '保存明信片');
    await clickText('#sheet .take:last-child .act', '导出');
    await wait(1500);
    await page.screenshot({ path: `${out}/07-take.png` });
    const files = fs.readdirSync(`${out}/downloads`);
    const find = ext => files.find(f => f.endsWith(ext));
    assert(find('.mid') && find('.wav') && find('.png') && find('.gradientlab.json'), `downloads: ${files.join(', ')}`);
    const midi = fs.readFileSync(`${out}/downloads/${find('.mid')}`);
    assert(midi.subarray(0, 4).toString() === 'MThd' && midi.length > 600, 'MIDI file is malformed');
    const wav = fs.readFileSync(`${out}/downloads/${find('.wav')}`);
    assert(wav.subarray(0, 4).toString() === 'RIFF' && Math.abs(wav.length - (44 + 30 * 44100 * 4)) < 8, `WAV is ${wav.length} bytes`);
    let peak = 0;
    for (let i = 44; i < wav.length - 1; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
    assert(peak > 3000 && peak < 32767, `WAV peak is ${peak}`);
    assert(fs.statSync(`${out}/downloads/${find('.png')}`).size > 200000, 'postcard is too small to be real');
    fs.copyFileSync(`${out}/downloads/${find('.png')}`, `${out}/postcard.png`);
    const project = JSON.parse(fs.readFileSync(`${out}/downloads/${find('.gradientlab.json')}`, 'utf8'));
    assert(project.format === 'gradient-lab-project' && project.piece.parts.lead.length === 8, 'project file is malformed');
    return `wav peak ${(20 * Math.log10(peak / 32768)).toFixed(1)} dBFS, midi ${midi.length} B`;
  });

  await step('take away: a video with picture and sound', async () => {
    await clickText('#sheet .act', '录一遍');
    await page.waitForSelector('#sheet video', { timeout: 120000 });
    await clickText('#sheet .act', '保存视频');
    await wait(2500);
    const file = fs.readdirSync(`${out}/downloads`).find(f => /\.(webm|mp4)$/.test(f));
    assert(file, 'no video was saved');
    const size = fs.statSync(`${out}/downloads/${file}`).size;
    let streams = 'ffprobe unavailable';
    try {
      streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height', '-of', 'csv=p=0', `${out}/downloads/${file}`], { encoding: 'utf8' }).trim().replace(/\n/g, ' | ');
      assert(/video/.test(streams) && /audio/.test(streams), `streams: ${streams}`);
      const volume = execFileSync('bash', ['-c', `ffmpeg -hide_banner -nostats -i "${out}/downloads/${file}" -af volumedetect -vn -f null - 2>&1 | grep mean_volume`], { encoding: 'utf8' });
      const mean = Number(/mean_volume: (-?[\d.]+)/.exec(volume)?.[1]);
      assert(mean > -45, `the video's sound is nearly silent (${mean} dB)`);
      execFileSync('bash', ['-c', `ffmpeg -hide_banner -loglevel error -y -ss 5 -i "${out}/downloads/${file}" -frames:v 1 "${out}/video-frame.png"`]);
      streams += ` | mean ${mean} dB`;
    } catch (error) { if (!/ENOENT/.test(String(error))) throw error; }
    fs.copyFileSync(`${out}/downloads/${file}`, `${out}/${file}`);
    assert(await st(() => window.__lab.engine.loop === true && !window.__lab.state.busy), 'the transport was not handed back after recording');
    await page.click('#sheetClose');
    return `${file} ${(size / 1048576).toFixed(1)} MB · ${streams}`;
  });

  await step('gallery: another painting is another band', async () => {
    const before = await st(() => ({ key: window.__lab.state.ctx.plan.key, names: window.__lab.state.piece.cast.map(p => p.name).join() }));
    await page.click('#openGallery');
    await page.waitForSelector('#sheet[open] .thumb');
    await clickText('#sheet .thumb', 'LIVE');
    await page.waitForFunction(() => window.__lab.state.piece.image.id === 'live' && document.getElementById('frame').classList.contains('ready'), { timeout: 20000 });
    await wait(600);
    const after = await st(() => ({ names: window.__lab.state.piece.cast.map(p => p.name).join(), tempo: window.__lab.state.ctx.plan.tempo, past: window.__lab.state.past.length, invite: !document.getElementById('invite').hidden, strokes: window.__lab.state.piece.parts.stroke.flat().length }));
    assert(after.names !== before.names && after.past === 0 && after.invite, 'the new painting did not start fresh');
    // The edited piece that left the stage must not be lost: it is kept on the shelf automatically.
    const kept = await st(async () => { const db = await import('./src/store/db.js'); return (await db.listPieces()).map(e => ({ auto: Boolean(e.auto), title: e.piece.title, bars: e.piece.bars.length, world: e.piece.world })); });
    assert(kept.length === 1 && kept[0].auto && kept[0].title === '棱镜' && kept[0].bars === 8, `shelf after leaving an edited piece: ${JSON.stringify(kept)}`);
    assert((await st(() => document.getElementById('toast').textContent)).includes('已替你留在小曲集里'), 'no word that the outgoing piece was kept');
    assert(after.tempo >= 96 && after.strokes > 50, `LIVE should be fast and percussive (tempo ${after.tempo}, ${after.strokes} strokes)`);
    await tapPainting(0.5, 0.5); await wait(3000);
    await page.screenshot({ path: `${out}/08-live.png` });
    await page.keyboard.press('Space');
    return `${after.names} · ${after.tempo} BPM`;
  });

  await step('bring your own picture', async () => {
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 900; canvas.height = 600;
      const c = canvas.getContext('2d');
      const sky = c.createLinearGradient(0, 0, 0, 600); sky.addColorStop(0, '#f7b267'); sky.addColorStop(0.55, '#f4845f'); sky.addColorStop(1, '#3d2c5e');
      c.fillStyle = sky; c.fillRect(0, 0, 900, 600);
      c.fillStyle = '#fff3c4'; c.beginPath(); c.arc(640, 250, 70, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#1b1530'; c.beginPath(); c.moveTo(0, 600); c.lineTo(0, 430); c.lineTo(220, 330); c.lineTo(420, 450); c.lineTo(620, 380); c.lineTo(900, 470); c.lineTo(900, 600); c.fill();
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], '傍晚的山.png', { type: 'image/png' }));
      const input = document.getElementById('fileInput');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(() => window.__lab.state.piece.image.kind === 'upload' && document.getElementById('frame').classList.contains('ready'), { timeout: 20000 });
    const info = await st(() => ({ title: window.__lab.state.piece.title, src: window.__lab.state.src.slice(0, 22), key: window.__lab.state.ctx.plan.key, names: window.__lab.state.piece.cast.map(p => p.name).join(' '), hash: location.hash }));
    assert(info.title === '傍晚的山' && info.src.startsWith('data:image/jpeg'), `upload opened as ${info.title} / ${info.src}`);
    await tapPainting(0.7, 0.4); await wait(2500);
    assert(await st(() => window.__lab.engine.playing), 'the uploaded picture does not play');
    await page.screenshot({ path: `${out}/09-upload.png` });
    await page.keyboard.press('Space');
    await page.click('#openTake');
    await page.waitForSelector('#sheet[open] .take');
    assert(await st(() => ![...document.querySelectorAll('#sheet .act')].some(b => b.textContent === '复制链接')), 'an upload must not offer a share link');
    await page.click('#sheetClose');
    return `${info.key} · ${info.names}`;
  });

  let shelfId = null, shelfParts = null;
  await step('shelf: keep, reopen exactly, delete with undo', async () => {
    const head = await ribbonPoint(2, 0.08);
    await page.mouse.click(head.x, head.y);
    await clickText('.act', '留住');
    await page.click('.tool[data-tool="paint"]'); await tapPainting(0.2, 0.3); await page.click('.tool[data-tool="listen"]');
    shelfParts = await snapshot();
    shelfId = await st(() => window.__lab.state.piece.id);
    await page.click('#openShelf');
    await page.waitForSelector('#sheet[open] .big-btn');
    await clickText('#sheet .big-btn', '把现在这首收进小曲集');
    await page.waitForFunction(() => [...document.querySelectorAll('#sheet .thumb')].filter(t => !t.textContent.includes('自动留下的')).length === 1, { timeout: 8000 });
    await page.click('#sheetClose');
    await page.click('#openGallery'); await page.waitForSelector('#sheet[open] .thumb'); await clickText('#sheet .thumb', '蓝雾');
    await page.waitForFunction(() => window.__lab.state.piece.image.id === 'mist' && document.getElementById('frame').classList.contains('ready'), { timeout: 20000 });
    await page.click('#openShelf');
    await page.waitForSelector('#sheet[open] .thumb');
    const autos = await st(() => [...document.querySelectorAll('#sheet .thumb')].filter(t => t.textContent.includes('自动留下的')).length);
    await st(() => [...document.querySelectorAll('#sheet .thumb')].find(t => !t.textContent.includes('自动留下的')).click());
    await page.waitForFunction(id => window.__lab.state.piece.id === id && document.getElementById('frame').classList.contains('ready'), { timeout: 20000 }, shelfId);
    assert(await snapshot() === shelfParts, 'the piece from the shelf is not identical to what was kept');
    assert(await st(() => window.__lab.state.piece.bars[2].lock && window.__lab.state.piece.marks.length === 1), 'lock or mark was lost');
    await page.click('#openShelf');
    await page.waitForSelector('#sheet[open] .thumb .x');
    await page.screenshot({ path: `${out}/10-shelf.png` });
    const explicit = () => st(() => [...document.querySelectorAll('#sheet .thumb')].filter(t => !t.textContent.includes('自动留下的')).length);
    await st(() => [...document.querySelectorAll('#sheet .thumb')].find(t => !t.textContent.includes('自动留下的')).querySelector('.x').click());
    await page.waitForFunction(() => [...document.querySelectorAll('#sheet .thumb')].filter(t => !t.textContent.includes('自动留下的')).length === 0, { timeout: 8000 });
    await clickText('#toast button', '撤销');
    await page.waitForFunction(() => [...document.querySelectorAll('#sheet .thumb')].filter(t => !t.textContent.includes('自动留下的')).length === 1, { timeout: 8000 });
    assert(await explicit() === 1, 'undoing the delete did not bring the piece back');
    assert(autos >= 1, 'automatic keeps should be listed on the shelf');
    await page.click('#sheetClose');
    // An untouched piece opened from the shelf is already safe: leaving it must not add another copy.
    const count = () => st(async () => { const db = await import('./src/store/db.js'); return (await db.listPieces()).length; });
    const beforeLeaving = await count();
    await page.click('#openGallery'); await page.waitForSelector('#sheet[open] .thumb'); await clickText('#sheet .thumb', '棱镜');
    await page.waitForFunction(() => window.__lab.state.piece.image.id === 'prism' && document.getElementById('frame').classList.contains('ready'), { timeout: 20000 });
    assert(await count() === beforeLeaving, 'an unchanged shelf piece was copied again');
    await page.click('#openShelf'); await page.waitForSelector('#sheet[open] .thumb');
    await st(() => [...document.querySelectorAll('#sheet .thumb')].find(t => !t.textContent.includes('自动留下的')).click());
    await page.waitForFunction(id => window.__lab.state.piece.id === id && document.getElementById('frame').classList.contains('ready'), { timeout: 20000 }, shelfId);
  });

  await step('a reload brings back exactly what was on the stage', async () => {
    await wait(900);                                   // let the session save settle
    await page.reload({ waitUntil: 'networkidle0' });
    await ready(page);
    assert(await st(() => window.__lab.state.piece.id) === shelfId, 'a different piece came back');
    assert(await snapshot() === shelfParts, 'the restored piece differs from the one before the reload');
    assert(await st(() => window.__lab.state.piece.image.kind === 'upload' && window.__lab.state.src.startsWith('data:image/jpeg')), 'the uploaded picture did not come back');
  });

  await step('project file: export, then open it in a clean browser', async () => {
    const file = fs.readdirSync(`${out}/downloads`).find(f => f.endsWith('.gradientlab.json'));
    fs.rmSync(`${out}/downloads/${file}`);
    await page.click('#openShelf');
    await page.waitForSelector('#sheet[open] .big-btn');
    await clickText('#sheet .big-btn', '导出这首的工程文件');
    await wait(1200);
    await page.click('#sheetClose');
    const exported = fs.readdirSync(`${out}/downloads`).find(f => f.endsWith('.gradientlab.json'));
    assert(exported, 'the project file was not saved');
    const context = await browser.createBrowserContext();
    const clean = await context.newPage();
    clean.on('pageerror', error => problems.push(`pageerror(clean): ${error.message}`));
    await clean.goto(base, { waitUntil: 'networkidle0' });
    await ready(clean);
    assert(await clean.evaluate(() => window.__lab.state.piece.image.kind) === 'gallery', 'a clean browser should start with the gallery');
    await clean.click('#openShelf');
    await clean.waitForSelector('#sheet[open] .big-btn');
    const input = await clean.$('#pieceInput');
    await input.uploadFile(`${out}/downloads/${exported}`);
    await clean.waitForFunction(id => window.__lab.state.piece.id === id && document.getElementById('frame').classList.contains('ready'), { timeout: 20000 }, shelfId);
    const opened = await clean.evaluate(() => { const S = window.__lab.state; return JSON.stringify({ parts: S.piece.parts, bars: S.piece.bars, hand: S.piece.hand, marks: S.piece.marks, reading: S.piece.reading, cast: S.piece.cast, world: S.piece.world }); });
    assert(opened === shelfParts, 'the project file did not reproduce the piece');
    await context.close();
  });

  await step('share link: the same piece opens from a link', async () => {
    await page.click('#openGallery'); await page.waitForSelector('#sheet[open] .thumb'); await clickText('#sheet .thumb', '花园');
    await page.waitForFunction(() => window.__lab.state.piece.image.id === 'garden' && document.getElementById('frame').classList.contains('ready'), { timeout: 20000 });
    await tapPainting(0.62, 0.4); await wait(500); await page.keyboard.press('Space');
    const head = await ribbonPoint(7, 0.08);
    await page.mouse.click(head.x, head.y);
    await clickText('.act', '换个说法'); await wait(200); if (await st(() => window.__lab.engine.playing)) await page.keyboard.press('Space');
    await clickText('.act', '更满');
    await page.click('.tool[data-tool="paint"]'); await tapPainting(0.3, 0.3); await page.click('.tool[data-tool="listen"]');
    await clickText('.world', '潮湿森林');
    const mine = await snapshot();
    const context = browser.defaultBrowserContext();
    await context.overridePermissions(base, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
    await page.click('#openTake'); await page.waitForSelector('#sheet[open] .take');
    await clickText('#sheet .act', '复制链接');
    await wait(300);
    const url = await st(() => location.href);
    assert(/#s=[\w-]+$/.test(url), `the address is ${url.slice(0, 80)}`);
    await page.click('#sheetClose');
    const other = await browser.createBrowserContext();
    const guest = await other.newPage();
    guest.on('pageerror', error => problems.push(`pageerror(guest): ${error.message}`));
    await guest.goto(url, { waitUntil: 'networkidle0' });
    await ready(guest);
    const theirs = await guest.evaluate(() => { const S = window.__lab.state; return JSON.stringify({ parts: S.piece.parts, bars: S.piece.bars, hand: S.piece.hand, marks: S.piece.marks, reading: S.piece.reading, cast: S.piece.cast, world: S.piece.world }); });
    assert(theirs === mine, 'the linked piece is not the same piece');
    await other.close();
    return `${url.length} characters`;
  });

  await step('reading notes explain every bar', async () => {
    await page.click('#openNotes');
    await page.waitForSelector('#sheet[open] .table');
    const info = await st(() => ({ rows: document.querySelectorAll('#sheet .table')[1].querySelectorAll('tbody tr').length, cast: document.querySelectorAll('#sheet .table')[0].querySelectorAll('tbody tr').length, facts: document.querySelectorAll('#sheet .kv dt').length }));
    assert(info.rows === 16 && info.cast === 6 && info.facts >= 4, JSON.stringify(info));
    await page.screenshot({ path: `${out}/11-notes.png` });
    await page.click('#sheetClose');
  });

  await step('long play: two full passes without drift or stuck state', async () => {
    await st(() => { const lab = window.__lab; lab.state.sel = null; });
    await page.click('#tuneBtn'); await page.waitForSelector('#popover:not([hidden])');
    await clickText('#popover [data-k="bars"] button', '8 小节');
    await st(() => { const s = document.getElementById('tuneSlider'); s.value = 140; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await page.keyboard.press('Escape');
    await st(() => { window.__fired = 0; const e = window.__lab.engine, old = e.drain.bind(e); e.drain = () => { const due = old(); window.__fired += due.length; return due; }; });
    await page.click('#restartBtn');
    await page.keyboard.press('Space');
    const seconds = 8 * 4 * 60 / 140;
    await wait((seconds * 2 + 1) * 1000);
    const info = await st(() => ({ playing: window.__lab.engine.playing, fired: window.__fired, notes: window.__lab.engine.song.events.length, sprites: window.__lab.stage.sprites.length }));
    assert(info.playing, 'playback stopped by itself');
    const expected = info.notes * 2;
    assert(info.fired > expected * 0.9 && info.fired < expected * 1.25, `heard ${info.fired} notes in two passes of ${info.notes}`);
    assert(info.sprites < 480, 'stage sprites are piling up');
    await page.keyboard.press('Space');
    return `${info.fired} notes over two passes of ${info.notes}`;
  });

  await page.close();

  page = await newPage({ mobile: true });
  await step('phone: touch to play, band popover, sheets fit', async () => {
    const b = await frameBox();
    await page.touchscreen.tap(b.x + b.w * 0.4, b.y + b.h * 0.5);
    await page.waitForFunction(() => window.__lab.engine.playing, { timeout: 8000 });
    await wait(1500);
    const layout = await st(() => {
      const box = id => { const r = document.getElementById(id).getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.bottom }; };
      return { vw: innerWidth, vh: innerHeight, frame: box('frame'), deck: box('deck'), band: box('band'), scroll: document.documentElement.scrollHeight };
    });
    assert(layout.frame.width > layout.vw * 0.8, 'the painting is too small on a phone');
    assert(layout.deck.bottom <= layout.vh + 1 && layout.scroll <= layout.vh + 1, 'the page overflows the phone screen');
    const who = await st(() => { const r = document.querySelector('.player .who').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.touchscreen.tap(who.x, who.y);
    await page.waitForSelector('#popover:not([hidden]) input[type=range]', { timeout: 4000 });
    await page.screenshot({ path: `${out}/12-phone-band.png` });
    await page.keyboard.press('Escape');
    await st(() => document.getElementById('openTake').click());
    await page.waitForSelector('#sheet[open] .take');
    await page.waitForFunction(() => document.getElementById('sheet').getAnimations().length === 0, { timeout: 5000 });   // let the sheet finish sliding in
    const sheet = await st(() => { const r = document.getElementById('sheet').getBoundingClientRect(); return { width: r.width, top: r.top, bottom: r.bottom }; });
    assert(sheet.width === layout.vw && sheet.bottom <= layout.vh + 1 && sheet.top >= 0, 'the sheet does not fit the phone');
    await page.screenshot({ path: `${out}/13-phone-take.png` });
    await st(() => document.getElementById('sheetClose').click());
    await st(() => document.getElementById('zoomBtn').click());
    await wait(300);
    await page.screenshot({ path: `${out}/14-phone-zoom.png` });
    const zoomed = await st(() => ({ deckBottom: document.getElementById('deck').getBoundingClientRect().bottom, frame: document.getElementById('frame').getBoundingClientRect().height, vh: innerHeight }));
    assert(zoomed.deckBottom <= zoomed.vh + 1 && zoomed.frame > 120, `zoomed score pushes the page: deck ${zoomed.deckBottom}, frame ${zoomed.frame}`);
  });
  await page.close();

  page = await newPage({ before: () => { const original = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (type, ...rest) { return type === 'webgl2' ? null : original.call(this, type, ...rest); }; } });
  await step('without WebGL the painting still plays', async () => {
    assert(await st(() => window.__lab.stage.webgl) === false, 'the fallback was not used');
    await tapPainting(0.5, 0.5);
    await page.waitForFunction(() => window.__lab.engine.playing, { timeout: 8000 });
    await wait(1500);
    assert(await st(() => window.__lab.engine.beat > 1 && window.__lab.stage.sprites.length > 0), 'nothing is happening on the fallback stage');
    await page.screenshot({ path: `${out}/15-fallback.png` });
  });
  await page.close();
} finally {
  await browser.close();
  server.kill();
}
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed${failed.length ? `; failed: ${failed.map(f => f.name).join('; ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
