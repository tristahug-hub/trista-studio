// 語音辨識背景執行緒：Whisper（Transformers.js），在手機上執行，聲音不會上傳。
// 第一次使用會下載模型（存在瀏覽器快取，之後可離線使用）。
import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;
// ONNX Runtime 的 wasm 檔放在網站自己的 vendor 資料夾，不依賴第三方 CDN
env.backends.onnx.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;

const MODELS = {
  tiny: 'onnx-community/whisper-tiny_timestamped',
  base: 'onnx-community/whisper-base_timestamped',
  small: 'onnx-community/whisper-small_timestamped',
};

let current = null; // { key, asr, device }

async function load(size, preferGPU) {
  const key = size + (preferGPU ? '-gpu' : '');
  if (current && current.key === key) return current;
  const model = MODELS[size] || MODELS.base;
  const progress_callback = (d) => {
    if (d.status === 'progress' && d.total) postMessage({ type: 'download', file: d.file, loaded: d.loaded, total: d.total });
  };
  const tries = [];
  if (preferGPU && 'gpu' in navigator) tries.push({ device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' } });
  tries.push({ device: 'wasm', dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' } });
  let lastErr;
  for (const opt of tries) {
    try {
      const asr = await pipeline('automatic-speech-recognition', model, { ...opt, progress_callback });
      current = { key, asr, device: opt.device };
      postMessage({ type: 'loaded', device: opt.device, model });
      return current;
    } catch (e) {
      lastErr = e;
      postMessage({ type: 'log', message: `語音模型以 ${opt.device} 載入失敗，改用其他方式：${e.message || e}` });
    }
  }
  throw lastErr;
}

onmessage = async (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'load') {
      await load(msg.size, msg.gpu);
      postMessage({ type: 'ready', id: msg.id });
    } else if (msg.type === 'chunk') {
      const { asr } = await load(msg.size, msg.gpu);
      const out = await asr(msg.audio, { return_timestamps: 'word', language: msg.language || 'chinese', task: 'transcribe' });
      const words = (out.chunks || []).map((c) => ({
        s: +(msg.offset + (c.timestamp[0] ?? 0)).toFixed(3),
        e: +(msg.offset + (c.timestamp[1] ?? c.timestamp[0] ?? 0)).toFixed(3),
        t: c.text,
      }));
      postMessage({ type: 'result', id: msg.id, words, text: out.text });
    }
  } catch (e) {
    postMessage({ type: 'error', id: msg.id, message: String(e && e.message || e) });
  }
};
