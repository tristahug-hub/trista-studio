// 「素材」頁、「模板」頁（含字幕樣式）
import { $, $$, esc, fmtSize, fmtT, toast, sheet, confirmSheet, promptSheet, pickFiles, saveOut, slider, select, check, bindForm } from './dom.js';
import { listAssets, addAssets, updateAsset, deleteAsset, ANALYZER } from '../core/assets.js';
import { addJob, onJobs } from '../core/jobs.js';
import { getFile, kvGet } from '../core/store.js';
import { listTemplates, saveTemplate, duplicateTemplate, deleteTemplate, resetTemplate, exportJSON, importTemplate, listStyles, saveStyle, deleteStyle } from '../core/library.js';
import { BUILTIN_ORDER, FONTS, STYLE_DEFAULTS, builtinStyles } from '../core/presets.js';
import { drawSubtitle } from '../core/subtitles.js';
import { loadFont } from '../core/render.js';
import { allFonts, importFonts, listUserFonts, removeFont, registerUserFonts } from '../core/fonts.js';

const urls = new Map();
async function urlOf(path) {
  if (!path) return '';
  if (urls.has(path)) return urls.get(path);
  const f = await getFile(path);
  const u = f ? URL.createObjectURL(f) : '';
  urls.set(path, u);
  return u;
}

