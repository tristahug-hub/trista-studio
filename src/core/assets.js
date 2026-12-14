// 素材庫：加入的素材會「複製」到 App 儲存空間（原檔不動），索引存在 IndexedDB。
// 增量分析：同一個檔案（檔名＋大小＋修改時間）不會重複分析；只有新素材或分析器升級才分析。
import { CanvasSink } from 'mediabunny';
import { kindOf, openInput, thumbnail } from './media.js';
import { db, getFile, removeFile, saveFile } from './store.js';
import { embedImages, embedTexts, isReady } from './vision.js';

export const ANALYZER = 'v1';
const SPLIT = /[_\-\s,，、#;；|。.]+/;

export const VISION_LABELS = [
  '嬰兒', '小孩', '親子', '媽媽抱著寶寶', '一家人', '孕婦', '爸爸', '長輩', '朋友聚會', '女性', '微笑的女人', '男人', '自拍',
  '化妝', '保養品', '化妝品', '衣服', '包包', '鞋子', '飾品', '商品特寫', '開箱', '包裹', '手機', '筆電', '書本', '讀書', '寫字',
  '辦公室', '開會', '電腦螢幕', '廚房', '做菜', '食物', '早餐', '便當', '拉麵', '火鍋', '甜點', '蛋糕', '水果', '咖啡', '手搖飲',
  '茶', '餐廳', '咖啡廳', '夜市', '超市', '購物中心', '商店', '客廳', '臥室', '床', '沙發', '浴室', '洗衣服', '打掃', '植物', '花',
  '窗戶', '陽光', '街道', '城市', '夜景', '車子', '公車', '捷運', '火車', '飛機', '機場', '行李箱', '飯店房間', '海邊', '沙灘', '山',
  '森林', '公園', '遊樂園', '動物園', '溜滑梯', '露營', '下雨', '雨傘', '夕陽', '天空', '貓', '狗', '寵物', '玩具', '積木', '畫畫',
  '運動', '跑步', '瑜珈', '健身', '游泳', '腳踏車', '睡覺', '放鬆', '喝咖啡', '看書', '冥想', '日記', '鏡子', '手', '文字', '藥',
  '醫院', '學校', '教室',
];

export function fileTags(name) {
  const stem = name.replace(/\.[^.]+$/, '').replace(/\d+$/, '');
  return [...new Set(stem.split(SPLIT).filter((t) => t && !/^\d+$/.test(t) && !/^(img|mov|dsc|vid|pxl|video|image)$/i.test(t)))];
}

const keyOf = (f) => `${f.name}|${f.size}|${f.lastModified}`;

export async function listAssets(kind) {
  const all = await db.all('assets');
  return all.filter((a) => (kind === 'music' ? a.kind === 'music' : a.kind !== 'music')).sort((a, b) => b.added - a.added);
}

/** 加入素材（files: File[]），回傳 {added, skipped} */
export async function addAssets(files, asMusic = false, onProgress = () => {}) {
  const existing = new Map((await db.all('assets')).map((a) => [a.key, a]));
  let added = 0, skipped = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const kind = asMusic ? 'music' : kindOf(f);
    if (!kind || (kind === 'audio' && !asMusic)) { skipped++; continue; }
    const key = keyOf(f);
    if (existing.has(key)) { skipped++; continue; }
    onProgress(`加入 ${f.name}`, i / files.length);
    const id = 'a_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const ext = (f.name.split('.').pop() || 'bin').toLowerCase();
    const path = `assets/${id}.${ext}`;
    await saveFile(path, f);
    const a = { id, key, name: f.name, path, kind, size: f.size, added: Date.now(), tags: fileTags(f.name), user_tags: [], vision_tags: [], description: '', analyzer: '', frames: [] };
    if (kind === 'video') {
      try {
        const input = openInput(f);
        a.duration = await input.computeDuration();
        const v = await input.getPrimaryVideoTrack();
        if (v) { a.width = await v.getSquarePixelWidth(); a.height = await v.getSquarePixelHeight(); }
        input.dispose?.();
      } catch (e) { a.error = '無法讀取：' + e.message; }
    }
    if (kind === 'music') {
      try { const input = openInput(f); a.duration = await input.computeDuration(); input.dispose?.(); } catch { /* ignore */ }
    }
    if (kind !== 'music') {
      try {
        const th = await thumbnail(f, Math.min(1, (a.duration || 0) / 2));
        if (th) { a.thumbPath = `thumbs/${id}.jpg`; await saveFile(a.thumbPath, th); }
      } catch { /* 縮圖失敗不影響使用 */ }
    }
    await db.put('assets', a);
    existing.set(key, a);
    added++;
  }
  return { added, skipped };
}

