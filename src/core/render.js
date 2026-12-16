// 輸出影片（全部在手機上完成）：剪接 → 倍速 → 尺寸 → 疊素材 → 字幕 → 人聲處理＋背景音樂 → MP4
import {
  Output, Mp4OutputFormat, BufferTarget, StreamTarget, CanvasSource, AudioBufferSource, CanvasSink,
  canEncodeAudio, getFirstEncodableVideoCodec, QUALITY_HIGH, QUALITY_MEDIUM, QUALITY_VERY_HIGH,
} from 'mediabunny';
import { registerAacEncoder } from '@mediabunny/aac-encoder';
import { cutAudio, mixBgm, normalize, resampleLinear, timeStretch } from './audio.js';
import { decodeMono, openInput } from './media.js';
import { layout } from './matcher.js';
import { sourceFiles, styleFor, timemap, voiceTrack, saveProject, loadProject } from './project.js';
import { db, getFile, saveFile } from './store.js';
import { drawSubtitle, outputLines, toSRT } from './subtitles.js';
import { drawLine, drawTitle, lookOf, lookFonts } from './look.js';
import { registerUserFonts } from './fonts.js';

export const ASPECTS = { '9:16': [9, 16], '16:9': [16, 9], '1:1': [1, 1] };

export function outSize(p, preview = false) {
  const o = p.template.output;
  let short = preview ? 540 : (o.short_side || 1080);
  let w, h;
  const ar = ASPECTS[o.aspect];
  if (ar) { if (ar[0] <= ar[1]) { w = short; h = Math.round(short * ar[1] / ar[0]); } else { h = short; w = Math.round(short * ar[0] / ar[1]); } }
  else if (p.source.hasVideo && p.source.width) {
    const k = Math.min(1, short / Math.min(p.source.width, p.source.height));
    w = Math.round(p.source.width * k); h = Math.round(p.source.height * k);
  } else { w = short; h = Math.round(short * 16 / 9); }
  return [w - (w % 2), h - (h % 2)];
}

let aacReady = null;
async function ensureAac() {
  if (!aacReady) aacReady = (async () => { if (!(await canEncodeAudio('aac'))) registerAacEncoder(); })();
  return aacReady;
}

// ---------------------------------------------------------------- 畫面合成
function makeCanvas(w, h) {
  // 主執行緒用一般 canvas，才能使用網頁字型（Safari 的 OffscreenCanvas 不一定讀得到）
  if (typeof document !== 'undefined') { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  return new OffscreenCanvas(w, h);
}

export async function loadFont(st, text) {
  if (typeof document === 'undefined' || !document.fonts) return;
  const sample = [...new Set(text)].join('').slice(0, 3000) || '字幕';
  try {
    await Promise.race([
      Promise.all([document.fonts.load(`${st.bold ? 800 : 500} 48px "${st.font}"`, sample), document.fonts.load(`500 48px "${st.font}"`, sample)]),
      new Promise((r) => setTimeout(r, 8000)),
    ]);
  } catch { /* 用系統字型 */ }
}

function drawFit(ctx, img, W, H, mode, blurCanvas) {
  const sw = img.width, sh = img.height;
  if (mode === 'fill') {
    const k = Math.max(W / sw, H / sh);
    ctx.drawImage(img, (W - sw * k) / 2, (H - sh * k) / 2, sw * k, sh * k);
    return;
  }
  const k = Math.min(W / sw, H / sh);
  if (mode === 'blur') {
    // 便宜又快的模糊背景：先縮到很小再放大
    const bc = blurCanvas, bx = bc.getContext('2d');
    const kb = Math.max(bc.width / sw, bc.height / sh);
    bx.drawImage(img, (bc.width - sw * kb) / 2, (bc.height - sh * kb) / 2, sw * kb, sh * kb);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bc, 0, 0, W, H);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(0, 0, W, H);
  } else {
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  }
  ctx.drawImage(img, (W - sw * k) / 2, (H - sh * k) / 2, sw * k, sh * k);
}

