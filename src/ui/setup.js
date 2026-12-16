// 剪輯前設定選單：檔案配對（不用改檔名）、速度、節奏、字型用途、主色、開場標題…
// 會記住上次的選擇，下次自動帶入（＝你習慣的風格）
import { esc, sheet, toast, pickFiles } from './dom.js';
import { kindOf } from '../core/media.js';
import { kvGet, kvSet } from '../core/store.js';
import { listTemplates, listStyles } from '../core/library.js';
import { allFonts, importFonts } from '../core/fonts.js';
import { PALETTES, ROLES } from '../core/look.js';

/** 影片＋旁白配對：先看檔名相同，其餘依拍攝／錄音時間順序配對 */
export function pairFiles(files) {
  const vids = files.filter((f) => kindOf(f) === 'video').sort((a, b) => a.lastModified - b.lastModified);
  const auds = files.filter((f) => kindOf(f) === 'audio').sort((a, b) => a.lastModified - b.lastModified);
  const stem = (f) => f.name.replace(/\.[^.]+$/, '').toLowerCase();
  const pairs = vids.map((v) => ({ video: v, audio: null }));
  const free = new Set(auds);
  for (const p of pairs) { const a = auds.find((x) => free.has(x) && stem(x) === stem(p.video)); if (a) { p.audio = a; free.delete(a); } }
  // 檔名不同：影片和音檔都有時，依時間順序一對一
  const lonely = pairs.filter((p) => !p.audio);
  const rest = [...free];
  if (lonely.length && rest.length) {
    lonely.forEach((p, i) => { if (rest[i]) { p.audio = rest[i]; free.delete(rest[i]); } });
  }
  for (const a of free) pairs.push({ video: null, audio: a });
  return pairs;
}

const optCard = (group, val, icon, title, desc, on) => `<button class="opt ${on ? 'on' : ''}" data-g="${group}" data-v="${esc(val)}">${icon ? `<i>${icon}</i>` : ''}<span><b>${esc(title)}</b>${desc ? `<small>${esc(desc)}</small>` : ''}</span></button>`;
const swatch = (cols) => `<i class="sw">${cols.map((c) => `<em style="background:${c}"></em>`).join('') || '<em style="background:linear-gradient(135deg,#fff,#ddd)"></em>'}</i>`;

