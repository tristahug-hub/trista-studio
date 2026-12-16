// 使用者匯入的字型（例如購買的 jf 金萱、粗線體）：檔案只存在這支手機，不會上傳。
// iPhone 安裝在系統裡的字型 Safari 網頁讀不到，所以要從「檔案」匯入 .ttf / .otf / .woff 檔。
import { kvGet, kvSet, saveFile, getFile, removeFile } from './store.js';
import { FONTS } from './presets.js';

const registered = new Set();

/** 從字型檔讀出名稱（優先繁體中文名稱） */
export async function fontNameOf(buf) {
  try {
    let dv = new DataView(buf);
    let tag = dv.getUint32(0);
    if (tag === 0x74746366) { dv = new DataView(buf, 0); const off = dv.getUint32(12); return nameFromSfnt(buf, off); } // ttcf：第一套
    if (tag === 0x774f4646) return await nameFromWoff(buf); // wOFF
    if (tag === 0x00010000 || tag === 0x4f54544f || tag === 0x74727565) return nameFromSfnt(buf, 0);
  } catch { /* 讀不到就用檔名 */ }
  return null;
}

function nameFromSfnt(buf, base) {
  const dv = new DataView(buf);
  const n = dv.getUint16(base + 4);
  for (let i = 0; i < n; i++) {
    const r = base + 12 + i * 16;
    if (dv.getUint32(r) === 0x6e616d65) return parseName(new DataView(buf, dv.getUint32(r + 8), dv.getUint32(r + 12)));
  }
  return null;
}

async function nameFromWoff(buf) {
  const dv = new DataView(buf);
  const n = dv.getUint16(12);
  for (let i = 0; i < n; i++) {
    const r = 44 + i * 20;
    if (dv.getUint32(r) !== 0x6e616d65) continue;
    const off = dv.getUint32(r + 4), comp = dv.getUint32(r + 8), orig = dv.getUint32(r + 12);
    let data = buf.slice(off, off + comp);
    if (comp !== orig) data = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
    return parseName(new DataView(data));
  }
  return null;
}

function parseName(dv) {
  const count = dv.getUint16(2), strOff = dv.getUint16(4);
  const found = [];
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    const plat = dv.getUint16(r), lang = dv.getUint16(r + 4), id = dv.getUint16(r + 6), len = dv.getUint16(r + 8), off = dv.getUint16(r + 10);
    if (id !== 1 && id !== 4 && id !== 16) continue;
    let s = '';
    if (plat === 3 || plat === 0) for (let k = 0; k < len; k += 2) s += String.fromCharCode(dv.getUint16(strOff + off + k));
    else if (plat === 1 && lang === 0) for (let k = 0; k < len; k++) s += String.fromCharCode(dv.getUint8(strOff + off + k));
    else continue;
    const langRank = plat === 3 ? ({ 0x0404: 0, 0x0c04: 1, 0x1404: 1, 0x0804: 2, 0x0411: 3, 0x0409: 4 }[lang] ?? 5) : 6;
    found.push({ s: s.trim(), rank: langRank * 10 + ({ 16: 0, 1: 1, 4: 2 }[id]) });
  }
  found.sort((a, b) => a.rank - b.rank);
  return found[0]?.s || null;
}

/** .ttc 字型集合：瀏覽器不支援，取出第一套字型成為一般 .ttf */
export function ttcFirstFont(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0) !== 0x74746366) return buf;
  const off = dv.getUint32(12);
  const n = dv.getUint16(off + 4);
  const recs = [];
  for (let i = 0; i < n; i++) { const r = off + 12 + i * 16; recs.push({ tag: dv.getUint32(r), sum: dv.getUint32(r + 4), o: dv.getUint32(r + 8), len: dv.getUint32(r + 12) }); }
  let size = 12 + 16 * n;
  for (const r of recs) size += (r.len + 3) & ~3;
  const out = new ArrayBuffer(size), ov = new DataView(out), u8 = new Uint8Array(out), src = new Uint8Array(buf);
  for (let k = 0; k < 12; k++) u8[k] = src[off + k];
  let pos = 12 + 16 * n;
  recs.forEach((r, i) => {
    const h = 12 + i * 16;
    ov.setUint32(h, r.tag); ov.setUint32(h + 4, r.sum); ov.setUint32(h + 8, pos); ov.setUint32(h + 12, r.len);
    u8.set(src.subarray(r.o, r.o + r.len), pos);
    pos += (r.len + 3) & ~3;
  });
  return out;
}

export async function listUserFonts() { return (await kvGet('user_fonts', [])) || []; }

/** 匯入字型檔，回傳 {added:[名稱], skipped} */
export async function importFonts(files) {
  const list = await listUserFonts();
  const added = []; let skipped = 0;
  for (const f of files) {
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    if (!['ttf', 'otf', 'woff', 'woff2', 'ttc'].includes(ext)) { skipped++; continue; }
    if (list.some((x) => x.file === f.name && x.size === f.size)) { skipped++; continue; }
    const buf = ttcFirstFont(await f.arrayBuffer());
    let family = (await fontNameOf(buf)) || f.name.replace(/\.[^.]+$/, '');
    if (FONTS.some((x) => x.name === family) || list.some((x) => x.name === family)) family += '（匯入）';
    const id = 'f_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const path = `fonts/${id}.${ext === 'ttc' ? 'ttf' : ext}`;
    try {
      const face = new FontFace(family, buf);
      await face.load();
      document.fonts.add(face);
      registered.add(family);
    } catch (e) { skipped++; continue; }  // 不是有效字型
    await saveFile(path, ext === 'ttc' ? new Blob([buf]) : f);
    list.push({ id, name: family, file: f.name, size: f.size, path, added: Date.now() });
    added.push(family);
  }
  await kvSet('user_fonts', list);
  return { added, skipped };
}

export async function removeFont(id) {
  const list = await listUserFonts();
  const f = list.find((x) => x.id === id);
  if (f) await removeFile(f.path);
  await kvSet('user_fonts', list.filter((x) => x.id !== id));
}

/** 開 App 或輸出前呼叫：把匯入的字型登記給瀏覽器 */
export async function registerUserFonts() {
  if (typeof FontFace === 'undefined') return;
  for (const f of await listUserFonts()) {
    if (registered.has(f.name)) continue;
    try {
      const file = await getFile(f.path);
      if (!file) continue;
      const face = new FontFace(f.name, await file.arrayBuffer());
      await face.load();
      document.fonts.add(face);
      registered.add(f.name);
    } catch { /* 略過壞掉的字型 */ }
  }
}

/** 內建＋匯入的字型清單 [{name, label, user}] */
export async function allFonts() {
  const user = (await listUserFonts()).map((f) => ({ name: f.name, label: f.name + '（我的字型）', user: true, id: f.id }));
  return [...user, ...FONTS.map((f) => ({ name: f.name, label: f.label }))];
}
