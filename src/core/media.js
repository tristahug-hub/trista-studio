// 讀取影片／音檔（Mediabunny，使用手機硬體解碼）
import { Input, BlobSource, ALL_FORMATS, AudioBufferSink, CanvasSink } from 'mediabunny';

export const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm', 'mkv'];
export const AUDIO_EXT = ['m4a', 'mp3', 'wav', 'aac', 'caf', 'ogg', 'flac', 'opus'];
export const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'gif'];

export function kindOf(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (file.type.startsWith('video/') || VIDEO_EXT.includes(ext)) return 'video';
  if (file.type.startsWith('audio/') || AUDIO_EXT.includes(ext)) return 'audio';
  if (file.type.startsWith('image/') || IMAGE_EXT.includes(ext)) return 'image';
  return null;
}

export function openInput(file) {
  return new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
}

export async function probe(file) {
  const input = openInput(file);
  try {
    const v = await input.getPrimaryVideoTrack();
    const a = await input.getPrimaryAudioTrack();
    const duration = await input.computeDuration();
    const info = { duration, hasVideo: !!v, hasAudio: !!a, width: 0, height: 0, fps: 30, rotation: 0 };
    if (v) {
      if (!(await v.canDecode())) throw new Error('這支影片的編碼格式手機無法解碼（請改用 H.264/HEVC 的 MP4 或 MOV）');
      info.rotation = await v.getRotation();
      const w = await v.getSquarePixelWidth(), h = await v.getSquarePixelHeight();
      [info.width, info.height] = info.rotation % 180 ? [h, w] : [w, h];
      try {
        const st = await v.computePacketStats(120);
        if (st.averagePacketRate > 5 && st.averagePacketRate < 240) info.fps = st.averagePacketRate;
      } catch { /* 用預設 30 */ }
    }
    if (a && !(await a.canDecode())) info.hasAudio = false;
    return info;
  } finally {
    input.dispose?.();
  }
}

/**
 * 解碼聲音成單聲道 Float32Array（保留原取樣率，人聲處理用單聲道已足夠且省記憶體）
 */
export async function decodeMono(file, onProgress) {
  const input = openInput(file);
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('檔案裡沒有聲音');
    const rate = await track.getSampleRate();
    const duration = await input.computeDuration();
    const chunks = [];
    let total = 0;
    for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
      const n = buffer.length, ch = buffer.numberOfChannels;
      const mono = new Float32Array(n);
      for (let c = 0; c < ch; c++) { const d = buffer.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / ch; }
      // 依時間戳放到正確位置（處理開頭不是 0 或中間有缺的檔案）
      const at = Math.max(0, Math.round(timestamp * rate));
      chunks.push([at, mono]);
      total = Math.max(total, at + n);
      onProgress && duration && onProgress(Math.min(1, (timestamp + buffer.duration) / duration));
    }
    const out = new Float32Array(Math.max(total, Math.round(duration * rate)));
    for (const [at, m] of chunks) out.set(m.subarray(0, Math.max(0, Math.min(m.length, out.length - at))), at);
    return { data: out, rate };
  } finally {
    input.dispose?.();
  }
}

/** 取一張縮圖（給素材庫、專案列表） */
export async function thumbnail(file, t = 0.5, width = 320) {
  if (kindOf(file) === 'image') return imageThumb(file, width);
  const input = openInput(file);
  try {
    const v = await input.getPrimaryVideoTrack();
    if (!v) return null;
    const sink = new CanvasSink(v, { width, fit: 'contain' });
    const dur = await input.computeDuration();
    const r = await sink.getCanvas(Math.min(t, Math.max(0, dur - 0.1)));
    if (!r) return null;
    return await canvasToBlob(r.canvas, 'image/jpeg', 0.8);
  } finally {
    input.dispose?.();
  }
}

export async function imageThumb(file, width = 320) {
  const bmp = await createImageBitmap(file);
  const h = Math.round(bmp.height * width / bmp.width);
  const c = new OffscreenCanvas(width, h);
  c.getContext('2d').drawImage(bmp, 0, 0, width, h);
  bmp.close?.();
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
}

export function canvasToBlob(canvas, type = 'image/jpeg', q = 0.85) {
  if (canvas.convertToBlob) return canvas.convertToBlob({ type, quality: q });
  return new Promise((res) => canvas.toBlob(res, type, q));
}