// ================================================================ 素材
export async function renderAssets(el) {
  let filter = '', kindTab = sessionStorage.getItem('as-tab') || 'visual';
  const draw = async () => {
    const visual = await listAssets();
    const music = await listAssets('music');
    const visionOn = await kvGet('vision_enabled', true);
    const pending = visual.filter((a) => a.analyzer !== ANALYZER && !a.error).length;
    const list = (kindTab === 'music' ? music : visual).filter((a) => !filter || [a.name, ...(a.tags || []), ...(a.user_tags || []), ...(a.vision_tags || []).map((x) => x[0])].join(' ').includes(filter));
    const totalSize = [...visual, ...music].reduce((s, a) => s + (a.size || 0), 0);
    el.innerHTML = `
      <section class="card">
        <h2>素材庫</h2>
        <p class="muted small">素材會複製一份存在這個 App 裡（原檔不動），之後每支影片都能自動配對。已分析過的素材不會重複分析。</p>
        <div class="row"><button class="btn grow" id="addv">＋ 加入影片／照片素材</button><button class="btn soft grow" id="addm">＋ 加入背景音樂</button></div>
        <div class="muted small" style="margin-top:8px">共 ${visual.length} 個畫面素材、${music.length} 首音樂 · ${fmtSize(totalSize)}</div>
        ${kindTab !== 'music' && pending ? `<div class="notice info" style="margin-top:8px">${pending} 個素材尚未做畫面辨識。${visionOn ? '<button class="btn sm" id="analyze">開始辨識</button>' : '（畫面辨識已在「設定」關閉，只用檔名與標籤配對）'}</div>` : ''}
      </section>
      <div class="seg" id="kt"><button data-k="visual" class="${kindTab === 'visual' ? 'on' : ''}">畫面素材</button><button data-k="music" class="${kindTab === 'music' ? 'on' : ''}">背景音樂</button></div>
      <input type="search" id="q" placeholder="搜尋檔名或標籤" value="${esc(filter)}" style="margin:8px 0">
      ${kindTab === 'music'
        ? (list.map((a) => `<div class="job" data-id="${a.id}"><b>🎵 ${esc(a.name)}</b><div class="muted small">${fmtT(a.duration)} · ${fmtSize(a.size)}</div><div class="row" style="margin-top:6px"><button class="btn sm soft" data-a="play">試聽</button><button class="btn sm line" data-a="del">刪除</button></div></div>`).join('') || '<p class="muted">還沒有背景音樂。可放入沒有版權問題的音樂（例如 YouTube 音效庫下載的曲目）。</p>')
        : `<div class="agrid">${(await Promise.all(list.map(async (a) => `<div class="asset" data-id="${a.id}"><div class="im" style="background-image:url(${await urlOf(a.thumbPath)})">${a.kind === 'video' ? `<em>${fmtT(a.duration)}</em>` : ''}${a.analyzer === ANALYZER ? '<i title="已辨識">✓</i>' : ''}</div><div class="nm">${esc(a.name)}</div></div>`))).join('') || '<p class="muted">還沒有素材</p>'}</div>`}`;

    $('#kt').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; kindTab = b.dataset.k; sessionStorage.setItem('as-tab', kindTab); draw(); };
    $('#q').onchange = (e) => { filter = e.target.value.trim(); draw(); };
    const add = async (music) => {
      const files = await pickFiles(music ? 'audio/*,.m4a,.mp3,.wav' : 'video/*,image/*', true);
      if (!files.length) return;
      toast(`加入 ${files.length} 個檔案中…`);
      const r = await addAssets(files, music, (s) => toast(s, 1200));
      toast(`已加入 ${r.added} 個${r.skipped ? `，略過 ${r.skipped} 個（重複或格式不支援）` : ''}`);
      if (!music && r.added && (await kvGet('vision_enabled', true))) await addJob('assets');
      draw();
    };
    $('#addv').onclick = () => add(false);
    $('#addm').onclick = () => add(true);
    $('#analyze')?.addEventListener('click', async () => { await addJob('assets'); toast('已開始畫面辨識，進度在「剪輯」頁'); });
    el.onclick = async (e) => {
      const it = e.target.closest('[data-id]'); if (!it || it.closest('#kt')) return;
      const all = [...visual, ...music];
      const a = all.find((x) => x.id === it.dataset.id);
      const act = e.target.closest('[data-a]')?.dataset.a;
      if (act === 'del') { if (await confirmSheet(`從素材庫刪除「${a.name}」？（手機相簿裡的原檔不受影響）`, '刪除', true)) { await deleteAsset(a.id); draw(); } return; }
      if (act === 'play') { sheet(`<h3>${esc(a.name)}</h3><audio src="${await urlOf(a.path)}" controls autoplay style="width:100%"></audio>`); return; }
      if (a && a.kind !== 'music') assetSheet(a, draw);
    };
  };
  await draw();
  const off = onJobs((j) => { if (j?.kind === 'assets' && j.status === 'done' && location.hash === '#assets') draw(); });
  const unhook = () => { if (location.hash !== '#assets') { off(); removeEventListener('hashchange', unhook); } };
  addEventListener('hashchange', unhook);
}

async function assetSheet(a, redraw) {
  const src = await urlOf(a.path);
  sheet(`<h3>${esc(a.name)}</h3>
    ${a.kind === 'video' ? `<video src="${src}" controls playsinline muted style="width:100%;border-radius:12px;max-height:40vh"></video>` : `<img src="${src}" style="width:100%;border-radius:12px;max-height:40vh;object-fit:contain">`}
    <div class="small" style="margin:8px 0">
      ${(a.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
      ${(a.vision_tags || []).map(([t, s]) => `<span class="tag ai">${esc(t)} ${Math.round(s * 100)}</span>`).join('')}
      ${a.analyzer === ANALYZER ? '' : '<span class="tag warn">尚未畫面辨識</span>'}
    </div>
    <label class="f">自訂標籤（用逗號分開，例如：咖啡, 早餐, 寶寶）</label>
    <input type="text" id="ut" value="${esc((a.user_tags || []).join('，'))}">
    <label class="f">描述（選填，幫助配對）</label>
    <input type="text" id="ud" value="${esc(a.description || '')}">
    <div class="row" style="margin-top:12px"><button class="btn line" id="del">刪除</button><span class="grow"></span><button class="btn soft" id="cx">取消</button><button class="btn" id="ok">儲存</button></div>`, (sh, close) => {
    sh.querySelector('#cx').onclick = close;
    sh.querySelector('#ok').onclick = async () => {
      const user_tags = sh.querySelector('#ut').value.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);
      await updateAsset(a.id, { user_tags, description: sh.querySelector('#ud').value.trim() });
      close(); toast('已儲存'); redraw();
    };
    sh.querySelector('#del').onclick = async () => { close(); if (await confirmSheet(`刪除「${a.name}」？`, '刪除', true)) { await deleteAsset(a.id); redraw(); } };
  });
}

