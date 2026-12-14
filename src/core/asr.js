// 語音辨識協調：在靜音處把長音訊切成 ≤28 秒的段落，依序送進背景執行緒辨識，結果會快取。
import { detectSilences } from './audio.js';
import { db } from './store.js';
import { toTW } from './text.js';

let worker = null;
let seq = 0;
const pending = new Map();
let listeners = [];

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./workers/asr.worker.js', document.baseURI), { type: 'module' });
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        m.type === 'error' ? rej(new Error(m.message)) : res(m);
      } else listeners.forEach((fn) => fn(m));
    };
  }
  return worker;
}
function call(msg, transfer) {
  const id = ++seq;
  return new Promise((res, rej) => { pending.set(id, { res, rej }); getWorker().postMessage({ ...msg, id }, transfer || []); });
}

/** 在靜音處切段 */
export function splitAtSilences(audio, rate, maxLen = 28) {
  const sil = detectSilences(audio, rate, -40, 0.25).map(([s, e]) => (s + Math.min(e, audio.length / rate)) / 2);
  const total = audio.length / rate;
  const cuts = [0];
  let last = 0;
  while (total - last > maxLen) {
    const cands = sil.filter((t) => t > last + 5 && t < last + maxLen);
    const at = cands.length ? cands[cands.length - 1] : last + maxLen;
    cuts.push(at);
    last = at;
  }
  cuts.push(total);
  return cuts.slice(0, -1).map((s, i) => [s, cuts[i + 1]]);
}

/**
 * @param {Float32Array} audio16k
 * @param {{model:string, language:string}} cfg
 * @param {(stage:string, p:number, info?:any)=>void} onProgress
 */
export async function transcribe(audio16k, fp, cfg, onProgress, gpu = true) {
  const key = `${fp}|${cfg.model}|${cfg.language}`;
  const cached = await db.get('asr_cache', key);
  let words;
  if (cached) {
    words = cached.words;
  } else if (globalThis.__TRISTA_FAKE_ASR__) {
    // 測試用：自動化測試環境無法下載模型時，注入已知逐字稿
    words = await globalThis.__TRISTA_FAKE_ASR__(audio16k);
  } else {
    const off = (m) => {
      if (m.type === 'download') onProgress('下載語音模型（只需一次）', m.loaded / m.total, m);
      if (m.type === 'loaded') onProgress(`語音模型就緒（${m.device === 'webgpu' ? 'GPU 加速' : 'CPU'}）`, 0);
    };
    listeners.push(off);
    try {
      onProgress('載入語音模型', 0);
      await call({ type: 'load', size: cfg.model, gpu });
      const parts = splitAtSilences(audio16k, 16000);
      words = [];
      for (let i = 0; i < parts.length; i++) {
        const [s, e] = parts[i];
        const slice = audio16k.slice(Math.round(s * 16000), Math.round(e * 16000));
        const r = await call({ type: 'chunk', audio: slice, offset: s, size: cfg.model, gpu, language: cfg.language }, [slice.buffer]);
        words.push(...r.words);
        onProgress('語音辨識', (i + 1) / parts.length);
      }
    } finally {
      listeners = listeners.filter((f) => f !== off);
    }
    await db.put('asr_cache', { key, words, ts: Date.now() });
  }
  return words.filter((w) => w.t && w.t.trim()).map((w) => ({ ...w, t: toTW(w.t) }));
}
