// 專案：一支影片（或旁白）的所有剪輯資料。原始檔只讀取，不會修改或覆蓋。
import { findCuts } from './analyze.js';
import { detectSilences, toMono16k } from './audio.js';
import { transcribe } from './asr.js';
import { decodeMono, kindOf, probe } from './media.js';
import { deepMerge, STYLE_DEFAULTS } from './presets.js';
import { db, fingerprint, getFile, saveFile, removeFile, kvGet } from './store.js';
import { buildLines } from './subtitles.js';
import { autoQuotes, lookOf } from './look.js';
import { keepSegments, TimeMap } from './timeline.js';
import { getStyle, getTemplate } from './library.js';

export const newId = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 6);

export async function listProjects() {
  const all = await db.all('projects');
  return all.sort((a, b) => b.created - a.created);
}
export const loadProject = (id) => db.get('projects', id);
export async function saveProject(p) {
  p.updated = Date.now();
  p.review_count = (p.cuts || []).filter((c) => c.status === 'review').length;
  await db.put('projects', p);
  return p;
}
export async function deleteProject(p) {
  for (const path of [p.source?.path, p.source?.audioPath, ...(p.outputs || []).flatMap((o) => [o.path, o.srtPath, o.timelinePath, o.csvPath])]) {
    if (path) await removeFile(path);
  }
  await db.del('projects', p.id);
}

/**
 * 建立專案：把原始檔「複製」一份到 App 儲存空間（原檔不動），以便關掉網頁後還能繼續。
 */
export async function createProject({ video, audio, templateId, name, overrides }, onProgress = () => {}) {
  let tpl = await getTemplate(templateId);
  if (overrides) tpl = { ...deepMerge(tpl, overrides), id: tpl.id };
  const main = video || audio;
  const id = newId();
  const keepCopy = await kvGet('keep_source_copy', true);
  const src = { name: main.name, size: main.size, kind: video ? (audio ? 'video+audio' : 'video') : 'audio' };
  if (keepCopy) {
    src.path = `sources/${id}/${main.name}`;
    await saveFile(src.path, main, (p) => onProgress('保存原始檔副本', p));
    if (video && audio) {
      src.audioPath = `sources/${id}/${audio.name}`;
      src.audioName = audio.name;
      await saveFile(src.audioPath, audio, (p) => onProgress('保存旁白音檔副本', p));
    }
  }
  const p = {
    id, name: name || main.name.replace(/\.[^.]+$/, ''), created: Date.now(), status: 'new',
    template_id: tpl.id, template: tpl, source: src,
    words: [], cuts: [], lines: [], placements: [], warnings: [], outputs: [],
  };
  sessionFiles.set(id, { video, audio });
  return saveProject(p);
}

// 這次開網頁期間選取的檔案（沒有存副本時用）
export const sessionFiles = new Map();

export async function sourceFiles(p) {
  const s = sessionFiles.get(p.id) || {};
  let main = s.video || s.audio || (p.source.path ? await getFile(p.source.path) : null);
  let audio = s.audio && s.video ? s.audio : (p.source.audioPath ? await getFile(p.source.audioPath) : null);
  if (!main) throw new Error('找不到原始檔（App 儲存空間被清除或當初未保存副本），請在專案頁重新選取原始檔');
  return p.source.kind === 'audio' ? { video: null, voice: main } : { video: main, voice: audio || main, separateAudio: !!audio };
}

export function attachFile(p, file) {
  const cur = sessionFiles.get(p.id) || {};
  if (kindOf(file) === 'audio' && p.source.kind !== 'audio') cur.audio = file; else if (kindOf(file) === 'video') cur.video = file; else cur.audio = file;
  sessionFiles.set(p.id, cur);
}

// ---------------------------------------------------------------- 外部旁白對齊
function envelope(mono, rate, hz = 100) {
  const hop = Math.round(rate / hz), n = Math.floor(mono.length / hop);
  const env = new Float32Array(n);
  for (let f = 0; f < n; f++) { let s = 0; for (let i = f * hop; i < (f + 1) * hop; i++) s += Math.abs(mono[i]); env[f] = s / hop; }
  let m = 0; for (const v of env) m += v; m /= n || 1;
  let sd = 0; for (let i = 0; i < n; i++) { env[i] -= m; sd += env[i] * env[i]; }
  sd = Math.sqrt(sd / (n || 1)) + 1e-6;
  for (let i = 0; i < n; i++) env[i] /= sd;
  return env;
}
/** 回傳 [offset 秒, 可信度]；offset > 0 代表旁白比影片晚開始錄 */
export function estimateOffset(videoMono, vRate, extMono, aRate, maxShift = 30) {
  const a = envelope(videoMono, vRate), b = envelope(extMono, aRate);
  const maxLag = maxShift * 100;
  let best = -Infinity, bestLag = 0;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let s = 0;
    const i0 = Math.max(0, lag), i1 = Math.min(a.length, b.length + lag);
    for (let i = i0; i < i1; i += 2) s += a[i] * b[i - lag];
    if (s > best) { best = s; bestLag = lag; }
  }
  let ea = 0, eb = 0; for (const v of a) ea += v * v; for (const v of b) eb += v * v;
  return [bestLag / 100, (2 * best) / Math.sqrt(ea * eb + 1e-6)];
}
export function shiftAudio(mono, rate, offset, length) {
  const out = new Float32Array(length);
  const sh = Math.round(offset * rate);
  for (let i = 0; i < length; i++) { const j = i - sh; if (j >= 0 && j < mono.length) out[i] = mono[j]; }
  return out;
}

