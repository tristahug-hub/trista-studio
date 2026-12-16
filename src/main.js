// TRISTA AI STUDIO — 主程式：分頁、剪輯首頁、專案列表、設定
import { $, $$, esc, fmtDate, fmtSize, fmtT, toast, pickFiles, confirmSheet, check, select } from './ui/dom.js';
import { listTemplates } from './core/library.js';
import { createProject, listProjects, deleteProject } from './core/project.js';
import { addJob, cancelJob, clearFinished, listJobs, onJobs, recover, retryJob } from './core/jobs.js';
import { db, kvGet, kvSet, requestPersist, storageInfo, getFile } from './core/store.js';
import { kindOf } from './core/media.js';
import { renderEditor } from './ui/editor.js';
import { setupSheet, pairFiles } from './ui/setup.js';
import { choiceToOverrides } from './core/look.js';
import { registerUserFonts } from './core/fonts.js';
import * as fonts from './core/fonts.js';
import { renderAssets, renderTemplates } from './ui/library-pages.js';
import * as api from './core/project.js';
import * as jobs from './core/jobs.js';
import * as assets from './core/assets.js';
import * as library from './core/library.js';

const view = $('#view');
const routes = { home: renderHome, projects: renderProjects, assets: renderAssets, templates: renderTemplates, settings: renderSettings };

