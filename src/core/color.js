/* Colour maths and the painter-facing names of colours. */

export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 1e-9) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, mx > 1e-9 ? d / mx : 0, mx];
}

export function hsvToRgb(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0]; else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x]; else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c]; else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

const srgbToLinear = c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const linearToSrgb = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const labF = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
const labInv = t => (t > 0.206893 ? t * t * t : (t - 16 / 116) / 7.787);

/** sRGB (0–255) → CIE L*a*b* (D65). */
export function rgbToLab(r, g, b) {
  const R = srgbToLinear(r / 255), G = srgbToLinear(g / 255), B = srgbToLinear(b / 255);
  const x = labF((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const y = labF(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const z = labF((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function labToRgb(L, a, b) {
  const y = (L + 16) / 116, x = a / 500 + y, z = y - b / 200;
  const X = labInv(x) * 0.95047, Y = labInv(y), Z = labInv(z) * 1.08883;
  const R = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  const G = -0.969266 * X + 1.8760108 * Y + 0.041556 * Z;
  const B = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
  return [R, G, B].map(c => Math.round(Math.max(0, Math.min(1, linearToSrgb(c))) * 255));
}

export const labChroma = lab => Math.hypot(lab[1], lab[2]);
export const labHue = lab => (Math.atan2(lab[2], lab[1]) * 180 / Math.PI + 360) % 360;
export const deltaE = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
export const rgbToHex = ([r, g, b]) => '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const rgbCss = ([r, g, b], alpha = 1) => (alpha >= 1 ? `rgb(${r | 0},${g | 0},${b | 0})` : `rgba(${r | 0},${g | 0},${b | 0},${alpha})`);

/*
 * Traditional Chinese colour names. A painter reads "月白 · 群青 · 藤黄" the way a
 * musician reads instrument names, so every voice in the band is called by the
 * name of its colour. Values follow the commonly circulated 中国传统色 table;
 * the name shown is the nearest entry in Lab space, i.e. an approximation.
 */
const NAMED = [
  ['月白', '#d6ecf0'], ['霜色', '#e9f1f6'], ['雪白', '#f0fcff'], ['象牙白', '#fffbf0'], ['鱼肚白', '#fcefe8'],
  ['荼白', '#f3f9f1'], ['缟', '#f2ecde'], ['牙色', '#eedeb0'], ['银白', '#e9e7ef'], ['铅白', '#f0f0f4'],
  ['苍白', '#d1d9e0'], ['花白', '#c2ccd0'], ['老银', '#bacac6'], ['蟹壳青', '#bbcdc5'], ['鸭卵青', '#e0eee8'],
  ['水蓝', '#d2f0f4'], ['淡青', '#d3e0f3'], ['水绿', '#d4f2e7'], ['青白', '#c0ebd7'], ['水红', '#f3d3e7'],
  ['藕色', '#edd1d8'], ['藕荷', '#e4c6d0'], ['粉红', '#ffb3a7'], ['酡颜', '#f9906f'], ['嫣红', '#ef7a82'],
  ['桃红', '#f47983'], ['海棠红', '#db5a6b'], ['银红', '#f05654'], ['妃色', '#ed5736'], ['朱红', '#ff4c00'],
  ['石榴红', '#f20c00'], ['大红', '#ff2121'], ['火红', '#ff2d51'], ['品红', '#f00056'], ['洋红', '#ff0097'],
  ['茜色', '#cb3a56'], ['樱桃色', '#c93756'], ['胭脂', '#9d2933'], ['枣红', '#c32136'], ['殷红', '#be002f'],
  ['绯红', '#c83c23'], ['酡红', '#dc3023'], ['赤', '#c3272b'], ['檀', '#b36d61'], ['绾', '#a98175'],
  ['绛紫', '#8c4356'], ['紫酱', '#815463'], ['酱紫', '#815476'], ['紫檀', '#4c221b'], ['玄色', '#622a1d'],
  ['栗色', '#60281e'], ['缁色', '#493131'], ['煤黑', '#312520'], ['赭', '#9c5333'], ['赭石', '#845a33'],
  ['茶色', '#b35c44'], ['棕色', '#b25d25'], ['琥珀', '#ca6924'], ['驼色', '#a88462'], ['黄栌', '#e29c45'],
  ['橘红', '#ff7500'], ['橘黄', '#ff8936'], ['杏红', '#ff8c31'], ['橙黄', '#ffa400'], ['杏黄', '#ffa631'],
  ['藤黄', '#ffb61e'], ['姜黄', '#ffc773'], ['缃色', '#f0c239'], ['赤金', '#f2be45'], ['金色', '#eacd76'],
  ['枯黄', '#d3b17d'], ['昏黄', '#c89b40'], ['秋香', '#d9b611'], ['乌金', '#a78e44'], ['秋色', '#896c39'],
  ['鹅黄', '#fff143'], ['鸭黄', '#faff72'], ['樱草', '#eaff56'], ['柳黄', '#c9dd22'], ['嫩绿', '#bddd22'],
  ['柳绿', '#afdd22'], ['松花', '#bce672'], ['豆绿', '#9ed048'], ['豆青', '#96ce54'], ['葱绿', '#9ed900'],
  ['草绿', '#40de5a'], ['葱青', '#0eb83a'], ['青葱', '#0aa344'], ['油绿', '#00bc12'], ['绿沈', '#0c8918'],
  ['竹青', '#789262'], ['苍翠', '#519a73'], ['松柏绿', '#21a675'], ['松花绿', '#057748'], ['铜绿', '#549688'],
  ['艾绿', '#a4e2c6'], ['缥', '#7fecad'], ['石青', '#7bcfa6'], ['青碧', '#48c0a3'], ['翡翠', '#3de1ad'],
  ['碧色', '#1bd1a5'], ['玉色', '#2edfa3'], ['湖绿', '#25f8cb'], ['碧蓝', '#3eede7'], ['湖蓝', '#30dff3'],
  ['蔚蓝', '#70f3ff'], ['水色', '#88ada6'], ['苍色', '#75878a'], ['苍青', '#7397ab'],
  ['群青', '#4c8dae'], ['靛青', '#177cb0'], ['靛蓝', '#065279'], ['宝蓝', '#4b5cc4'], ['藏青', '#2e4e7e'],
  ['藏蓝', '#3b2e7e'], ['绀青', '#003371'], ['蓝灰', '#a1afc9'], ['雪青', '#b0a4e3'], ['丁香', '#cca4e3'],
  ['青莲', '#801dae'], ['紫棠', '#56004f'], ['黛', '#4a4266'], ['黛蓝', '#425066'], ['黛绿', '#426666'],
  ['黛紫', '#574266'], ['乌色', '#725e82'], ['黝', '#6b6882'], ['玄青', '#3d3b4f'], ['乌黑', '#392f41'],
  ['鸦青', '#424c50'], ['苍黑', '#395260'], ['黯', '#41555d'], ['墨色', '#50616d'], ['墨灰', '#758a99'],
  ['黎', '#75664d'], ['黧', '#5d513c'], ['漆黑', '#161823'],
].map(([name, hex]) => ({ name: name.length === 1 ? `${name}色` : name, hex, lab: rgbToLab(...hexToRgb(hex)) }));

/** Nearest named colours, closest first. */
export function nearestColorNames(lab, count = 3) {
  return NAMED.map(entry => ({ name: entry.name, hex: entry.hex, distance: deltaE(lab, entry.lab) }))
    .sort((p, q) => p.distance - q.distance).slice(0, count);
}

/** Names for a whole palette; two voices of one painting never share a name. */
export function namePalette(labs) {
  const used = new Set();
  return labs.map(lab => {
    const options = nearestColorNames(lab, NAMED.length);
    const choice = options.find(option => !used.has(option.name)) || options[0];
    used.add(choice.name);
    return choice.name;
  });
}

export const NAMED_COLOR_COUNT = NAMED.length;
