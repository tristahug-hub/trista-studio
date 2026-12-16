// 專案「預覽與修改」：即時預覽（跳過被剪片段＋疊字幕）、確認刪除項目、改字幕、換素材、調設定、輸出
import { $, $$, esc, fmtDate, fmtSize, fmtT, toast, sheet, confirmSheet, promptSheet, saveOut, slider, select, check, bindForm } from './dom.js';
import { loadProject, saveProject, timemap, styleFor, rebuildLines, sourceFiles, deleteProject, changeTemplate, attachFile } from '../core/project.js';
import { listStyles, listTemplates } from '../core/library.js';
import { addJob, onJobs, listJobs } from '../core/jobs.js';
import { outputLines } from '../core/subtitles.js';
import { drawLine, drawTitle, lookOf, lookFonts, PALETTES, ROLES } from '../core/look.js';
import { registerUserFonts, allFonts } from '../core/fonts.js';
import { loadFont } from '../core/render.js';
import { layout, loadAssets, rankForLines, planBroll } from '../core/matcher.js';
import { getFile, db, removeFile } from '../core/store.js';
import { outSize, ASPECTS } from '../core/render.js';
import { plain } from '../core/text.js';
import { listAssets } from '../core/assets.js';

let cleanup = [];
const thumbCache = new Map();
async function thumbURL(assetId) {
  if (thumbCache.has(assetId)) return thumbCache.get(assetId);
  const a = await db.get('assets', assetId);
  let url = '';
  if (a?.thumbPath) { const f = await getFile(a.thumbPath); if (f) url = URL.createObjectURL(f); }
  thumbCache.set(assetId, url);
  return url;
}

