// Dev probe: render gallery paintings to WAV in headless Chrome and measure them with ffmpeg.
// Needs puppeteer-core (not a project dependency): NODE_PATH=/path/to/node_modules node tools/render.mjs [outDir] [world] [ids...]
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const out = process.argv[2] || '/tmp/gl-out';
const world = process.argv[3] || 'native';
const ids = process.argv.slice(4).length ? process.argv.slice(4) : ['prism', 'mist', 'garden', 'live'];
fs.mkdirSync(out, { recursive: true });
const root = path.resolve(new URL('..', import.meta.url).pathname);
const server = spawn('python3', ['-m', 'http.server', '8791', '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
await new Promise(resolve => setTimeout(resolve, 700));
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/local/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', error => console.log('[pageerror]', error.message));
  page.on('console', message => { if (message.type() === 'error') console.log('[console]', message.text()); });
  await page.goto('http://127.0.0.1:8791/tools/bench.html');
  await page.waitForFunction(() => window.benchReady, { timeout: 15000 });
  for (const id of ids) {
    const result = await page.evaluate((pid, w) => window.bench.render(pid, { world: w }), id, world);
    const file = `${out}/${id}-${world}.wav`;
    fs.writeFileSync(file, Buffer.from(result.wav, 'base64'));
    delete result.wav;
    const summary = execFileSync('bash', ['-c', `ffmpeg -hide_banner -nostats -i "${file}" -af ebur128=peak=true -f null - 2>&1 | tail -12`], { encoding: 'utf8' });
    const loud = /I:\s+(-?[\d.]+) LUFS/.exec(summary)?.[1], range = /LRA:\s+([\d.]+) LU/.exec(summary)?.[1], peak = /Peak:\s+(-?[\d.]+) dBFS/.exec(summary)?.[1];
    const band = filterSpec => /mean_volume: (-?[\d.]+) dB/.exec(execFileSync('bash', ['-c', `ffmpeg -hide_banner -nostats -i "${file}" -af "${filterSpec},volumedetect" -f null - 2>&1`], { encoding: 'utf8' }))?.[1];
    const bands = [band('lowpass=f=160'), band('highpass=f=160,lowpass=f=640'), band('highpass=f=640,lowpass=f=2500'), band('highpass=f=2500')];
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-lavfi', 'showspectrumpic=s=1200x420:legend=0:scale=log:fscale=log:start=30:stop=16000', `${out}/${id}-${world}.png`]);
    console.log(`${id.padEnd(7)} ${world.padEnd(8)} ${result.key} ${result.tempo}BPM ${result.duration.toFixed(1)}s render ${result.renderMs}ms | I ${loud} LUFS  LRA ${range}  peak ${peak} dBFS | bands <160/640/2.5k/> ${bands.join(' ')} dB${result.pianoFallback ? ' (piano fallback)' : ''}`);
  }
} finally {
  await browser.close();
  server.kill();
}
