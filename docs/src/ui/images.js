/* Turning an image file or URL into the pixels the reader works on. */
import { analyzePixels, analysisSize } from '../core/analyze.js';

export function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const element = new Image();
    element.decoding = 'async';
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error('图片无法打开，请试试 JPG、PNG 或 WebP'));
    element.src = src;
  });
}

/** Read an <img> (or canvas) at analysis size. */
export function analyzeElement(element) {
  const sw = element.naturalWidth || element.width, sh = element.naturalHeight || element.height;
  const [w, h] = analysisSize(sw, sh);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('当前浏览器无法读取画布，请换一个浏览器试试');
  context.drawImage(element, 0, 0, w, h);
  return analyzePixels(context.getImageData(0, 0, w, h));
}

/** A bounded JPEG copy of an upload, so saved pieces reopen the exact pixels they were read from. */
export function shrinkToDataUrl(element, maxSide = 1280, quality = 0.86) {
  const sw = element.naturalWidth || element.width, sh = element.naturalHeight || element.height;
  const ratio = Math.min(1, maxSide / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * ratio)); canvas.height = Math.max(1, Math.round(sh * ratio));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(element, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality);
}

/** A small JPEG of the picture for shelf entries. */
export function thumbnailDataUrl(element, maxSide = 360) {
  const sw = element.naturalWidth || element.width, sh = element.naturalHeight || element.height;
  const ratio = Math.min(1, maxSide / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * ratio)); canvas.height = Math.max(1, Math.round(sh * ratio));
  canvas.getContext('2d').drawImage(element, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.78);
}