// ================================================================ 模板 & 字幕樣式
export async function renderTemplates(el, hash) {
  if (hash?.startsWith('styles')) return renderStyles(el, hash.split('/')[1]);
  const id = hash?.split('/')[1];
  if (id) return templateEditor(el, decodeURIComponent(id));
  const tpls = await listTemplates();
  el.innerHTML = `
    <div class="seg"><button class="on">剪輯模板</button><button onclick="location.hash='styles'">字幕樣式</button></div>
    <section class="card"><p class="muted small">模板＝一整組剪輯設定（剪多緊、速度、素材、字幕、音樂、輸出比例）。點進去可以修改，所有數值都用滑桿和勾選。</p>
      <div class="row"><button class="btn sm soft" id="imp">匯入模板</button><button class="btn sm soft" id="expall">匯出全部</button></div></section>
    ${tpls.map((t) => `<div class="card tpl" data-id="${esc(t.id)}"><div class="row"><div class="grow"><b>${esc(t.name)}</b> ${t.builtin ? '<span class="tag">預設</span>' : '<span class="tag ai">自訂</span>'}
      <div class="muted small">${esc(t.description || '')}</div>
      <div class="small">${t.workflow === 'voiceover' ? '旁白配素材' : '拍攝影片'} · ${t.speed}x · ${t.output.aspect} · 停頓上限 ${t.cut.pause_max}s</div></div>
      <button class="btn sm" data-a="edit">修改</button></div>
      <div class="row" style="margin-top:8px"><button class="btn sm soft" data-a="dup">複製</button><button class="btn sm soft" data-a="exp">匯出</button>
      ${BUILTIN_ORDER.includes(t.id) ? '<button class="btn sm line" data-a="reset">還原預設</button>' : '<button class="btn sm line" data-a="del">刪除</button>'}</div></div>`).join('')}`;
  $('#imp').onclick = async () => {
    const [f] = await pickFiles('.json,application/json', false); if (!f) return;
    try { const r = await importTemplate(await f.text()); toast(`已匯入 ${r.length} 個模板`); renderTemplates(el); } catch (e) { toast('匯入失敗：' + e.message); }
  };
  $('#expall').onclick = () => saveOut(new Blob([exportJSON(tpls, 'templates')], { type: 'application/json' }), 'TRISTA_全部模板.json');
  el.onclick = async (e) => {
    const card = e.target.closest('.tpl'); const a = e.target.closest('[data-a]')?.dataset.a;
    if (!card || !a) return;
    const t = tpls.find((x) => x.id === card.dataset.id);
    if (a === 'edit') location.hash = 'templates/' + encodeURIComponent(t.id);
    if (a === 'dup') { const n = await promptSheet('新模板名稱', t.name + '（複製）'); if (n) { const c = await duplicateTemplate(t.id, n); location.hash = 'templates/' + c.id; } }
    if (a === 'exp') saveOut(new Blob([exportJSON(t, 'template')], { type: 'application/json' }), `TRISTA模板_${t.name}.json`);
    if (a === 'reset' && (await confirmSheet(`把「${t.name}」還原成原本的預設值？`, '還原'))) { await resetTemplate(t.id); renderTemplates(el); }
    if (a === 'del' && (await confirmSheet(`刪除模板「${t.name}」？`, '刪除', true))) { await deleteTemplate(t.id); renderTemplates(el); }
  };
}