/** 打開選單；回傳 {pairs, templateId, choice} 或 null（取消） */
export async function setupSheet(files, templateId) {
  const tpls = await listTemplates();
  const styles = await listStyles();
  let fonts = await allFonts();
  const pairs = pairFiles(files);
  const saved = (await kvGet('my_look', null)) || {};
  const tplOf = (id) => tpls.find((t) => t.id === id) || tpls[0];
  const c = {
    templateId, speed: saved.speed ?? null, pace: saved.pace || 'template', palette: saved.palette || 'none',
    fonts: { ...(saved.fonts || {}) }, style: saved.style || null, aspect: saved.aspect || null,
    extra: new Set(), title: '', auto_quotes: saved.auto_quotes ?? false, broll: saved.broll ?? null, bgm: saved.bgm ?? null, remember: true,
  };

  return new Promise((resolve) => {
    sheet('<div id="setup"></div>', (sh, close) => {
      const box = sh.querySelector('#setup');
      const done = (v) => { close(); resolve(v); };
      const draw = () => {
        const t = tplOf(c.templateId);
        const sp = c.speed ?? t.speed;
        const st = c.style ?? t.subtitle.style;
        const asp = c.aspect ?? t.output.aspect;
        const shown = fonts.filter((f) => f.user || c.extra.has(f.name) || Object.values(c.fonts).includes(f.name));
        box.innerHTML = `
          <h3>剪輯前設定</h3>
          <p class="muted small">${pairs.length} 個影片／旁白。選好後按最下面「完成，套用這個風格」。${Object.keys(saved).length ? '已帶入你上次的選擇。' : ''}</p>

          <div class="q">檔案配對（不用改檔名）</div>
          ${pairs.map((p, i) => `<div class="pairrow"><b>${p.video ? '🎬 ' + esc(p.video.name) : '🎙 ' + esc(p.audio.name) + '（旁白配素材）'}</b>
            ${p.video ? `<select data-pair="${i}"><option value="">用影片原本的聲音</option>${files.filter((f) => kindOf(f) === 'audio').map((a) => `<option value="${esc(a.name)}" ${p.audio === a ? 'selected' : ''}>旁白：${esc(a.name)}</option>`).join('')}</select>` : ''}</div>`).join('')}

          <div class="q">剪輯模板</div>
          <div class="opts">${tpls.map((x) => optCard('tpl', x.id, '', x.name, x.workflow === 'voiceover' ? '旁白配素材' : '拍攝影片', x.id === c.templateId)).join('')}</div>

          <div class="q">播放速度要多快？</div>
          <div class="opts">
            ${optCard('speed', 1, '▷', '原速 1.0 倍', '照原本講話速度', sp === 1)}
            ${optCard('speed', 1.1, '▷▷', '1.1 倍', '稍快，仍很自然', sp === 1.1)}
            ${optCard('speed', 1.2, '▷|', '1.2 倍', '明顯較快，適合資訊型', sp === 1.2)}
            ${![1, 1.1, 1.2].includes(sp) ? optCard('speed', sp, '', `${sp} 倍`, '模板設定', true) : ''}
          </div>

          <div class="q">停頓要剪多少？</div>
          <div class="opts">
            ${optCard('pace', 'natural', '', '保留自然', '留下換氣與情緒停頓', c.pace === 'natural')}
            ${optCard('pace', 'template', '', '照模板', `停頓超過 ${t.cut.pause_max} 秒才剪`, c.pace === 'template')}
            ${optCard('pace', 'tight', '', '剪很緊', '節奏快、幾乎不停頓', c.pace === 'tight')}
          </div>

          ${shown.map((f) => `<div class="q">${esc(f.name)} 要用在哪裡？（可複選）</div>
            <div class="opts">${ROLES.map((r) => optCard('font:' + f.name, r.k, r.icon, r.name, r.desc, c.fonts[r.k] === f.name)).join('')}</div>`).join('')}
          <div class="row" style="margin:6px 0 2px"><button class="btn sm soft" id="impfont">＋ 匯入我的字型（.ttf／.otf）</button>
            <select id="addfont" style="flex:1"><option value="">或選內建字型…</option>${fonts.filter((f) => !shown.includes(f)).map((f) => `<option value="${esc(f.name)}">${esc(f.label)}</option>`).join('')}</select></div>

          <div class="q">主色要哪個？</div>
          <div class="opts one">${Object.entries(PALETTES).map(([k, p]) => optCard('palette', k, swatch(p.swatch), p.name, p.desc || '', c.palette === k)).join('')}</div>

          <div class="q">字幕樣式</div>
          <div class="opts">${Object.values(styles).map((s) => optCard('style', s.id, '', s.name, '', s.id === st)).join('')}</div>

          <div class="q">輸出比例</div>
          <div class="opts">${[['9:16', '直式', 'Reels／Shorts'], ['16:9', '橫式', 'YouTube'], ['1:1', '方形', '貼文']].map(([v, a, b]) => optCard('aspect', v, '', `${v} ${a}`, b, asp === v)).join('')}</div>

          <div class="q">開場標題（選填，用「標題」字型顯示在開頭）</div>
          <input type="text" id="ttl" placeholder="例如：寶寶睡過夜的三個方法" value="${esc(c.title)}">

          <div class="q">其他</div>
          <label class="check"><input type="checkbox" id="aq" ${c.auto_quotes ? 'checked' : ''}><span>自動挑金句放大（有重點詞的短句，可在修改頁調整）</span></label>
          <label class="check"><input type="checkbox" id="br" ${(c.broll ?? t.broll.enabled) ? 'checked' : ''}><span>自動配素材</span></label>
          <label class="check"><input type="checkbox" id="bg" ${(c.bgm ?? t.audio.bgm.enabled) ? 'checked' : ''}><span>背景音樂</span></label>
          <label class="check"><input type="checkbox" id="rm" ${c.remember ? 'checked' : ''}><span>記住這些選擇，下次自動帶入</span></label>

          <div class="row sticky-actions"><button class="btn soft grow" id="direct">直接剪</button><button class="btn grow" id="ok">完成，套用這個風格</button></div>
          <button class="btn sm line" id="cx" style="margin-top:8px;width:100%">取消</button>`;

        box.querySelectorAll('[data-pair]').forEach((sel) => sel.addEventListener('change', () => {
          const p = pairs[+sel.dataset.pair];
          const a = files.find((f) => f.name === sel.value) || null;
          // 這個音檔若原本是獨立旁白專案，就併進來；換下來的音檔變回獨立旁白
          const was = p.audio;
          const idx = pairs.findIndex((x) => !x.video && x.audio === a);
          if (idx >= 0) pairs.splice(idx, 1);
          pairs.forEach((x) => { if (x !== p && x.audio === a && a) x.audio = null; });
          p.audio = a;
          if (was && !pairs.some((x) => x.audio === was)) pairs.push({ video: null, audio: was });
          draw();
        }));
      };
      const sync = () => {
        c.title = box.querySelector('#ttl')?.value.trim() ?? c.title;
        c.auto_quotes = box.querySelector('#aq')?.checked ?? c.auto_quotes;
        c.broll = box.querySelector('#br')?.checked ?? c.broll;
        c.bgm = box.querySelector('#bg')?.checked ?? c.bgm;
        c.remember = box.querySelector('#rm')?.checked ?? c.remember;
      };
      box.addEventListener('click', async (e) => {
        const o = e.target.closest('.opt');
        if (o) {
          sync();
          const g = o.dataset.g, v = o.dataset.v;
          if (g === 'tpl') c.templateId = v;
          if (g === 'speed') c.speed = +v;
          if (g === 'pace') c.pace = v;
          if (g === 'palette') c.palette = v;
          if (g === 'style') c.style = v;
          if (g === 'aspect') c.aspect = v;
          if (g.startsWith('font:')) { const fam = g.slice(5); c.fonts[v] = c.fonts[v] === fam ? undefined : fam; }
          draw(); return;
        }
        if (e.target.id === 'impfont') {
          sync();
          const fs = await pickFiles('.ttf,.otf,.woff,.woff2,.ttc,font/*', true);
          if (!fs.length) return;
          const r = await importFonts(fs);
          toast(r.added.length ? `已匯入：${r.added.join('、')}` : '沒有匯入（格式不支援或已匯入過）');
          fonts = await allFonts(); draw(); return;
        }
        if (e.target.id === 'cx') return done(null);
        if (e.target.id === 'direct' || e.target.id === 'ok') {
          sync();
          const choice = e.target.id === 'ok' ? { ...c, fonts: Object.fromEntries(Object.entries(c.fonts).filter(([, v]) => v)) } : null;
          if (choice && c.remember) { const { title, remember, extra, templateId: _t, ...keep } = choice; await kvSet('my_look', keep); }
          return done({ pairs, templateId: c.templateId, choice });
        }
      });
      box.addEventListener('change', (e) => {
        if (e.target.id === 'addfont' && e.target.value) { sync(); c.extra.add(e.target.value); draw(); }
      });
      draw();
    });
  });
}