export async function updateAsset(id, patch) {
  const a = await db.get('assets', id);
  Object.assign(a, patch);
  await db.put('assets', a);
  return a;
}

export async function deleteAsset(id) {
  const a = await db.get('assets', id);
  if (!a) return;
  await removeFile(a.path);
  if (a.thumbPath) await removeFile(a.thumbPath);
  await db.del('assets', id);
}

let labelEmb = null;
async function labels() {
  if (!labelEmb) labelEmb = await embedTexts(VISION_LABELS.map((x) => `${x}的照片`));
  return labelEmb;
}

const frameTimes = (d) => { if (!d) return [0]; const n = Math.max(1, Math.min(10, Math.floor(d / 2))); return Array.from({ length: n }, (_, i) => +(d * (i + 0.5) / n).toFixed(2)); };

/** 分析還沒分析過的素材（畫面辨識）；回傳統計 */
export async function analyzePending(onProgress = () => {}, signal) {
  if (!(await isReady())) return { analyzed: 0, pending: 0, ai: false };
  const todo = (await db.all('assets')).filter((a) => a.kind !== 'music' && a.analyzer !== ANALYZER && !a.error);
  let done = 0;
  const L = await labels();
  for (const a of todo) {
    if (signal?.aborted) break;
    onProgress(`畫面辨識 ${a.name}`, done / todo.length);
    try {
      const f = await getFile(a.path);
      if (!f) { await updateAsset(a.id, { missing: true }); continue; }
      let bitmaps = [], times = [];
      if (a.kind === 'image') { bitmaps = [await createImageBitmap(f, { resizeWidth: 336, resizeQuality: 'medium' })]; times = [0]; }
      else {
        const input = openInput(f);
        const v = await input.getPrimaryVideoTrack();
        const sink = new CanvasSink(v, { width: 336, height: 336, fit: 'cover' });
        for (const t of frameTimes(a.duration)) {
          const r = await sink.getCanvas(t);
          if (r) { bitmaps.push(await createImageBitmap(r.canvas)); times.push(t); }
        }
        input.dispose?.();
      }
      const embs = bitmaps.length ? await embedImages(bitmaps) : [];
      const frames = embs.map((emb, i) => ({ t: times[i], emb }));
      // 自動標籤：每個標籤取所有畫面中最高的相似度
      const best = L.map((le) => Math.max(...embs.map((e) => { let s = 0; for (let k = 0; k < e.length; k++) s += e[k] * le[k]; return s; })));
      const order = best.map((s, i) => [VISION_LABELS[i], +s.toFixed(3)]).sort((x, y) => y[1] - x[1]);
      const vision_tags = order.filter(([, s]) => s > 0.25).slice(0, 5);
      await updateAsset(a.id, { frames, vision_tags, analyzer: ANALYZER, analyzed: Date.now() });
    } catch (e) {
      await updateAsset(a.id, { analyze_error: String(e.message || e) });
      if (/fetch|network|download|Failed to/i.test(String(e))) throw new Error('畫面辨識模型下載失敗，請確認網路後再試（關鍵字配對仍可使用）');
    }
    done++;
  }
  onProgress('完成', 1);
  return { analyzed: done, pending: todo.length - done, ai: true };
}
