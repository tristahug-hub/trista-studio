// 畫面語意：主執行緒介面。模型第一次使用時下載（約 200MB，存在瀏覽器快取）。
import { kvGet } from './store.js';

let worker = null, seq = 0, failed = null;
const pending = new Map();
let onEvent = () => {};
export const setVisionListener = (fn) => { onEvent = fn; };

function w() {
  if (!worker) {
    worker = new Worker(new URL('./workers/vision.worker.js', document.baseURI), { type: 'module' });
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.type === 'error' ? rej(new Error(m.message)) : res(m); }
      else onEvent(m);
    };
  }
  return worker;
}
function call(msg, transfer = []) {
  const id = ++seq;
  return new Promise((res, rej) => { pending.set(id, { res, rej }); w().postMessage({ ...msg, id }, transfer); });
}

export async function isReady() {
  if (failed) return false;
  if (globalThis.__TRISTA_FAKE_VISION__) return true;
  return await kvGet('vision_enabled', true);
}

export async function embedTexts(texts) {
  if (globalThis.__TRISTA_FAKE_VISION__) return globalThis.__TRISTA_FAKE_VISION__.texts(texts);
  try { return (await call({ type: 'texts', texts, gpu: await kvGet('use_gpu', true) })).embs; }
  catch (e) { failed = e.message; throw e; }
}

/** bitmaps: ImageBitmap[]（會被轉移給背景執行緒） */
export async function embedImages(bitmaps) {
  if (globalThis.__TRISTA_FAKE_VISION__) return globalThis.__TRISTA_FAKE_VISION__.images(bitmaps);
  try { return (await call({ type: 'images', bitmaps, gpu: await kvGet('use_gpu', true) }, bitmaps)).embs; }
  catch (e) { failed = e.message; throw e; }
}

export const visionError = () => failed;