async function route() {
  const h = decodeURIComponent(location.hash.slice(1)) || 'home';
  const base = h.split('/')[0];
  const tab = h.startsWith('p-') ? 'projects' : base === 'styles' ? 'templates' : (routes[base] ? base : 'home');
  $$('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  window.scrollTo(0, 0);
  try {
    if (h.startsWith('p-')) await renderEditor(view, h.slice(2));
    else await (base === 'styles' ? renderTemplates : routes[base] || renderHome)(view, h);
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="notice bad">畫面載入失敗：${esc(e.message)}</div>`;
  }
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------- 執行中提示
function jobPill(all) {
  const run = all.filter((j) => j.status === 'running' || j.status === 'queued');
  const pill = $('#runpill');
  pill.hidden = !run.length;
  pill.className = 'pill run';
  pill.textContent = run.length ? `處理中 ${run.length}（請保持此頁開啟）` : '';
}
let jobRefresh = null;
onJobs(async (j) => {
  const all = await listJobs();
  jobPill(all);
  if (jobRefresh) jobRefresh(all, j);
});

// ---------------------------------------------------------------- 剪輯首頁
async function renderHome(el) {
  const tpls = await listTemplates();
  let sel = await kvGet('default_template', 'direct_talk');
  if (!tpls.some((t) => t.id === sel)) sel = tpls[0].id;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const st = await storageInfo();
  el.innerHTML = `
    ${!standalone ? `<div class="notice info">💡 建議：在 Safari 按「分享」→「加入主畫面」，用起來像 App，資料也不會被系統自動清除。</div>` : ''}
    ${!st.persisted ? `<div class="notice info" id="persistTip">按一下 <a href="#" id="persist">允許長期保存資料</a>，避免素材與專案被系統清掉。</div>` : ''}
    <section class="card hero">
      <h2>放入影片，自動剪好</h2>
      <p class="muted">剪空白與贅字、調速度、配素材、上字幕，全部在這支手機上完成，影片不會上傳。</p>
      <label class="f">1. 選擇剪輯模板</label>
      <div class="chips" id="tpls">${tpls.map((t) => `<button class="chip ${t.id === sel ? 'on' : ''}" data-id="${esc(t.id)}"><b>${esc(t.name)}</b><span>${esc(t.description || '')}</span></button>`).join('')}</div>
      <p class="muted small" id="wf"></p>
      <label class="f">2. 選擇影片或旁白音檔（可一次選多支，會依序處理）</label>
      <button class="btn big" id="pick">選擇影片／音檔</button>
      <p class="muted small">小技巧：影片和另外錄的旁白一起選，會自動配對並對齊（不用改檔名），選完會先跳出「剪輯前設定」選單。</p>
    </section>
    <section class="card">
      <div class="row"><h3 class="grow">任務進度</h3><button class="btn sm soft" id="clear">清除已完成</button></div>
      <div id="jobs"></div>
    </section>`;
  const wf = () => {
    const t = tpls.find((x) => x.id === sel);
    $('#wf').textContent = t.workflow === 'voiceover' ? '流程：先錄旁白再配素材（畫面全部由素材庫組成，請先到「素材」加入素材）' : '流程：拍攝影片為主（剪掉空白贅字，適時疊上素材）';
  };
  wf();
  $('#tpls').onclick = async (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    sel = b.dataset.id; await kvSet('default_template', sel);
    $$('#tpls .chip').forEach((c) => c.classList.toggle('on', c === b)); wf();
  };
  $('#persist')?.addEventListener('click', async (e) => { e.preventDefault(); const ok = await requestPersist(); toast(ok ? '已允許長期保存' : 'Safari 未同意，加入主畫面後再試一次'); if (ok) $('#persistTip').remove(); });
  $('#pick').onclick = async () => {
    const files = await pickFiles('video/*,audio/*,.mov,.mp4,.m4a,.mp3,.wav', true);
    if (!files.length) return;
    await startJobs(files, sel);
  };
  $('#clear').onclick = async () => { await clearFinished(); drawJobs(await listJobs()); };
  const drawJobs = async (all) => {
    const box = $('#jobs'); if (!box) return;
    if (!all.length) { box.innerHTML = '<div class="empty">還沒有任務。選擇影片後會出現在這裡。</div>'; return; }
    const projects = new Map((await listProjects()).map((p) => [p.id, p]));
    box.innerHTML = all.slice(0, 30).map((j) => {
      const p = projects.get(j.project_id);
      const name = p ? p.name : j.kind === 'assets' ? '素材畫面辨識' : '（已刪除）';
      const label = { queued: '等待中', running: '處理中', done: '完成', failed: '失敗', cancelled: '已取消' }[j.status];
      return `<div class="job" data-id="${esc(j.id)}">
        <div class="row"><b class="grow">${esc(name)}</b><span class="tag ${j.status === 'failed' ? 'bad' : j.status === 'done' ? 'ai' : ''}">${label}</span></div>
        <div class="muted small">${esc(j.stage || '')}${j.status === 'running' ? ` ${Math.round((j.progress || 0) * 100)}%` : ''}</div>
        ${j.status === 'running' || j.status === 'queued' ? `<div class="bar"><i style="width:${Math.round((j.progress || 0) * 100)}%"></i></div>` : ''}
        ${j.error ? `<div class="err">${esc(j.error)}</div>` : ''}
        <div class="row" style="margin-top:6px">
          ${p && j.status === 'done' ? `<a class="btn sm" href="#p-${esc(p.id)}">查看與修改${p.review_count ? `（${p.review_count} 項待確認）` : ''}</a>` : ''}
          ${j.status === 'failed' || j.status === 'cancelled' ? '<button class="btn sm soft" data-retry>重試</button>' : ''}
          ${j.status === 'running' || j.status === 'queued' ? '<button class="btn sm line" data-cancel>取消</button>' : ''}
        </div></div>`;
    }).join('');
  };
  $('#jobs').onclick = async (e) => {
    const id = e.target.closest('.job')?.dataset.id;
    if (e.target.matches('[data-retry]')) await retryJob(id);
    if (e.target.matches('[data-cancel]')) await cancelJob(id);
  };
  jobRefresh = (all) => drawJobs(all);
  drawJobs(await listJobs());
}

/** 選好檔案 → 剪輯前設定選單（配對、風格）→ 建立專案 → 排入佇列
 *  opts.setup=false：不顯示選單（測試用）；opts.choice：直接指定選擇 */
export async function startJobs(files, templateId, opts = {}) {
  let pairs = pairFiles(files);
  if (!pairs.length) { toast('沒有可用的影片或音檔'); return; }
  let choice = opts.choice || null;
  if (opts.setup !== false && !opts.choice) {
    const r = await setupSheet(files, templateId);
    if (!r) return;
    ({ pairs, templateId, choice } = r);
    await kvSet('default_template', templateId);
  }
  const tpl = (await listTemplates()).find((t) => t.id === templateId);
  const overrides = choice ? choiceToOverrides(choice, tpl) : null;
  // 重複檢查（同一個檔案已處理過）
  const known = new Set((await listProjects()).map((p) => `${p.source.name}|${p.source.size}`));
  let n = 0;
  for (const pr of pairs) {
    const main = pr.video || pr.audio;
    if (known.has(`${main.name}|${main.size}`) && opts.setup !== false && !(await confirmSheet(`「${main.name}」之前剪過了，要再剪一次嗎？`, '再剪一次'))) continue;
    toast(`保存原始檔副本：${main.name}`);
    const p = await createProject({ ...pr, templateId, overrides }, () => {});
    await addJob('process', p.id, {});
    n++;
  }
  if (n) toast(`已加入 ${n} 個任務，處理中請保持此頁開啟`);
}

// ---------------------------------------------------------------- 專案
async function renderProjects(el) {
  const ps = await listProjects();
  el.innerHTML = `<section class="card"><h2>專案與輸出</h2>
    ${ps.length ? `<div class="plist">${ps.map((p) => `
      <div class="item" data-id="${esc(p.id)}">
        <div class="thumb">${p.template?.workflow === 'voiceover' ? '旁白' : '影片'}</div>
        <div class="grow"><b>${esc(p.name)}</b>
          <div class="muted small">${esc(p.template?.name || '')} · ${fmtDate(p.created)} · ${fmtT(p.source?.duration)} → ${p.out_duration ? fmtT(p.out_duration) : '—'}</div>
          <div>${statusTag(p)}${p.review_count ? `<span class="tag warn">${p.review_count} 項待確認</span>` : ''}${(p.outputs || []).length ? `<span class="tag">成品 ${p.outputs.length}</span>` : ''}${(p.warnings || []).some((w) => w.type === 'broll_missing') ? '<span class="tag warn">素材不足</span>' : ''}</div>
        </div></div>`).join('')}</div>` : '<div class="empty">還沒有專案</div>'}
    </section>`;
  el.querySelector('.plist')?.addEventListener('click', (e) => { const id = e.target.closest('.item')?.dataset.id; if (id) location.hash = 'p-' + id; });
}
const statusTag = (p) => `<span class="tag ${p.status === 'failed' ? 'bad' : p.status === 'done' ? 'ai' : ''}">${{ new: '等待分析', analyzed: '已分析', done: '已輸出', failed: '失敗' }[p.status] || p.status}</span>`;

// ---------------------------------------------------------------- 設定
async function renderSettings(el) {
  const st = await storageInfo();
  const logs = (await db.all('logs')).sort((a, b) => b.ts - a.ts).slice(0, 60);
  const s = {
    use_gpu: await kvGet('use_gpu', true), vision_enabled: await kvGet('vision_enabled', true),
    keep_source_copy: await kvGet('keep_source_copy', true),
  };
  const caps = await capabilities();
  el.innerHTML = `
    <section class="card"><h2>設定</h2>
      ${check('use_gpu', '使用 GPU 加速 AI（WebGPU）', s.use_gpu, caps.gpu ? '此裝置支援，速度較快' : '此裝置瀏覽器不支援 WebGPU，會自動改用 CPU')}
      ${check('vision_enabled', '素材畫面辨識（AI 看懂畫面內容）', s.vision_enabled, '第一次使用下載約 200MB 模型；關閉則只用檔名與標籤配對')}
      ${check('keep_source_copy', '保存原始檔副本到 App 內', s.keep_source_copy, '關掉網頁後仍可繼續修改；會佔用手機空間（原檔不會被改動）')}
    </section>
    <section class="card"><h3>這台裝置的能力</h3>
      <div class="small">${Object.entries(caps.list).map(([k, v]) => `<div class="row"><span class="grow">${esc(k)}</span><span class="tag ${v ? 'ai' : 'bad'}">${v ? '可以' : '不支援'}</span></div>`).join('')}</div>
    </section>
    <section class="card"><h3>儲存空間</h3>
      <p class="muted">已使用 ${fmtSize(st.usage)}${st.quota ? ` ／ 可用上限約 ${fmtSize(st.quota)}` : ''}　${st.persisted ? '<span class="tag ai">已允許長期保存</span>' : '<span class="tag warn">未允許長期保存</span>'}</p>
      <div class="row"><button class="btn sm soft" id="persist">允許長期保存</button><button class="btn sm danger" id="wipe">清除所有資料…</button></div>
    </section>
    <section class="card"><h3>紀錄（最近 60 筆）</h3>
      ${logs.length ? logs.map((l) => `<div class="small" style="padding:4px 0;border-bottom:1px dashed var(--line)"><span class="tag ${l.level === 'error' ? 'bad' : ''}">${fmtDate(l.ts)}</span>${esc(l.message)}</div>`).join('') : '<div class="empty">沒有紀錄</div>'}
    </section>
    <section class="card"><h3>關於與隱私</h3>
      <p class="muted small">所有剪輯運算都在這支手機的瀏覽器內完成；影片、音檔、素材不會上傳到任何伺服器。只有第一次使用 AI 功能時，會從 Hugging Face 免費下載開源模型（Whisper 語音辨識、Chinese-CLIP 畫面辨識），之後存在手機裡可離線使用。版本 <span id="ver"></span></p>
    </section>`;
  el.querySelectorAll('[data-k]').forEach((x) => x.addEventListener('change', () => kvSet(x.dataset.k, x.checked)));
  $('#persist').onclick = async () => toast((await requestPersist()) ? '已允許長期保存' : 'Safari 未同意（加入主畫面後再試）');
  $('#wipe').onclick = async () => {
    if (!(await confirmSheet('確定清除所有專案、素材、模板與成品？（手機相簿裡的影片不受影響）', '全部清除', true))) return;
    indexedDB.deleteDatabase('trista-studio');
    const root = await navigator.storage.getDirectory();
    for await (const [name] of root.entries()) await root.removeEntry(name, { recursive: true });
    location.reload();
  };
  fetch('version.txt').then((r) => r.text()).then((v) => { $('#ver').textContent = v; }).catch(() => {});
}

async function capabilities() {
  const list = {};
  list['影片解碼／編碼（WebCodecs）'] = 'VideoEncoder' in window;
  list['App 內檔案空間（OPFS）'] = !!navigator.storage?.getDirectory;
  list['GPU 加速（WebGPU）'] = 'gpu' in navigator;
  list['剪輯時保持螢幕不關閉'] = 'wakeLock' in navigator;
  list['分享到相簿'] = !!navigator.canShare;
  return { gpu: 'gpu' in navigator, list };
}

// ---------------------------------------------------------------- 啟動
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
listJobs().then(jobPill);
registerUserFonts().catch(() => {});
recover();
route();

// 給除錯與自動化測試使用
window.trista = { api, jobs, assets, library, fonts, startJobs, pairFiles, db, getFile, kvSet };
