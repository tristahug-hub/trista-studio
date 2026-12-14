// 介面共用工具
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmtT = (t) => { t = Math.max(0, t || 0); const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`; };
export const fmtSize = (b) => (b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round((b || 0) / 1e3) + ' KB');
export const fmtDate = (ts) => { const d = new Date(ts); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

let toastTimer;
export function toast(msg, ms = 2600) {
  let el = $('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.append(el); }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

/** 底部彈出視窗；回傳 {el, close} */
export function sheet(html, onMount) {
  const m = document.createElement('div');
  m.className = 'modal';
  m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => m.remove();
  m.addEventListener('click', (e) => { if (e.target === m) close(); });
  document.body.append(m);
  onMount && onMount(m.firstElementChild, close);
  return { el: m.firstElementChild, close };
}

export function confirmSheet(text, okLabel = '確定', danger = false) {
  return new Promise((res) => {
    sheet(`<h3>${esc(text)}</h3><div class="row" style="margin-top:14px"><button class="btn soft grow" data-no>取消</button><button class="btn grow ${danger ? 'danger' : ''}" data-ok>${esc(okLabel)}</button></div>`, (el, close) => {
      el.querySelector('[data-no]').onclick = () => { close(); res(false); };
      el.querySelector('[data-ok]').onclick = () => { close(); res(true); };
    });
  });
}

export function promptSheet(title, value = '') {
  return new Promise((res) => {
    sheet(`<h3>${esc(title)}</h3><input type="text" value="${esc(value)}"><div class="row" style="margin-top:14px"><button class="btn soft grow" data-no>取消</button><button class="btn grow" data-ok>確定</button></div>`, (el, close) => {
      const inp = el.querySelector('input'); inp.focus();
      el.querySelector('[data-no]').onclick = () => { close(); res(null); };
      el.querySelector('[data-ok]').onclick = () => { close(); res(inp.value.trim()); };
    });
  });
}

/** 選檔案（iPhone 會跳出「照片圖庫／拍照／選擇檔案」） */
export function pickFiles(accept, multiple = true) {
  return new Promise((res) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept; i.multiple = multiple;
    i.style.display = 'none';
    i.onchange = () => { res([...i.files]); i.remove(); };
    document.body.append(i);
    i.click();
  });
}

/** 存檔：iPhone 優先用分享選單（可「儲存影片」到照片），否則下載 */
export async function saveOut(blob, name) {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return 'cancel'; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return 'downloaded';
}

export const check = (id, label, on, hint = '') => `<label class="check"><input type="checkbox" data-k="${id}" ${on ? 'checked' : ''}><span>${esc(label)}${hint ? `<br><span class="muted small">${esc(hint)}</span>` : ''}</span></label>`;
export const slider = (id, label, v, min, max, step, unit = '') => `<div class="slider"><div class="row"><span>${esc(label)}</span><b data-v="${id}">${v}${unit}</b></div><input type="range" data-k="${id}" min="${min}" max="${max}" step="${step}" value="${v}" data-unit="${unit}"></div>`;
export const select = (id, label, v, opts) => `<label class="f">${esc(label)}</label><select data-k="${id}">${opts.map(([val, txt]) => `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(txt)}</option>`).join('')}</select>`;

/** 把表單元件綁到物件路徑（例如 "cut.pause_max"） */
export function bindForm(root, obj, onChange) {
  const get = (path) => path.split('.').reduce((o, k) => o?.[k], obj);
  const set = (path, val) => { const ks = path.split('.'); const last = ks.pop(); let o = obj; for (const k of ks) o = o[k] ??= {}; o[last] = val; };
  root.querySelectorAll('[data-k]').forEach((el) => {
    const k = el.dataset.k;
    const handler = () => {
      let v;
      if (el.type === 'checkbox') v = el.checked;
      else if (el.type === 'range' || el.type === 'number') v = +el.value;
      else if (el.dataset.list) v = el.value.split(/[,，、\n]/).map((x) => x.trim()).filter(Boolean);
      else v = el.value;
      set(k, v);
      const lab = root.querySelector(`[data-v="${k}"]`);
      if (lab) lab.textContent = v + (el.dataset.unit || '');
      onChange && onChange(k, v);
    };
    el.addEventListener(el.type === 'range' ? 'input' : 'change', handler);
  });
  return { get, set };
}