/** 素材讀取器：影片依時間解碼、圖片緩慢平移 */
class ClipReader {
  constructor(file, kind, offset, dur, w, h) { Object.assign(this, { file, kind, offset, dur, w, h }); }
  async init() {
    if (this.kind === 'image') { this.bmp = await createImageBitmap(this.file); return this; }
    this.input = openInput(this.file);
    const track = await this.input.getPrimaryVideoTrack();
    this.clipDur = await this.input.computeDuration();
    this.sink = new CanvasSink(track, { width: this.w, height: this.h, fit: 'cover', poolSize: 3 });
    this._restart(this.offset);
    return this;
  }
  _restart(from) {
    this.it = this.sink.canvases(from);
    this.cur = null; this.next = null; this.base = from;
  }
  async frameAt(t) {
    if (this.kind === 'image') return this.bmp;
    let want = this.offset + t;
    if (this.clipDur && want > this.clipDur - 0.05) want = (want % Math.max(0.5, this.clipDur - 0.05));
    if (want < this.base - 0.01) this._restart(0);
    if (!this.next) { const r = await this.it.next(); this.next = r.done ? null : r.value; }
    while (this.next && this.next.timestamp <= want + 1e-3) {
      this.cur = this.next;
      const r = await this.it.next();
      this.next = r.done ? null : r.value;
    }
    if (!this.cur && this.next) this.cur = this.next;
    if (!this.cur && !this.next) { this._restart(0); const r = await this.it.next(); this.cur = r.done ? null : r.value; }
    return this.cur?.canvas || null;
  }
  close() { this.bmp?.close?.(); this.input?.dispose?.(); }
}

function drawImagePan(ctx, bmp, x, y, w, h, prog) {
  const k = Math.max(w / bmp.width, h / bmp.height) * 1.1;
  const dw = bmp.width * k, dh = bmp.height * k;
  const dx = x - (dw - w) * prog, dy = y - (dh - h) / 2;
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.drawImage(bmp, dx, dy, dw, dh);
  ctx.restore();
}

async function assetFile(id) {
  const a = await db.get('assets', id);
  if (!a) return null;
  const f = await getFile(a.path);
  return f ? { file: f, asset: a } : null;
}

// ---------------------------------------------------------------- 主流程
/**
 * @param {string} pid
 * @param {{preview?:boolean, onProgress?:(stage:string,p:number)=>void, signal?:AbortSignal}} opt
 */