export async function renderEditor(el, pid) {
  cleanup.forEach((fn) => fn()); cleanup = [];
  let p = await loadProject(pid);
  if (!p) { el.innerHTML = '<div class="notice bad">找不到這個專案</div>'; return; }
  let tab = sessionStorage.getItem('ed-tab') || 'review';
  let tmap = null, st = null, outL = [], shots = [], look = null;
  const voiceover = () => p.template.workflow === 'voiceover' || !p.source.hasVideo;

  const recompute = async () => {
    try { tmap = timemap(p); } catch (e) { tmap = null; }
    st = await styleFor(p);
    if (!p.template.look) p.template.look = lookOf(p.template);
    look = lookOf(p.template);
    await registerUserFonts();
    for (const fam of lookFonts(look, st)) loadFont({ ...st, font: fam }, p.lines.map((l) => l.text).join('') + (look.title.text || ''));
    outL = tmap ? outputLines(p.lines, tmap) : [];
    shots = tmap ? layout(p, tmap) : [];
    for (const s of shots) if (s.asset_id) s.thumb = await thumbURL(s.asset_id);
  };
  let saveTimer;
  const persist = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => saveProject(p), 400); };
  await recompute();

  const busy = (await listJobs()).find((j) => j.project_id === pid && ['running', 'queued'].includes(j.status));
  const [W, H] = outSize(p, true);
  el.innerHTML = `
    <div class="row" style="margin-bottom:8px"><a href="#projects" class="btn sm soft">‹ 專案</a><h2 class="grow" style="margin:0;font-size:19px" id="pname">${esc(p.name)}</h2><button class="btn sm soft" id="rename">改名</button></div>
    <div class="muted small" style="margin-bottom:8px">${esc(p.template.name)} · 原片 ${fmtT(p.source.duration)} → 成品 <b id="outdur">${tmap ? fmtT(tmap.total) : '—'}</b></div>
    <div id="warns"></div>
    ${busy ? `<div class="notice info">此專案正在處理：${esc(busy.stage)}… 完成後會自動更新。</div>` : ''}
    ${p.status === 'new' && !busy ? '<div class="notice">這個專案還沒分析完成。<button class="btn sm" id="reanalyze0">開始分析</button></div>' : ''}
    <div class="stage" id="stage" style="aspect-ratio:${W}/${H}">
      <video id="vid" playsinline preload="auto" class="${p.template.output.fit === 'fill' ? 'fill' : ''}"></video>
      <canvas class="ov" id="ov" width="${W}" height="${H}"></canvas>
      <div class="tap" id="tap">▶ 點一下預覽剪輯結果</div>
    </div>
    <div class="ctrl"><button class="btn sm" id="play">▶</button><input type="range" id="seek" min="0" max="${tmap ? tmap.total.toFixed(2) : 1}" step="0.05" value="0" class="grow" style="flex:1"><span class="t" id="tt">0:00.0</span></div>
    <p class="muted small">預覽會自動跳過要刪除的片段並套用倍速與字幕；素材以縮圖示意。要看最終畫質請到「輸出」。</p>
    <div class="seg" id="seg">${[['review', '刪除項目'], ['words', '逐字稿'], ['subs', '字幕'], ['broll', '素材'], ['opts', '設定'], ['out', '輸出']].map(([k, v]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${v}</button>`).join('')}</div>
    <section class="card" id="panel"></section>`;

  const vid = $('#vid'), ov = $('#ov'), ctx = ov.getContext('2d');
  let audioEl = null;
  // ---- 載入原始檔給預覽
  try {
    const f = await sourceFiles(p);
    if (f.video) {
      vid.src = URL.createObjectURL(f.video);
      if (f.separateAudio) { vid.muted = true; audioEl = new Audio(URL.createObjectURL(f.voice)); }
    } else { audioEl = new Audio(URL.createObjectURL(f.voice)); vid.hidden = true; }
  } catch (e) {
    $('#tap').innerHTML = `<div style="padding:16px;text-align:center">${esc(e.message)}<br><button class="btn sm" id="relink" style="margin-top:8px">重新選取原始檔</button></div>`;
    $('#relink').onclick = async () => { const fs = await (await import('./dom.js')).pickFiles('video/*,audio/*', true); fs.forEach((x) => attachFile(p, x)); renderEditor(el, pid); };
  }
  const media = () => (vid.hidden ? audioEl : vid);
  const offset = () => p.source.sync?.offset || 0;
  const speed = () => +p.template.speed || 1;
  let playing = false;
  const setRate = () => { vid.playbackRate = speed(); if (audioEl) audioEl.playbackRate = speed(); vid.preservesPitch = true; if (audioEl) audioEl.preservesPitch = true; };
  const seekSrc = (t) => { if (!vid.hidden) vid.currentTime = t; if (audioEl) audioEl.currentTime = Math.max(0, t - (vid.hidden ? 0 : offset())); };
  const srcTime = () => (vid.hidden ? audioEl.currentTime : vid.currentTime);

  const draw = () => {
    ctx.clearRect(0, 0, W, H);
    if (!tmap) return;
    const t = srcTime();
    const T = tmap.map(t);
    $('#tt').textContent = `${fmtT(T)} / ${fmtT(tmap.total)}`;
    if (!seeking) $('#seek').value = T.toFixed(2);
    for (const s of shots) {
      if (T < s.out_start || T >= s.out_end) continue;
      const img = s.thumb ? imgOf(s.thumb) : null;
      if (voiceover() || p.template.broll.mode !== 'pip') {
        if (img?.complete && img.naturalWidth) coverDraw(ctx, img, 0, 0, W, H);
        else if (voiceover()) { ctx.fillStyle = p.template.broll.fallback_color || '#EFE4D6'; ctx.fillRect(0, 0, W, H); }
        if (s.missing) { ctx.fillStyle = 'rgba(160,110,60,.9)'; ctx.font = `700 ${W / 22}px sans-serif`; ctx.fillText('（此句無合適素材）', W * 0.06, H * 0.1); }
      } else if (img?.complete) { const pw = W * 0.42, ph = pw * (W < H ? 4 / 3 : 9 / 16); coverDraw(ctx, img, W - pw - W * 0.05, H * 0.12, pw, ph); }
    }
    const li = outL.findIndex((l) => T >= l.start && T < l.end);
    if (li >= 0 && p.template.subtitle.enabled !== false) drawLine(ctx, W, H, outL[li], st, look, li, T - outL[li].start, outL[li].end - outL[li].start);
    drawTitle(ctx, W, H, look, st, T);
  };
  const imgs = new Map();
  const imgOf = (url) => { if (!imgs.has(url)) { const i = new Image(); i.src = url; imgs.set(url, i); } return imgs.get(url); };
  const coverDraw = (c, img, x, y, w, h) => { const k = Math.max(w / img.naturalWidth, h / img.naturalHeight); c.save(); c.beginPath(); c.rect(x, y, w, h); c.clip(); c.drawImage(img, x + (w - img.naturalWidth * k) / 2, y + (h - img.naturalHeight * k) / 2, img.naturalWidth * k, img.naturalHeight * k); c.restore(); };

  let raf;
  const loop = () => {
    if (playing && tmap) {
      const t = srcTime();
      if (!tmap.contains(t)) {
        const nt = tmap.nextKept(t);
        if (nt == null) { pause(); seekSrc(tmap.segments[0][0]); } else seekSrc(nt);
      } else if (audioEl && !vid.hidden && Math.abs(audioEl.currentTime - (t - offset())) > 0.15) audioEl.currentTime = Math.max(0, t - offset());
    }
    draw();
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  cleanup.push(() => { cancelAnimationFrame(raf); vid.pause(); audioEl?.pause(); });
  const play = async () => {
    if (!tmap) return;
    setRate();
    if (!tmap.contains(srcTime())) seekSrc(tmap.nextKept(srcTime()) ?? tmap.segments[0][0]);
    try { if (!vid.hidden) await vid.play(); if (audioEl) await audioEl.play(); playing = true; $('#play').textContent = '❚❚'; $('#tap').hidden = true; } catch (e) { toast('無法播放：' + e.message); }
  };
  const pause = () => { playing = false; vid.pause(); audioEl?.pause(); $('#play').textContent = '▶'; };
  $('#play').onclick = () => (playing ? pause() : play());
  $('#tap').onclick = () => play();
  let seeking = false;
  $('#seek').addEventListener('input', (e) => { seeking = true; if (tmap) seekSrc(tmap.unmap(+e.target.value)); });
  $('#seek').addEventListener('change', () => { seeking = false; });
  const previewAt = (srcT) => { pause(); seekSrc(Math.max(0, srcT - 1.2)); play(); setTimeout(pause, 3500); };

  // ---- 提醒
  const drawWarns = () => {
    $('#warns').innerHTML = (p.warnings || []).map((w) => `<div class="notice ${w.type === 'info' ? 'info' : ''}">${esc(w.text)}</div>`).join('')
      + (p.review_count ? `<div class="notice">有 <b>${p.review_count}</b> 個低信心刪除項目等你確認（預設先保留）。到「刪除項目」逐一確認。</div>` : '');
  };
  drawWarns();

  const changed = async (opt = {}) => {
    if (opt.lines) await rebuildLines(p);
    await recompute();
    $('#outdur').textContent = tmap ? fmtT(tmap.total) : '—';
    $('#seek').max = tmap ? tmap.total.toFixed(2) : 1;
    p.review_count = p.cuts.filter((c) => c.status === 'review').length;
    drawWarns();
    persist();
  };

  // ---------------------------------------------------------------- 分頁內容
  const panels = {
    review() {
      const rev = p.cuts.filter((c) => c.status === 'review');
      const other = p.cuts.filter((c) => c.status !== 'review');
      const row = (c) => `<div class="cutrow" data-id="${c.id}"><div class="grow"><div><b>${esc(c.label)}</b> <span class="k">${fmtT(c.s)}–${fmtT(c.e)} · 信心 ${Math.round(c.conf * 100)}%</span></div><div class="small">${esc(c.text || '')}</div></div>
        <button class="btn sm soft" data-a="hear">▶</button>
        <button class="btn sm ${c.status === 'cut' ? '' : 'line'}" data-a="cut">${c.status === 'cut' ? '已刪除' : '刪除'}</button>
        <button class="btn sm ${c.status === 'keep' ? '' : 'line'}" data-a="keep">${c.status === 'keep' ? '已保留' : '保留'}</button></div>`;
      return `<h3>待確認（${rev.length}）</h3>
        ${rev.length ? `<div class="row" style="margin-bottom:6px"><button class="btn sm" data-all="cut">全部刪除</button><button class="btn sm soft" data-all="keep">全部保留</button></div>${rev.map(row).join('')}` : '<p class="muted">沒有需要確認的項目 👍</p>'}
        <hr><details><summary><b>其他刪除項目（${other.length}）</b>　<span class="muted small">可還原被刪的片段</span></summary>${other.map(row).join('')}</details>`;
    },
    words() {
      if (!p.words.length) return '<p class="muted">沒有逐字稿</p>';
      const cutAt = (t) => p.cuts.find((c) => c.s <= t && t < c.e && c.status !== 'keep');
      let html = '<p class="muted small">點一下字就可以刪除／還原。<span class="w cut">刪除線</span>＝會剪掉，<span class="w review">黃色</span>＝待確認。</p><div class="words">';
      let prevE = 0;
      p.words.forEach((w, i) => {
        const gapCut = p.cuts.find((c) => ['pause', 'lead', 'tail'].includes(c.kind) && c.s >= prevE - 0.3 && c.e <= w.s + 0.3);
        if (gapCut) html += `<span class="gap ${gapCut.status}" data-cut="${gapCut.id}">停頓 ${(gapCut.e - gapCut.s).toFixed(1)}s</span>`;
        const c = cutAt((w.s + w.e) / 2);
        html += `<span class="w ${c ? c.status : ''}" data-i="${i}">${esc(w.t)}</span>`;
        prevE = w.e;
      });
      return html + '</div>';
    },
    subs() {
      return `<p class="muted small">直接修改文字；用【】框起來的詞會「重點跳色」，例如：這個【真的很重要】。右邊可把這句改成「金句」（畫面中間放大）或「字卡」（上方資訊卡）。</p>
        <div class="row"><button class="btn sm soft" id="rebuild">依目前剪輯重新產生字幕</button></div>
        ${p.lines.map((l) => `<div class="line-ed"><span class="t">${tmap ? fmtT(tmap.map(l.s)) : fmtT(l.s)}</span><input type="text" data-line="${l.id}" value="${esc(l.text)}"><select data-kind="${l.id}" class="kind">${[['', '一般'], ['quote', '金句'], ['card', '字卡']].map(([v, n]) => `<option value="${v}" ${(l.kind || '') === v ? 'selected' : ''}>${n}</option>`).join('')}</select></div>`).join('') || '<p class="muted">沒有字幕</p>'}`;
    },
    broll() {
      const vo = voiceover();
      const miss = shots.filter((s) => s.missing).length;
      return `<p class="muted small">${vo ? '旁白模式：每個畫面都來自素材庫。' : '口播模式：在適合的句子疊上素材。'}分數低於門檻的句子不會硬配素材。</p>
        ${miss ? `<div class="notice">${miss} 個畫面找不到合適素材（目前用底色代替）。可以到「素材」頁補充素材後按「重新配對」。</div>` : ''}
        <div class="row"><button class="btn sm soft" id="replan">重新配對素材</button></div>
        ${shots.map((s) => `<div class="shot" data-id="${esc(s.id)}"><div class="im" style="${s.thumb ? `background-image:url(${s.thumb})` : ''}">${s.thumb ? '' : s.missing ? '無素材' : ''}</div>
          <div><div class="small muted">${fmtT(s.out_start)}–${fmtT(s.out_end)}</div><div>${esc(s.text || '')}</div>
          <div class="small">${s.missing ? '<span class="tag warn">素材不足</span>' : `<span class="tag">${esc(s.name || '')}</span><span class="tag ai">${esc(s.why || '')} ${s.score ?? ''}</span>`}</div>
          <div class="row" style="margin-top:4px"><button class="btn sm soft" data-a="swap">換素材</button>${vo ? '' : '<button class="btn sm line" data-a="del">移除</button>'}</div></div></div>`).join('') || '<p class="muted">沒有配到素材</p>'}`;
    },
    opts() {
      return `<div id="optf">
        ${slider('speed', '影片速度（倍）', p.template.speed, 0.8, 1.6, 0.05, 'x')}
        ${select('output.aspect', '輸出比例', p.template.output.aspect, [['9:16', '9:16 直式（Reels／Shorts）'], ['16:9', '16:9 橫式（YouTube）'], ['1:1', '1:1 方形'], ['original', '跟原片一樣']])}
        ${select('output.fit', '比例不同時', p.template.output.fit, [['blur', '模糊背景'], ['fill', '裁切填滿'], ['fit', '黑邊']])}
        ${select('output.quality', '畫質', p.template.output.quality, [['high', '高（檔案較大）'], ['standard', '標準'], ['small', '小檔案']])}
        <label class="f">字幕樣式</label><select data-k="subtitle.style" id="stsel"></select>
        ${select('look.palette', '主色', look.palette, Object.entries(PALETTES).map(([k, v]) => [k, v.name]))}
        <label class="f">開場標題（空白＝不加）</label><input type="text" data-k="look.title.text" value="${esc(look.title.text || '')}">
        <div id="rolef"></div>
        ${check('subtitle.enabled', '加上字幕', p.template.subtitle.enabled)}
        ${check('audio.normalize', '音量平衡（自動調整人聲大小）', p.template.audio.normalize)}
        ${check('audio.bgm.enabled', '背景音樂（人聲時自動變小聲）', p.template.audio.bgm.enabled)}
        <label class="f">背景音樂</label><select data-k="audio.bgm.track" id="bgmsel"><option value="">隨機挑選</option></select>
        ${slider('audio.bgm.volume_db', '音樂音量（dB）', p.template.audio.bgm.volume_db, -35, -8, 1, ' dB')}
        ${slider('audio.bgm.duck_db', '說話時音樂再降低（dB）', p.template.audio.bgm.duck_db, -20, 0, 1, ' dB')}
        <hr>
        <label class="f">套用其他模板的設定</label><select id="tplsel"></select>
        <div class="row" style="margin-top:8px"><button class="btn sm soft" id="applyTpl">只套用輸出／字幕／音樂設定</button><button class="btn sm line" id="reanalyze">依模板重新分析</button></div>
        <hr><button class="btn sm danger" id="delproj">刪除這個專案</button>
      </div>`;
    },
    out() {
      return `<button class="btn big" id="render">輸出成品 MP4</button>
        <div class="row" style="margin:10px 0"><button class="btn sm soft" id="preview">產生低畫質預覽影片</button><button class="btn sm soft" id="exportp">匯出專案設定</button></div>
        <p class="muted small">輸出期間請保持此頁開啟、不要鎖定螢幕。完成後按「儲存影片」→ 選「儲存影片」即可存到相簿。</p>
        ${p.preview ? `<div class="notice info">預覽影片 ${fmtSize(p.preview.size)} <button class="btn sm" data-open="${esc(p.preview.path)}">播放</button></div>` : ''}
        <h3>成品（${(p.outputs || []).length}）</h3>
        ${(p.outputs || []).map((o, i) => `<div class="job"><b>${esc(o.name)}</b><div class="muted small">${fmtDate(o.created)} · ${fmtT(o.duration)} · ${o.width}×${o.height} · ${fmtSize(o.size)}</div>
          <div class="row" style="margin-top:6px"><button class="btn sm" data-save="${i}" data-f="path">儲存影片</button><button class="btn sm soft" data-save="${i}" data-f="srtPath">SRT 字幕</button><button class="btn sm soft" data-save="${i}" data-f="timelinePath">剪輯時間軸</button><button class="btn sm soft" data-save="${i}" data-f="csvPath">素材對應</button><button class="btn sm line" data-delout="${i}">刪除</button></div></div>`).join('') || '<p class="muted">還沒有成品</p>'}`;
    },
  };

  const mount = async () => {
    const panel = $('#panel');
    panel.innerHTML = panels[tab]();
    if (tab === 'review') {
      panel.onclick = async (e) => {
        const all = e.target.closest('[data-all]');
        if (all) { p.cuts.forEach((c) => { if (c.status === 'review') c.status = all.dataset.all; }); await changed({ lines: true }); mount(); return; }
        const row = e.target.closest('.cutrow'); const a = e.target.closest('[data-a]')?.dataset.a;
        if (!row || !a) return;
        const c = p.cuts.find((x) => x.id === row.dataset.id);
        if (a === 'hear') return previewAt(c.s);
        c.status = a; await changed({ lines: true }); mount();
      };
    }
    if (tab === 'words') {
      panel.onclick = async (e) => {
        const g = e.target.closest('[data-cut]');
        if (g) { const c = p.cuts.find((x) => x.id === g.dataset.cut); c.status = c.status === 'cut' ? 'keep' : 'cut'; await changed({ lines: true }); return mount(); }
        const wEl = e.target.closest('[data-i]'); if (!wEl) return;
        const w = p.words[+wEl.dataset.i];
        const mid = (w.s + w.e) / 2;
        const c = p.cuts.find((x) => x.s <= mid && mid < x.e && x.status !== 'keep');
        if (c) c.status = c.status === 'cut' ? 'keep' : 'cut';
        else p.cuts.push({ id: 'm' + Date.now(), s: w.s, e: w.e, kind: 'manual', label: '手動刪除', text: w.t, conf: 1, status: 'cut' });
        await changed({ lines: true }); mount();
      };
    }
    if (tab === 'subs') {
      panel.querySelectorAll('[data-kind]').forEach((sel) => sel.addEventListener('change', async () => { const l = p.lines.find((x) => x.id === sel.dataset.kind); l.kind = sel.value || undefined; l.kind_manual = true; await changed(); }));
      panel.querySelectorAll('[data-line]').forEach((inp) => inp.addEventListener('change', async () => { const l = p.lines.find((x) => x.id === inp.dataset.line); l.text = inp.value; l.edited = true; await changed(); }));
      $('#rebuild').onclick = async () => { if (await confirmSheet('重新產生會覆蓋你修改過的字幕文字，確定？', '重新產生')) { await changed({ lines: true }); mount(); } };
    }
    if (tab === 'broll') {
      $('#replan').onclick = async () => { toast('重新配對中…'); p.warnings = p.warnings.filter((w) => !w.type.startsWith('broll')); await planBroll(p); await changed(); mount(); toast('已重新配對'); };
      panel.onclick = async (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a; const id = e.target.closest('.shot')?.dataset.id;
        if (!a || !id) return;
        const pl = p.placements.find((x) => x.id === id);
        if (a === 'del') { p.placements = p.placements.filter((x) => x.id !== id); await changed(); return mount(); }
        if (a === 'swap') { if (!pl) return toast('請先加入素材並按「重新配對素材」'); swapSheet(pl); }
      };
    }
    if (tab === 'opts') {
      const styles = await listStyles();
      $('#stsel').innerHTML = Object.values(styles).map((s) => `<option value="${esc(s.id)}" ${s.id === p.template.subtitle.style ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
      const music = await listAssets('music');
      $('#bgmsel').innerHTML += music.map((m) => `<option value="${esc(m.id)}" ${m.id === p.template.audio.bgm.track ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
      const tpls = await listTemplates();
      $('#tplsel').innerHTML = tpls.map((t) => `<option value="${esc(t.id)}" ${t.id === p.template_id ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
      const fl = await allFonts();
      $('#rolef').innerHTML = ROLES.map((r) => select('look.fonts.' + r.k, `${r.name}字型（${r.desc}）`, look.fonts[r.k] || '', [['', r.k === 'subtitle' ? '依字幕樣式' : '同一般字幕'], ...fl.map((f) => [f.name, f.label])])).join('');
      bindForm($('#optf'), p.template, async (k) => { await changed({ lines: k === 'subtitle.style' }); if (k === 'output.aspect' || k === 'output.fit') renderEditor(el, pid); });
      $('#applyTpl').onclick = async () => {
        const t = tpls.find((x) => x.id === $('#tplsel').value);
        Object.assign(p.template, { output: structuredClone(t.output), subtitle: structuredClone(t.subtitle), audio: structuredClone(t.audio), speed: t.speed, name: t.name });
        await changed({ lines: true }); toast('已套用'); renderEditor(el, pid);
      };
      $('#reanalyze').onclick = async () => {
        if (!(await confirmSheet('重新分析會用新模板重算刪除項目、字幕與素材（你的修改會被覆蓋）。語音辨識結果會沿用，很快。', '重新分析'))) return;
        changeTemplate(p, tpls.find((x) => x.id === $('#tplsel').value));
        await saveProject(p);
        await addJob('process', p.id, { reanalyze: true, render: false });
        toast('已排入佇列'); location.hash = 'home';
      };
      $('#delproj').onclick = async () => { if (await confirmSheet('刪除專案與它的成品？（相簿裡已存的影片不受影響）', '刪除', true)) { await deleteProject(p); location.hash = 'projects'; } };
    }
    if (tab === 'out') {
      $('#render').onclick = async () => { await saveProject(p); await addJob('render', p.id, {}); toast('已開始輸出，進度在「剪輯」頁'); location.hash = 'home'; };
      $('#preview').onclick = async () => { await saveProject(p); await addJob('render', p.id, { preview: true }); toast('產生預覽中…'); location.hash = 'home'; };
      $('#exportp').onclick = () => saveOut(new Blob([JSON.stringify({ trista: 'project', version: 1, data: { ...p, words: p.words } }, null, 1)], { type: 'application/json' }), `${p.name}_專案設定.json`);
      panel.onclick = async (e) => {
        const sv = e.target.closest('[data-save]');
        if (sv) {
          const o = p.outputs[+sv.dataset.save]; const path = o[sv.dataset.f];
          const f = path && (await getFile(path));
          if (!f) return toast('檔案不見了');
          const ext = path.split('.').pop();
          return saveOut(f, sv.dataset.f === 'path' ? o.name : path.split('/').pop());
        }
        const op = e.target.closest('[data-open]');
        if (op) { const f = await getFile(op.dataset.open); if (f) sheet(`<video src="${URL.createObjectURL(f)}" controls playsinline style="width:100%;border-radius:12px"></video>`); return; }
        const del = e.target.closest('[data-delout]');
        if (del && (await confirmSheet('刪除這個成品檔？', '刪除', true))) {
          const o = p.outputs.splice(+del.dataset.delout, 1)[0];
          for (const k of ['path', 'srtPath', 'timelinePath', 'csvPath']) if (o[k]) await removeFile(o[k]);
          await saveProject(p); mount();
        }
      };
    }
  };

  async function swapSheet(pl) {
    const assets = (await loadAssets()).filter((a) => a.kind !== 'music');
    const line = { id: pl.line_ids?.[0] || pl.line_id, text: pl.text || '' };
    const [ranked] = await rankForLines([line], assets);
    const items = await Promise.all(ranked.slice(0, 24).map(async (r) => ({ ...r, thumb: await thumbURL(r.asset.id) })));
    sheet(`<h3>換素材</h3><p class="muted small">「${esc(pl.text || '')}」</p>
      <div class="agrid">${items.map((r, i) => `<div class="asset" data-i="${i}"><div class="im" style="background-image:url(${r.thumb})"><em>${Math.round(r.score * 100)}</em></div><div class="nm">${esc(r.asset.name)}</div></div>`).join('')}</div>
      <div class="row" style="margin-top:12px">${voiceover() ? '<button class="btn sm line" data-none>改用底色畫面</button>' : ''}<button class="btn sm soft" data-x>取消</button></div>`, (sh, close) => {
      sh.onclick = async (e) => {
        if (e.target.closest('[data-x]')) return close();
        if (e.target.closest('[data-none]')) { Object.assign(pl, { asset_id: null, name: null, missing: true, why: '手動' }); }
        else {
          const it = e.target.closest('[data-i]'); if (!it) return;
          const r = items[+it.dataset.i];
          Object.assign(pl, { asset_id: r.asset.id, name: r.asset.name, kind: r.asset.kind, offset: r.offset, score: +r.score.toFixed(2), why: '手動選擇', missing: false });
        }
        close(); await changed(); mount();
      };
    });
  }

  $('#seg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    tab = b.dataset.t; sessionStorage.setItem('ed-tab', tab);
    $$('#seg button').forEach((x) => x.classList.toggle('on', x === b));
    mount();
  };
  $('#rename').onclick = async () => { const n = await promptSheet('專案名稱', p.name); if (n) { p.name = n; $('#pname').textContent = n; persist(); } };
  $('#reanalyze0')?.addEventListener('click', async () => { await addJob('process', p.id, {}); location.hash = 'home'; });
  const off = onJobs(async (j) => { if (j && j.project_id === pid && j.status === 'done') { p = await loadProject(pid); renderEditor(el, pid); } });
  cleanup.push(off);
  const onHash = () => { if (location.hash !== '#p-' + pid) { const c = cleanup; cleanup = []; c.forEach((fn) => fn()); } };
  window.addEventListener('hashchange', onHash);
  cleanup.push(() => window.removeEventListener('hashchange', onHash));
  mount();
}
