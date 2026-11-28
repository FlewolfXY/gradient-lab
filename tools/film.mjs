// Dev tool: film one pass of a gallery painting frame by frame (smooth on any machine) and mux it with
// the offline-rendered sound. Used to make demo videos on machines without a GPU; the app's own
// "带走 → 视频" records in real time instead.
//   NODE_PATH=/path/to/node_modules node tools/film.mjs <painting id> <out.mp4> [--world=ice] [--reading=lr] [--fps=30]
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const [id = 'prism', outFile = '/tmp/film.mp4'] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const option = (name, fallback) => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const fps = Number(option('fps', 30)), world = option('world', 'native'), reading = option('reading', 'ripple');
const focus = option('focus', null)?.split(',').map(Number);
const root = path.resolve(new URL('..', import.meta.url).pathname);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-film-'));
const PORT = 8795;
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
await new Promise(resolve => setTimeout(resolve, 700));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/local/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', error => console.log('[pageerror]', error.message));
  await page.setViewport({ width: 1500, height: 1300, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle0' });
  const ready = () => page.waitForFunction(() => window.__lab?.state?.piece && document.getElementById('frame').classList.contains('ready'), { timeout: 30000 });
  await ready();
  await page.evaluate(pid => window.__lab.openGalleryPainting(pid), id);
  await page.waitForFunction(pid => window.__lab.state.piece.image.id === pid && document.getElementById('frame').classList.contains('ready'), { timeout: 30000 }, id);
  const info = await page.evaluate(async (w, type, origin) => {
    const lab = window.__lab, { changeReading } = await import('./src/core/piece.js');
    const S = lab.state;
    const made = changeReading({ ...S.piece, world: w }, S.image, S.palette, { reading: { type, ...(origin ? { focus: origin } : {}) } });
    lab.commit(made.piece, made.ctx);
    const { renderPiece } = await import('./src/audio/engine.js'), { encodeWav } = await import('./src/core/wav.js');
    const audio = await renderPiece(lab.state.piece, lab.state.ctx, { loops: 1, tail: 4 });
    const bytes = encodeWav(audio.channels, audio.sampleRate);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { size: lab.film.begin(), tempo: lab.engine.tempo, total: lab.engine.total, wav: btoa(binary), key: lab.state.ctx.plan.key, title: lab.state.piece.title };
  }, world, reading, focus);
  fs.writeFileSync(`${work}/sound.wav`, Buffer.from(info.wav, 'base64'));
  const lead = 0.6, music = info.total * 60 / info.tempo, tail = 4, frames = Math.ceil((lead + music + tail) * fps);
  console.log(`${info.title} · ${info.key} · ${info.tempo} BPM · ${info.size} · ${frames} frames`);
  for (let i = 0; i < frames; i++) {
    const t = i / fps, beat = Math.min(info.total, Math.max(-0.001, (t - lead) * info.tempo / 60));
    const active = t >= lead && t < lead + music + 0.8;       // afterwards the whole painting comes back to full light
    const url = await page.evaluate((b, dt, a) => window.__lab.film.frame(b, dt, a), beat, 1 / fps, active);
    fs.writeFileSync(`${work}/f${String(i).padStart(5, '0')}.jpg`, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
    if (i % 150 === 0) console.log(`  frame ${i}/${frames}`);
  }
  await page.evaluate(() => window.__lab.film.end());
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', `${work}/f%05d.jpg`, '-itsoffset', String(lead), '-i', `${work}/sound.wav`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '19', '-preset', 'medium', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', outFile]);
  console.log(`wrote ${outFile} (${(fs.statSync(outFile).size / 1048576).toFixed(1)} MB)`);
} finally {
  await browser.close();
  server.kill();
  fs.rmSync(work, { recursive: true, force: true });
}
