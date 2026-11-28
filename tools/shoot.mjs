// Dev probe: drive the real app in headless Chrome and take screenshots.
// NODE_PATH=/path/to/node_modules node tools/shoot.mjs [outDir] [--mobile]
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const out = process.argv[2] || '/tmp/gl-shots';
const mobile = process.argv.includes('--mobile');
const base = process.env.LAB_URL || 'http://127.0.0.1:8080/';
fs.mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/local/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'] });
const page = await browser.newPage();
const problems = [];
page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') problems.push(`${message.type()}: ${message.text()}`); });
page.on('requestfailed', request => problems.push(`requestfailed: ${request.url()}`));
await page.setViewport(mobile ? { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { width: 1440, height: 900, deviceScaleFactor: 1 });
const tag = mobile ? 'mobile' : 'desktop';
const shot = name => page.screenshot({ path: `${out}/${tag}-${name}.png` });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
await page.goto(base, { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__lab?.state?.piece && document.getElementById('frame').classList.contains('ready'), { timeout: 20000 });
await wait(900);
await shot('1-idle');
const box = await page.evaluate(() => { const r = document.getElementById('frame').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const tap = async (fx, fy) => { if (mobile) await page.touchscreen.tap(box.x + box.w * fx, box.y + box.h * fy); else await page.mouse.click(box.x + box.w * fx, box.y + box.h * fy); };
await tap(0.3, 0.62);
await wait(2600);
await shot('2-playing');
await wait(9000);
await shot('3-later');
const info = await page.evaluate(() => { const S = window.__lab.state, e = window.__lab.engine; return { webgl: window.__lab.stage.webgl, playing: e.playing, beat: +e.beat.toFixed(2), key: S.ctx.plan.key, tempo: S.ctx.plan.tempo, focus: S.piece.reading.focus, cast: S.piece.cast.map(p => p.name + ':' + p.role).join(' '), sprites: window.__lab.stage.sprites.length, caption: document.getElementById('capLine').textContent.slice(0, 90) }; });
console.log(JSON.stringify(info));
console.log(problems.length ? problems.slice(0, 12).join('\n') : 'no console problems');
await browser.close();