export async function render(pid, opt = {}) {
  const onProgress = opt.onProgress || (() => {});
  const p = await loadProject(pid);
  const tpl = p.template;
  const tmap = timemap(p);
  const total = tmap.total;
  const [W, H] = outSize(p, opt.preview);
  const fps = +tpl.output.fps || 30;
  const voiceover = tpl.workflow === 'voiceover' || !p.source.hasVideo;
  const warnings = [];
  const check = () => { if (opt.signal?.aborted) throw new DOMException('已取消', 'AbortError'); };

  // ---- 聲音
  onProgress('處理聲音', 0);
  const voice = await voiceTrack(p, (s, x) => onProgress(s, x * 0.5));
  const rate = voice.rate;
  let chans = cutAudio([voice.data], rate, tmap.segments);
  chans = timeStretch(chans, rate, tmap.speed);
  if (tpl.audio.normalize !== false) normalize(chans, rate);
  const stereo = [chans[0], new Float32Array(chans[0])];
  if (tpl.audio.bgm?.enabled) {
    const track = await pickMusic(tpl.audio.bgm);
    if (track) {
      const m = await decodeMono(track.file);
      mixBgm(stereo, [resampleLinear(m.data, m.rate, rate)], rate, tpl.audio.bgm);
    } else warnings.push({ type: 'bgm', text: '背景音樂清單是空的，這次沒有加入背景音樂（到「素材」頁加入音樂）' });
  }
  check();

  // ---- 字幕與素材
  const st = await styleFor(p);
  const lines = outputLines(p.lines, tmap);
  const look = lookOf(tpl);
  await registerUserFonts();
  const allText = lines.map((l) => l.text).join('') + (look.title?.text || '');
  for (const fam of lookFonts(look, st)) await loadFont({ ...st, font: fam }, allText);
  const shots = layout(p, tmap);
  const readers = new Map();
  const readerFor = async (sh) => {
    if (sh.missing || !sh.asset_id) return null;
    if (!readers.has(sh.id)) {
      const af = await assetFile(sh.asset_id);
      if (!af) { warnings.push({ type: 'broll', text: `找不到素材「${sh.name}」，已略過` }); readers.set(sh.id, null); return null; }
      const pip = !voiceover && tpl.broll.mode === 'pip';
      const [rw, rh] = pip ? pipSize(W, H, tpl.broll) : [W, H];
      readers.set(sh.id, await new ClipReader(af.file, af.asset.kind, sh.offset || 0, sh.out_end - sh.out_start, rw, rh).init());
    }
    return readers.get(sh.id);
  };

  // ---- 編碼器
  await ensureAac();
  const bitrate = opt.preview ? QUALITY_MEDIUM : tpl.output.quality === 'small' ? QUALITY_MEDIUM : tpl.output.quality === 'standard' ? QUALITY_HIGH : QUALITY_VERY_HIGH;
  const vcodec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: W, height: H, bitrate });
  if (!vcodec) throw new Error('這台裝置的瀏覽器無法編碼影片（需要 iOS 16.4 以上的 Safari）');
  const outName = `${safeName(p.name)}_${safeName(tpl.name)}_${String(tpl.output.aspect).replace(':', 'x')}_${stamp()}.mp4`;
  const outPath = opt.preview ? `projects/${pid}/preview.mp4` : `outputs/${pid}/${outName}`;
  const { target, finish } = await makeTarget(outPath);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: target instanceof BufferTarget ? 'in-memory' : false }), target });
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d', { alpha: false });
  const vsrc = new CanvasSource(canvas, { codec: vcodec, bitrate, keyFrameInterval: 2 });
  output.addVideoTrack(vsrc, { frameRate: fps });
  const asrc = new AudioBufferSource({ codec: 'aac', bitrate: 160_000 });
  output.addAudioTrack(asrc);
  await output.start();

  const totalFrames = Math.max(1, Math.round(total * fps));
  const blurCanvas = makeCanvas(Math.max(8, W >> 4), Math.max(8, H >> 4));
  let audioPos = 0;
  const pushAudio = async (upTo) => {
    const end = Math.min(stereo[0].length, Math.round(upTo * rate));
    while (audioPos < end) {
      const n = Math.min(rate, end - audioPos);
      const ab = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: rate });
      ab.copyToChannel(stereo[0].subarray(audioPos, audioPos + n), 0);
      ab.copyToChannel(stereo[1].subarray(audioPos, audioPos + n), 1);
      await asrc.add(ab);
      audioPos += n;
    }
  };

  const composeFrame = async (n, baseImg) => {
    const T = n / fps;
    if (voiceover) {
      const sh = shots.find((s) => T >= s.out_start && T < s.out_end) || shots[shots.length - 1];
      const rd = sh ? await readerFor(sh) : null;
      const img = rd ? await rd.frameAt(T - sh.out_start) : null;
      if (img && rd.kind === 'image') drawImagePan(ctx, img, 0, 0, W, H, (T - sh.out_start) / Math.max(0.1, sh.out_end - sh.out_start));
      else if (img) ctx.drawImage(img, 0, 0, W, H);
      else drawFallback(ctx, W, H, tpl.broll.fallback_color);
    } else {
      if (baseImg) drawFit(ctx, baseImg, W, H, tpl.output.fit || 'blur', blurCanvas);
      for (const sh of shots) {
        if (T < sh.out_start || T >= sh.out_end) continue;
        const rd = await readerFor(sh);
        if (!rd) continue;
        const lt = T - sh.out_start, d = sh.out_end - sh.out_start;
        const fade = +tpl.broll.fade || 0;
        ctx.save();
        ctx.globalAlpha = fade > 0 ? Math.min(1, lt / fade, (d - lt) / fade) : 1;
        const img = await rd.frameAt(lt);
        if (tpl.broll.mode === 'pip') {
          const [pw, ph] = pipSize(W, H, tpl.broll);
          const [px, py] = pipPos(W, H, pw, ph, tpl.broll.pip_position);
          ctx.fillStyle = 'rgba(255,255,255,0.9)';
          ctx.fillRect(px - 4, py - 4, pw + 8, ph + 8);
          if (rd.kind === 'image') drawImagePan(ctx, img, px, py, pw, ph, lt / d); else if (img) ctx.drawImage(img, px, py, pw, ph);
        } else if (rd.kind === 'image') drawImagePan(ctx, img, 0, 0, W, H, lt / d);
        else if (img) ctx.drawImage(img, 0, 0, W, H);
        ctx.restore();
      }
    }
    if (tpl.subtitle.enabled !== false && tpl.subtitle.burn !== false) {
      const li = lines.findIndex((l) => T >= l.start && T < l.end);
      if (li >= 0) drawLine(ctx, W, H, lines[li], st, look, li, T - lines[li].start, lines[li].end - lines[li].start);
    }
    drawTitle(ctx, W, H, look, st, T);
    await vsrc.add(T, 1 / fps);
    if (n % fps === 0) { await pushAudio(T + 1.5); onProgress('輸出影片', n / totalFrames); check(); }
  };

  let n = 0;
  try {
    if (voiceover) {
      for (; n < totalFrames; n++) await composeFrame(n, null);
    } else {
      const f = await sourceFiles(p);
      const input = openInput(f.video);
      const track = await input.getPrimaryVideoTrack();
      const sw = p.source.width, sh = p.source.height;
      const fit = tpl.output.fit || 'blur';
      const k = Math.min(1, fit === 'fill' ? Math.max(W / sw, H / sh) : Math.max(Math.min(W / sw, H / sh), 0.5));
      const sink = new CanvasSink(track, { width: Math.round(sw * k) & ~1, height: Math.round(sh * k) & ~1, fit: 'fill', poolSize: 2 });
      const srcFps = p.source.fps || 30;
      for (const [s, e] of tmap.segments) {
        let last = null;
        for await (const fr of sink.canvases(Math.max(0, s - 0.5 / srcFps), e)) {
          // 這一格要輸出到的成品影格
          while (n < totalFrames) {
            const need = tmap.unmap(n / fps);
            if (need >= e - 1e-6) break;
            if (need < fr.timestamp + fr.duration - 1e-6) { await composeFrame(n, fr.canvas); n++; }
            else break;
          }
          last = fr;
          if (n >= totalFrames) break;
        }
        // 片段尾端補格（解碼器少給最後一格時）
        while (n < totalFrames && last && tmap.unmap(n / fps) < e - 1e-6) { await composeFrame(n, last.canvas); n++; }
      }
      while (n < totalFrames) { await composeFrame(n, null); n++; }
      input.dispose?.();
    }
    await pushAudio(total + 1);
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    for (const r of readers.values()) r?.close();
  }
  const size = await finish();
  onProgress('完成', 1);

  // ---- 紀錄檔
  const fresh = await loadProject(pid);
  fresh.out_duration = +total.toFixed(2);
  fresh.warnings = [...(fresh.warnings || []).filter((w) => w.type !== 'bgm'), ...warnings];
  const result = { path: outPath, name: outName, size, duration: +total.toFixed(2), width: W, height: H, codec: vcodec, created: Date.now() };
  if (opt.preview) fresh.preview = result;
  else {
    const base = `outputs/${pid}/${outName.replace(/\.mp4$/, '')}`;
    result.srtPath = base + '.srt';
    await saveFile(result.srtPath, new Blob([toSRT(lines)], { type: 'text/plain' }));
    result.timelinePath = base + '_剪輯時間軸.json';
    await saveFile(result.timelinePath, new Blob([JSON.stringify(timelineRecord(fresh, tmap, lines, shots), null, 1)], { type: 'application/json' }));
    result.csvPath = base + '_素材對應.csv';
    await saveFile(result.csvPath, new Blob(['﻿' + shotsCsv(shots)], { type: 'text/csv' }));
    fresh.outputs = [result, ...(fresh.outputs || [])];
    fresh.status = 'done';
  }
  await saveProject(fresh);
  return result;
}