/** 取得「人聲軌」：影片本身的聲音，或對齊後的外部旁白 */
export async function voiceTrack(p, onProgress = () => {}) {
  const f = await sourceFiles(p);
  if (f.separateAudio) {
    const v = await decodeMono(f.video, (x) => onProgress('讀取影片聲音', x)).catch(() => null);
    const ext = await decodeMono(f.voice, (x) => onProgress('讀取旁白音檔', x));
    const len = Math.round(p.source.duration * ext.rate);
    let offset = p.source.sync?.offset;
    if (offset == null) {
      if (v) {
        const [off, conf] = estimateOffset(v.data, v.rate, ext.data, ext.rate);
        offset = off;
        p.source.sync = { offset: +off.toFixed(3), conf: +conf.toFixed(2) };
        if (conf < 0.2) p.warnings.push({ type: 'sync', text: `旁白與影片的對齊可信度偏低（${conf.toFixed(2)}），請預覽確認嘴型` });
      } else { offset = 0; p.source.sync = { offset: 0, conf: 0 }; }
    }
    return { data: shiftAudio(ext.data, ext.rate, offset, len), rate: ext.rate };
  }
  return decodeMono(f.voice, (x) => onProgress('讀取聲音', x));
}

// ---------------------------------------------------------------- 分析
export async function analyzeProject(p, onProgress = () => {}, opts = {}) {
  const tpl = p.template;
  p.warnings = (p.warnings || []).filter((w) => w.type === 'info');
  const f = await sourceFiles(p);
  onProgress('讀取檔案', 0);
  const info = await probe(f.video || f.voice);
  if (f.video && !info.hasVideo) throw new Error('影片檔裡沒有畫面');
  Object.assign(p.source, { duration: info.duration, width: info.width, height: info.height, fps: info.fps, hasVideo: info.hasVideo });
  if (f.video && !f.separateAudio && !info.hasAudio) throw new Error('影片沒有聲音，也沒有一起選取旁白音檔');
  if (!f.video && tpl.workflow !== 'voiceover') {
    p.template.workflow = 'voiceover';
    p.warnings.push({ type: 'info', text: '只有音檔，已自動改用「旁白配素材」流程' });
  }
  p.source.fp = await fingerprint(f.voice) + (f.separateAudio ? '+' + (await fingerprint(f.video)).slice(0, 8) : '');

  const voice = await voiceTrack(p, onProgress);
  const a16 = toMono16k([voice.data], voice.rate);
  onProgress('語音辨識', 0);
  p.words = await transcribe(a16, p.source.fp, tpl.asr, onProgress, opts.gpu !== false);
  if (!p.words.length) p.warnings.push({ type: 'asr', text: '沒有辨識到語音，只會剪掉空白' });

  onProgress('偵測空白與贅字', 0.5);
  const sil = detectSilences(a16, 16000, tpl.cut.silence_db, 0.15);
  p.cuts = findCuts(p.words, sil, p.source.duration, tpl.cut);
  await rebuildLines(p);

  onProgress('配對素材', 0);
  const { planBroll } = await import('./matcher.js');
  await planBroll(p, (x) => onProgress('配對素材', x));
  p.status = 'analyzed';
  await saveProject(p);
  return p;
}

export async function styleFor(p) {
  const sub = p.template.subtitle;
  const base = await getStyle(sub.style);
  return { ...STYLE_DEFAULTS, ...base, ...(sub.overrides || {}) };
}

export async function rebuildLines(p) {
  const st = await styleFor(p);
  const old = new Map((p.lines || []).filter((l) => l.kind_manual).map((l) => [Math.round(l.s * 10), l.kind]));
  p.lines = buildLines(p.words, p.cuts, p.template.subtitle, st.max_chars || 14);
  // 保留手動設定的金句／字卡
  for (const l of p.lines) { const k = old.get(Math.round(l.s * 10)); if (k !== undefined) { l.kind = k || undefined; l.kind_manual = true; } }
  autoQuotes(p.lines, lookOf(p.template));
}

export function timemap(p) {
  const segs = keepSegments(p.cuts, p.source.duration, p.source.fps || 30, p.template.cut.min_segment ?? 0.2);
  if (!segs.length) throw new Error('全部內容都被剪掉了，請在「修改」裡還原部分刪除項目');
  return new TimeMap(segs, +p.template.speed || 1);
}

export function changeTemplate(p, tpl) {
  p.template = deepMerge(tpl, {});
  p.template_id = tpl.id;
}
