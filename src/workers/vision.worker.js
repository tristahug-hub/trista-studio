// 畫面辨識背景執行緒：Chinese-CLIP（中文句子 ↔ 畫面 同一個語意空間），在手機上執行。
import { AutoProcessor, AutoTokenizer, ChineseCLIPModel, RawImage, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;

const MODEL = 'Xenova/chinese-clip-vit-base-patch16';
let m = null;

async function load(gpu) {
  if (m) return m;
  const progress_callback = (d) => { if (d.status === 'progress' && d.total) postMessage({ type: 'download', file: d.file, loaded: d.loaded, total: d.total }); };
  const tries = gpu && 'gpu' in navigator ? [{ device: 'webgpu', dtype: 'fp32' }, { device: 'wasm', dtype: 'q8' }] : [{ device: 'wasm', dtype: 'q8' }];
  let err;
  for (const o of tries) {
    try {
      const [processor, tokenizer, model] = await Promise.all([
        AutoProcessor.from_pretrained(MODEL, { progress_callback }),
        AutoTokenizer.from_pretrained(MODEL, { progress_callback }),
        ChineseCLIPModel.from_pretrained(MODEL, { ...o, progress_callback }),
      ]);
      const blank = new RawImage(new Uint8ClampedArray(32 * 32 * 3).fill(128), 32, 32, 3);
      m = { processor, tokenizer, model, blankPixels: (await processor(blank)).pixel_values, device: o.device };
      m.dummyText = tokenizer(['圖片'], { padding: true, truncation: true });
      postMessage({ type: 'loaded', device: o.device });
      return m;
    } catch (e) { err = e; }
  }
  throw err;
}

const normRows = (tensor) => {
  const [n, d] = tensor.dims, data = tensor.data, out = [];
  for (let i = 0; i < n; i++) {
    const v = new Float32Array(data.subarray ? data.subarray(i * d, (i + 1) * d) : data.slice(i * d, (i + 1) * d));
    let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1;
    for (let j = 0; j < d; j++) v[j] /= s;
    out.push(v);
  }
  return out;
};

function bitmapToRaw(bmp) {
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const x = c.getContext('2d');
  x.drawImage(bmp, 0, 0);
  const d = x.getImageData(0, 0, bmp.width, bmp.height);
  bmp.close?.();
  return new RawImage(d.data, bmp.width, bmp.height, 4).rgb();
}

onmessage = async (ev) => {
  const msg = ev.data;
  try {
    const { processor, tokenizer, model, blankPixels, dummyText } = await load(msg.gpu);
    if (msg.type === 'load') return postMessage({ type: 'ok', id: msg.id });
    if (msg.type === 'texts') {
      const ti = tokenizer(msg.texts, { padding: true, truncation: true });
      const out = await model({ ...ti, pixel_values: blankPixels });
      postMessage({ type: 'ok', id: msg.id, embs: normRows(out.text_embeds) });
    } else if (msg.type === 'images') {
      const imgs = msg.bitmaps.map(bitmapToRaw);
      const { pixel_values } = await processor(imgs);
      const out = await model({ ...dummyText, pixel_values });
      postMessage({ type: 'ok', id: msg.id, embs: normRows(out.image_embeds) });
    }
  } catch (e) {
    postMessage({ type: 'error', id: msg.id, message: String(e?.message || e) });
  }
};