async function makeTarget(path) {
  try {
    let d = await navigator.storage.getDirectory();
    const parts = path.split('/'); const name = parts.pop();
    for (const x of parts) d = await d.getDirectoryHandle(x, { create: true });
    const fh = await d.getFileHandle(name, { create: true });
    if (fh.createWritable) {
      const w = await fh.createWritable();
      const target = new StreamTarget(w, { chunked: true, chunkSize: 4 << 20 });
      return { target, finish: async () => (await fh.getFile()).size };
    }
  } catch { /* 改用記憶體 */ }
  const target = new BufferTarget();
  return { target, finish: async () => { await saveFile(path, new Blob([target.buffer], { type: 'video/mp4' })); return target.buffer.byteLength; } };
}

function pipSize(W, H, b) {
  const pw = Math.round(W * (b.pip_scale || 0.42)) & ~1;
  return [pw, Math.round(pw * (W < H ? 4 / 3 : 9 / 16)) & ~1];
}
function pipPos(W, H, pw, ph, pos = 'top-right') {
  const m = Math.round(Math.min(W, H) * 0.05);
  const x = pos.includes('left') ? m : W - pw - m;
  const y = pos.includes('top') ? Math.round(H * 0.12) : H - ph - Math.round(H * 0.28);
  return [x, y];
}
function drawFallback(ctx, W, H, color = '#EFE4D6') {
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, color); g.addColorStop(1, '#D9C4AE');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
}

