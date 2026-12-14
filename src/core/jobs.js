// 任務佇列：一支一支依序處理；資料存在 IndexedDB，關掉網頁再打開會自動接續。
// 處理期間保持螢幕不關閉（Screen Wake Lock），切到別的 App 時 Safari 會暫停，回來後自動繼續。
import { analyzeProject, loadProject, saveProject } from './project.js';
import { render } from './render.js';
import { analyzePending } from './assets.js';
import { db, log } from './store.js';

const listeners = new Set();
export const onJobs = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (j) => listeners.forEach((fn) => fn(j));

let running = false;
let controller = null;
let wake = null;

export async function listJobs() {
  return (await db.all('jobs')).sort((a, b) => b.created - a.created);
}

export async function addJob(kind, project_id = null, payload = {}) {
  const j = { id: 'j' + Date.now() + Math.random().toString(36).slice(2, 5), kind, project_id, payload, status: 'queued', stage: '等待中', progress: 0, error: '', created: Date.now(), attempts: 0 };
  await db.put('jobs', j);
  emit(j);
  runQueue();
  return j;
}

async function update(j, patch) { Object.assign(j, patch, { updated: Date.now() }); await db.put('jobs', j); emit(j); }

export async function cancelJob(id) {
  const j = await db.get('jobs', id);
  if (!j) return;
  if (j.status === 'running') controller?.abort();
  await update(j, { status: 'cancelled', stage: '已取消' });
}
export async function retryJob(id) {
  const j = await db.get('jobs', id);
  if (!j) return;
  await update(j, { status: 'queued', stage: '等待中', error: '', progress: 0 });
  runQueue();
}
export async function clearFinished() {
  for (const j of await db.all('jobs')) if (['done', 'cancelled'].includes(j.status)) await db.del('jobs', j.id);
  emit(null);
}

/** 開網頁時呼叫：上次執行到一半的任務改回等待，自動接續 */
export async function recover() {
  for (const j of await db.all('jobs')) {
    if (j.status === 'running') await update(j, { status: 'queued', stage: '上次中斷，自動接續' });
  }
  runQueue();
}

async function keepAwake(on) {
  try {
    if (on && !wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener?.('release', () => { wake = null; }); }
    if (!on && wake) { await wake.release(); wake = null; }
  } catch { wake = null; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && running) keepAwake(true); });

export async function runQueue() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const next = (await db.all('jobs')).filter((j) => j.status === 'queued').sort((a, b) => a.created - b.created)[0];
      if (!next) break;
      await keepAwake(true);
      controller = new AbortController();
      await update(next, { status: 'running', stage: '開始', attempts: (next.attempts || 0) + 1 });
      const prog = (stage, p) => { next.stage = stage; next.progress = p; emit(next); };
      try {
        if (next.kind === 'process') {
          let p = await loadProject(next.project_id);
          if (!p) throw new Error('專案已被刪除');
          if (p.status === 'new' || next.payload.reanalyze) {
            p = await analyzeProject(p, prog);
            await log(`分析完成：${p.name}（待確認 ${p.review_count} 項）`, 'info', next.id);
          }
          if (next.payload.render !== false && p.template.auto_render !== false) {
            const r = await render(p.id, { onProgress: prog, signal: controller.signal });
            await log(`輸出完成：${r.name}`, 'info', next.id);
          }
        } else if (next.kind === 'render') {
          const r = await render(next.project_id, { preview: !!next.payload.preview, onProgress: prog, signal: controller.signal });
          await log(`${next.payload.preview ? '預覽' : '輸出'}完成：${r.name}`, 'info', next.id);
        } else if (next.kind === 'assets') {
          const s = await analyzePending(prog, controller.signal);
          await log(`素材分析完成：${s.analyzed} 個`, 'info', next.id);
        }
        const fresh = await db.get('jobs', next.id);
        if (fresh?.status !== 'cancelled') await update(next, { status: 'done', stage: '完成', progress: 1 });
      } catch (e) {
        const cancelled = e?.name === 'AbortError';
        await update(next, { status: cancelled ? 'cancelled' : 'failed', stage: cancelled ? '已取消' : '失敗', error: cancelled ? '' : friendly(e) });
        if (!cancelled) await log(`任務失敗：${friendly(e)}`, 'error', next.id);
        if (next.project_id && !cancelled) {
          const p = await loadProject(next.project_id);
          if (p && p.status === 'new') { p.status = 'failed'; await saveProject(p); }
        }
      }
    }
  } finally {
    running = false;
    controller = null;
    keepAwake(false);
  }
}

function friendly(e) {
  const m = String(e?.message || e);
  if (/QuotaExceeded|quota/i.test(m)) return '手機儲存空間不足：請刪除舊專案或成品後再試';
  if (/out of memory|allocation|RangeError: Array buffer/i.test(m)) return '記憶體不足：影片太長，請分段剪輯（建議 10 分鐘內）或改用較小的語音模型';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return '下載模型失敗：請確認網路連線（只有第一次需要網路）';
  return m;
}