async function templateEditor(el, id) {
  const tpls = await listTemplates();
  const t = structuredClone(tpls.find((x) => x.id === id));
  if (!t) { location.hash = 'templates'; return; }
  const styles = await listStyles();
  const music = await listAssets('music');
  const list = (k, label, arr, hint) => `<label class="f">${esc(label)}</label><textarea data-k="${k}" data-list="1" rows="2">${esc((arr || []).join('，'))}</textarea>${hint ? `<div class="muted small">${esc(hint)}</div>` : ''}`;
  el.innerHTML = `
    <div class="row" style="margin-bottom:8px"><a href="#templates" class="btn sm soft">‹ 模板</a><span class="grow"></span><button class="btn sm" id="save">儲存</button></div>
    <section class="card" id="f">
      <label class="f">模板名稱</label><input type="text" data-k="name" value="${esc(t.name)}">
      <label class="f">說明</label><input type="text" data-k="description" value="${esc(t.description || '')}">
      ${select('workflow', '剪輯流程', t.workflow, [['talking_head', '拍攝影片為主（口播／Vlog）'], ['voiceover', '先錄旁白再配素材']])}
      <h3>① 剪空白與贅字</h3>
      ${check('cut.pauses', '剪掉過長的停頓', t.cut.pauses)}
      ${slider('cut.pause_max', '停頓超過幾秒就剪', t.cut.pause_max, 0.2, 2.5, 0.05, ' 秒')}
      ${slider('cut.pause_keep', '句中保留的換氣停頓', t.cut.pause_keep, 0, 1, 0.05, ' 秒')}
      ${slider('cut.pause_keep_sentence', '句尾保留的情緒停頓', t.cut.pause_keep_sentence, 0, 1.5, 0.05, ' 秒')}
      ${slider('cut.silence_db', '多小聲算安靜（環境吵就調高）', t.cut.silence_db, -55, -20, 1, ' dB')}
      ${check('cut.trim_ends', '剪掉開頭與結尾的空白', t.cut.trim_ends)}
      ${check('cut.fillers', '剪掉贅字（嗯、呃…）', t.cut.fillers)}
      ${list('cut.hard_fillers', '一定剪的語助詞', t.cut.hard_fillers)}
      ${list('cut.soft_fillers', '可能是贅字的詞（前後有停頓才剪）', t.cut.soft_fillers, '像「那個」「就是」有時是正常用法，系統只在前後有停頓時處理，不確定的會留給你確認')}
      ${check('cut.stutters', '剪掉口吃重複（我我我→我）', t.cut.stutters)}
      ${list('cut.repeat_whitelist', '不算口吃的疊字', t.cut.repeat_whitelist)}
      ${check('cut.restarts', '偵測說錯重講（保留第二次）', t.cut.restarts)}
      ${slider('cut.auto_threshold', '自動刪除的信心門檻（越高越保守）', t.cut.auto_threshold, 0.5, 1, 0.05)}
      ${slider('cut.review_threshold', '需要你確認的門檻（低於此值直接保留）', t.cut.review_threshold, 0.3, 0.9, 0.05)}
      <h3>② 速度</h3>
      ${slider('speed', '影片速度（聲音音調不變）', t.speed, 0.8, 1.6, 0.05, 'x')}
      <h3>③ 語音辨識</h3>
      ${select('asr.model', '辨識模型', t.asr.model, [['tiny', '極速（約 40MB，較不準）'], ['base', '標準（約 80–150MB，建議）'], ['small', '精準（約 250–500MB，較慢、需較新 iPhone）']])}
      ${list('subtitle.glossary', '常用詞校正（錯字=正確字，例如：寶包=寶寶）', t.subtitle.glossary, '辨識常錯的品牌名、人名可以在這裡修正')}
      <h3>④ 素材配對</h3>
      ${check('broll.enabled', '口播時自動疊上素材', t.broll.enabled)}
      ${select('broll.mode', '素材呈現方式', t.broll.mode, [['fullscreen', '全畫面'], ['pip', '子母畫面（人還在畫面中）']])}
      ${select('broll.pip_position', '子畫面位置', t.broll.pip_position, [['top-right', '右上'], ['top-left', '左上'], ['bottom-right', '右下'], ['bottom-left', '左下']])}
      ${slider('broll.min_score', '配對嚴格度（越高越不會亂配）', t.broll.min_score, 0.3, 0.9, 0.05)}
      ${slider('broll.min_gap', '兩段素材至少間隔', t.broll.min_gap, 1, 15, 0.5, ' 秒')}
      ${slider('broll.max_duration', '每段素材最長', t.broll.max_duration, 1.5, 8, 0.5, ' 秒')}
      ${slider('broll.max_coverage', '素材最多佔影片比例', t.broll.max_coverage, 0.1, 0.8, 0.05)}
      ${slider('broll.shot_max', '旁白模式：每個畫面最長', t.broll.shot_max, 2, 10, 0.5, ' 秒')}
      <label class="f">找不到素材時的底色</label><input type="color" data-k="broll.fallback_color" value="${esc(t.broll.fallback_color)}">
      <h3>⑤ 字幕</h3>
      ${check('subtitle.enabled', '加上字幕', t.subtitle.enabled)}
      <label class="f">字幕樣式</label><select data-k="subtitle.style">${Object.values(styles).map((s) => `<option value="${esc(s.id)}" ${s.id === t.subtitle.style ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
      ${check('subtitle.strip_punct', '去掉標點符號', t.subtitle.strip_punct)}
      ${list('subtitle.keywords', '重點跳色的關鍵字', t.subtitle.keywords)}
      <h3>⑥ 聲音</h3>
      ${check('audio.normalize', '音量平衡', t.audio.normalize)}
      ${check('audio.bgm.enabled', '背景音樂', t.audio.bgm.enabled)}
      <label class="f">音樂</label><select data-k="audio.bgm.track"><option value="">從素材庫隨機挑選</option>${music.map((m) => `<option value="${esc(m.id)}" ${m.id === t.audio.bgm.track ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
      ${slider('audio.bgm.volume_db', '音樂音量', t.audio.bgm.volume_db, -35, -8, 1, ' dB')}
      ${check('audio.bgm.ducking', '說話時音樂自動變小聲', t.audio.bgm.ducking)}
      ${slider('audio.bgm.duck_db', '變小聲多少', t.audio.bgm.duck_db, -20, 0, 1, ' dB')}
      <h3>⑦ 輸出</h3>
      ${select('output.aspect', '比例', t.output.aspect, [['9:16', '9:16 直式'], ['16:9', '16:9 橫式'], ['1:1', '1:1 方形'], ['original', '跟原片一樣']])}
      ${select('output.fit', '比例不同時', t.output.fit, [['blur', '模糊背景'], ['fill', '裁切填滿'], ['fit', '黑邊']])}
      ${select('output.quality', '畫質', t.output.quality, [['high', '高'], ['standard', '標準'], ['small', '小檔案']])}
      ${select('output.short_side', '解析度', t.output.short_side, [[1080, '1080p'], [720, '720p（較快、較省空間）']])}
      ${select('output.fps', '每秒格數', t.output.fps, [[30, '30'], [24, '24'], [60, '60（較慢）']])}
      ${check('auto_render', '分析完自動輸出成品（關閉＝先確認再輸出）', t.auto_render !== false)}
    </section>
    <button class="btn big" id="save2">儲存模板</button>`;
  bindForm($('#f'), t, (k) => { if (k === 'output.short_side' || k === 'output.fps') t.output[k.split('.')[1]] = +t.output[k.split('.')[1]]; });
  const save = async () => { if (t.builtin) t.builtin = BUILTIN_ORDER.includes(t.id); await saveTemplate(t); toast('已儲存模板'); location.hash = 'templates'; };
  $('#save').onclick = save; $('#save2').onclick = save;
}

// ---------------------------------------------------------------- 字幕樣式
const SAMPLE = { text: '今天教你【三個方法】讓寶寶好好睡', start: 0, end: 2 };
function previewCanvas(canvas, st, aspect = [9, 16]) {
  const W = 360, H = Math.round(W * aspect[1] / aspect[0]);
  canvas.width = W * 2; canvas.height = H * 2;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#C9B29B'); g.addColorStop(1, '#7E6656');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.beginPath(); ctx.arc(W * 0.5, H * 0.38, W * 0.22, 0, 7); ctx.fill();
  drawSubtitle(ctx, W, H, SAMPLE, st, 1, 2);
}

async function renderStyles(el, editId) {
  const styles = await listStyles();
  if (editId) return styleEditor(el, styles[decodeURIComponent(editId)] || null);
  el.innerHTML = `
    <div class="seg"><button onclick="location.hash='templates'">剪輯模板</button><button class="on">字幕樣式</button></div>
    <section class="card"><p class="muted small">點選樣式即可修改字型、大小、顏色、外框、陰影、位置與重點顏色。</p><button class="btn sm" id="new">＋ 新增樣式</button></section>
    <section class="card"><h3>我的字型</h3>
      <p class="muted small">可匯入購買的字型（例如 jf 金萱、粗線體）。請先把字型檔（.ttf／.otf／.woff）存到 iPhone「檔案」App，再按匯入。字型只存在這支手機，不會上傳。（iPhone 系統裡安裝的字型，網頁讀不到，所以需要匯入檔案。）</p>
      ${(await listUserFonts()).map((f) => `<div class="row" style="padding:6px 0;border-bottom:1px dashed var(--line)"><span class="grow" style="font-family:'${esc(f.name)}';font-size:20px">${esc(f.name)}　字幕預覽 Aa</span><button class="btn sm line" data-delfont="${esc(f.id)}">刪除</button></div>`).join('') || '<p class="muted small">還沒有匯入字型</p>'}
      <button class="btn sm" id="impfont" style="margin-top:8px">＋ 匯入字型檔</button></section>
    <div class="agrid wide">${Object.values(styles).map((s) => `<div class="stylebox" data-id="${esc(s.id)}"><canvas></canvas><div class="row"><b class="grow">${esc(s.name)}</b>${s.builtin ? '' : '<span class="tag ai">自訂</span>'}</div></div>`).join('')}</div>`;
  await registerUserFonts();
  $('#impfont').onclick = async () => {
    const fs = await pickFiles('.ttf,.otf,.woff,.woff2,.ttc,font/*', true);
    if (!fs.length) return;
    const r = await importFonts(fs);
    toast(r.added.length ? `已匯入：${r.added.join('、')}` : '沒有匯入（格式不支援或已匯入過）');
    renderStyles(el);
  };
  el.querySelectorAll('[data-delfont]').forEach((b) => b.addEventListener('click', async (e) => { e.stopPropagation(); if (await confirmSheet('刪除這個字型？', '刪除', true)) { await removeFont(b.dataset.delfont); renderStyles(el); } }));
  for (const box of $$('.stylebox', el)) {
    const st = styles[box.dataset.id];
    await loadFont(st, SAMPLE.text);
    previewCanvas(box.querySelector('canvas'), { ...st, size: st.size * 2.2, offset: Math.min(st.offset, 12) }, [16, 10]);
  }
  $('#new').onclick = () => { location.hash = 'styles/new'; };
  el.onclick = (e) => { const b = e.target.closest('.stylebox'); if (b) location.hash = 'styles/' + encodeURIComponent(b.dataset.id); };
}

async function styleEditor(el, src) {
  const isBuiltin = !!builtinStyles()[src?.id];
  const st = structuredClone(src || { ...STYLE_DEFAULTS, id: '', name: '我的字幕' });
  const pct = (k) => Math.round(st[k] * 100);
  el.innerHTML = `
    <div class="row" style="margin-bottom:8px"><a href="#styles" class="btn sm soft">‹ 字幕樣式</a><span class="grow"></span><button class="btn sm" id="save">儲存</button></div>
    <div class="stage" style="aspect-ratio:9/16;max-height:52vh;margin:0 auto 10px"><canvas id="pv" style="width:100%;height:100%"></canvas></div>
    <section class="card" id="f">
      <label class="f">樣式名稱</label><input type="text" data-k="name" value="${esc(st.name)}">
      ${select('font', '字型', st.font, (await allFonts()).map((f) => [f.name, f.label]))}
      ${check('bold', '粗體', st.bold)}
      ${slider('size', '字體大小', st.size, 36, 120, 2)}
      ${slider('max_chars', '每行最多幾個字', st.max_chars, 6, 22, 1)}
      <div class="grid2"><div><label class="f">文字顏色</label><input type="color" data-k="color" value="${st.color}"></div><div><label class="f">重點跳色</label><input type="color" data-k="highlight_color" value="${st.highlight_color}"></div></div>
      ${slider('highlight_scale', '重點字放大', st.highlight_scale, 100, 140, 5, '%')}
      <div class="grid2"><div><label class="f">外框顏色</label><input type="color" data-k="outline_color" value="${st.outline_color}"></div><div>${slider('outline', '外框粗細', st.outline, 0, 12, 1)}</div></div>
      <div class="grid2"><div><label class="f">陰影顏色</label><input type="color" data-k="shadow_color" value="${st.shadow_color}"></div><div>${slider('shadow', '陰影距離', st.shadow, 0, 10, 1)}</div></div>
      ${check('box', '文字底框', st.box)}
      <div class="grid2"><div><label class="f">底框顏色</label><input type="color" data-k="box_color" value="${st.box_color}"></div><div>${slider('box_opacity', '底框透明度', st.box_opacity, 0.1, 1, 0.05)}</div></div>
      ${select('position', '位置', st.position, [['bottom', '下方'], ['middle', '中間'], ['top', '上方']])}
      ${slider('offset', '距離邊緣（%）', st.offset, 0, 30, 1, '%')}
      ${select('animation', '出現動畫', st.animation, [['none', '無'], ['fade', '淡入'], ['pop', '彈跳']])}
    </section>
    <div class="row"><button class="btn big grow" id="save2">儲存樣式</button></div>
    <div class="row" style="margin-top:10px">${src && !isBuiltin ? '<button class="btn sm danger" id="del">刪除樣式</button>' : ''}${src && isBuiltin ? '<button class="btn sm line" id="reset">還原預設</button>' : ''}<button class="btn sm soft" id="dup">另存新樣式</button></div>`;
  const cv = $('#pv');
  const redraw = async () => { await loadFont(st, SAMPLE.text); previewCanvas(cv, st, [9, 16]); };
  bindForm($('#f'), st, redraw);
  redraw();
  const save = async (asNew) => {
    const s = { ...st };
    if (asNew || !s.id) { s.id = ''; s.builtin = false; if (asNew) s.name += '（複製）'; }
    const r = await saveStyle(s);
    toast('已儲存樣式'); location.hash = 'styles';
    return r;
  };
  $('#save').onclick = () => save(false); $('#save2').onclick = () => save(false);
  $('#dup').onclick = () => save(true);
  $('#del')?.addEventListener('click', async () => { if (await confirmSheet('刪除這個樣式？使用它的模板會改用「奶茶簡約」。', '刪除', true)) { await deleteStyle(st.id); location.hash = 'styles'; } });
  $('#reset')?.addEventListener('click', async () => { await deleteStyle(st.id); toast('已還原'); location.hash = 'styles'; });
}
