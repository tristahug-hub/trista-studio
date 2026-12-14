// 模板與字幕樣式的管理：新增、複製、修改、刪除、還原預設、匯入匯出
import { BASE_TEMPLATE, BUILTIN_ORDER, builtinStyles, builtinTemplates, deepMerge, STYLE_DEFAULTS } from './presets.js';
import { db } from './store.js';

const uid = (p) => p + Math.random().toString(36).slice(2, 9);

export async function listTemplates() {
  const saved = await db.all('templates');
  const map = new Map(saved.map((t) => [t.id, t]));
  for (const b of builtinTemplates()) if (!map.has(b.id)) map.set(b.id, b);
  const all = [...map.values()].map((t) => deepMerge(BASE_TEMPLATE, t));
  const order = (t) => (BUILTIN_ORDER.includes(t.id) ? BUILTIN_ORDER.indexOf(t.id) : 100 + (t.created || 0) / 1e13);
  return all.sort((a, b) => order(a) - order(b));
}

export async function getTemplate(id) {
  const all = await listTemplates();
  return all.find((t) => t.id === id) || all.find((t) => t.id === 'direct_talk') || all[0];
}

export async function saveTemplate(t) {
  const full = deepMerge(BASE_TEMPLATE, t);
  full.id = t.id || uid('t_');
  full.created = t.created || Date.now();
  await db.put('templates', full);
  return full;
}

export async function duplicateTemplate(id, name) {
  const t = structuredClone(await getTemplate(id));
  Object.assign(t, { id: uid('t_'), name: name || `${t.name}（複製）`, builtin: false, created: Date.now() });
  return saveTemplate(t);
}

export async function deleteTemplate(id) { await db.del('templates', id); }

export async function resetTemplate(id) {
  await db.del('templates', id);
  return getTemplate(id);
}

export function exportJSON(obj, kind) {
  return JSON.stringify({ trista: kind, version: 1, data: obj }, null, 2);
}

export async function importTemplate(text) {
  const j = JSON.parse(text);
  const items = j.trista === 'templates' ? j.data : j.trista === 'template' ? [j.data] : Array.isArray(j) ? j : [j];
  const out = [];
  for (const t of items) {
    if (!t || typeof t !== 'object' || !t.name) throw new Error('這不是 TRISTA 模板檔');
    out.push(await saveTemplate({ ...t, id: uid('t_'), builtin: false, created: Date.now() }));
  }
  return out;
}

// ---------------------------------------------------------------- 字幕樣式
export async function listStyles() {
  const b = builtinStyles();
  for (const s of await db.all('styles')) b[s.id] = { ...STYLE_DEFAULTS, ...s, builtin: !!b[s.id]?.builtin && s.builtin };
  return b;
}
export async function getStyle(id) {
  const all = await listStyles();
  return all[id] || all.milktea;
}
export async function saveStyle(s) {
  const full = { ...STYLE_DEFAULTS, ...s, id: s.id || uid('s_') };
  await db.put('styles', full);
  return full;
}
export async function deleteStyle(id) { await db.del('styles', id); }