export async function pickMusic(bgm) {
  const all = (await db.all('assets')).filter((a) => a.kind === 'music' && !a.missing);
  if (!all.length) return null;
  const a = all.find((x) => x.id === bgm.track) || all[Math.floor(Math.random() * all.length)];
  const f = await getFile(a.path);
  return f ? { file: f, asset: a } : null;
}

const safeName = (s) => String(s).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || '影片';
const stamp = () => { const d = new Date(); const z = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };

function timelineRecord(p, tmap, lines, shots) {
  return {
    project: p.name, template: p.template.name, workflow: p.template.workflow, speed: tmap.speed,
    source: { name: p.source.name, duration: p.source.duration, audio: p.source.audioName || null, sync: p.source.sync || null },
    output_duration: +tmap.total.toFixed(3),
    segments: tmap.segments.map(([s, e]) => ({ source_start: s, source_end: e, output_start: +tmap.map(s).toFixed(3) })),
    removed: p.cuts.filter((c) => c.status === 'cut').map(({ s, e, label, text, conf }) => ({ s, e, label, text, conf })),
    kept_for_review: p.cuts.filter((c) => c.status === 'review').map(({ s, e, label, text, conf }) => ({ s, e, label, text, conf })),
    broll: shots.map(({ out_start, out_end, name, offset, score, why, text, missing }) => ({ out_start, out_end, asset: name || null, offset, score, why, text, missing: !!missing })),
    subtitles: lines,
    template_settings: p.template,
  };
}
const fmt = (t) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}`;
function shotsCsv(shots) {
  const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  return ['成品開始,成品結束,旁白字句,素材檔案,素材起點(秒),比對分數,比對依據',
    ...shots.map((s) => [fmt(s.out_start), fmt(s.out_end), q(s.text), q(s.missing ? '（無合適素材）' : s.name), (s.offset || 0).toFixed(2), s.score ?? '', q(s.why)].join(','))].join('\n');
}
