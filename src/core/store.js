// 本機儲存：IndexedDB（專案、模板、樣式、素材索引、任務、紀錄）＋ OPFS（影片、素材、成品檔案）
// 所有資料都只存在這支手機的瀏覽器裡，不會上傳。

const DB_NAME = 'trista-studio';
const DB_VER = 1;
const STORES = ['projects', 'templates', 'styles', 'assets', 'jobs', 'logs', 'kv', 'asr_cache'];
let dbp = null;

function open() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = () => {
        for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: s === 'kv' || s === 'asr_cache' ? 'key' : 'id' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
  });
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const db = {
  get: (store, key) => tx(store, 'readonly', (s) => reqP(s.get(key))),
  all: (store) => tx(store, 'readonly', (s) => reqP(s.getAll())),
  put: (store, val) => tx(store, 'readwrite', (s) => reqP(s.put(val))),
  del: (store, key) => tx(store, 'readwrite', (s) => reqP(s.delete(key))),
};

export async function kvGet(key, dflt = null) { const r = await db.get('kv', key); return r ? r.value : dflt; }
export async function kvSet(key, value) { return db.put('kv', { key, value }); }

export async function log(message, level = 'info', jobId = null) {
  const id = Date.now() + Math.random();
  await db.put('logs', { id, ts: Date.now(), level, jobId, message });
  if (level === 'error') console.error(message); else console.log(message);
}

// ---------------------------------------------------------------- OPFS 檔案
async function root() { return navigator.storage.getDirectory(); }

async function dirOf(path, create = true) {
  let d = await root();
  const parts = path.split('/').filter(Boolean);
  const name = parts.pop();
  for (const p of parts) d = await d.getDirectoryHandle(p, { create });
  return [d, name];
}

/** 把檔案寫進 App 儲存空間（讀取原檔、另存一份，不會改動原檔） */
export async function saveFile(path, blob, onProgress) {
  const [d, name] = await dirOf(path);
  const fh = await d.getFileHandle(name, { create: true });
  if (fh.createWritable) {
    const w = await fh.createWritable();
    const reader = blob.stream().getReader();
    let done = 0;
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      await w.write(value);
      done += value.byteLength;
      onProgress && onProgress(done / blob.size);
    }
    await w.close();
  } else {
    // 舊版 Safari 沒有 createWritable：交給背景執行緒用同步寫入
    await writeViaWorker(path, blob);
  }
  return path;
}

let syncWorker = null;
function writeViaWorker(path, blob) {
  if (!syncWorker) {
    const code = `onmessage = async (e) => {
      const { path, blob, id } = e.data;
      try {
        let d = await navigator.storage.getDirectory();
        const parts = path.split('/').filter(Boolean); const name = parts.pop();
        for (const p of parts) d = await d.getDirectoryHandle(p, { create: true });
        const fh = await d.getFileHandle(name, { create: true });
        const h = await fh.createSyncAccessHandle();
        h.truncate(0);
        const buf = new Uint8Array(await blob.arrayBuffer());
        h.write(buf, { at: 0 }); h.flush(); h.close();
        postMessage({ id, ok: true });
      } catch (err) { postMessage({ id, ok: false, error: String(err) }); }
    };`;
    syncWorker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  }
  return new Promise((res, rej) => {
    const id = Math.random();
    const h = (e) => { if (e.data.id !== id) return; syncWorker.removeEventListener('message', h); e.data.ok ? res() : rej(new Error(e.data.error)); };
    syncWorker.addEventListener('message', h);
    syncWorker.postMessage({ path, blob, id });
  });
}

export async function getFile(path) {
  try {
    const [d, name] = await dirOf(path, false);
    return await (await d.getFileHandle(name)).getFile();
  } catch { return null; }
}

export async function removeFile(path) {
  try { const [d, name] = await dirOf(path, false); await d.removeEntry(name, { recursive: true }); } catch { /* 不存在 */ }
}

export async function storageInfo() {
  const est = navigator.storage?.estimate ? await navigator.storage.estimate() : {};
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;
  return { usage: est.usage || 0, quota: est.quota || 0, persisted };
}

export async function requestPersist() {
  try { return navigator.storage?.persist ? await navigator.storage.persist() : false; } catch { return false; }
}

/** 檔案指紋：大小＋前後各 1MB 的雜湊（換名字也認得） */
export async function fingerprint(file) {
  const mb = 1 << 20;
  const head = await file.slice(0, mb).arrayBuffer();
  const tail = file.size > 2 * mb ? await file.slice(file.size - mb).arrayBuffer() : new ArrayBuffer(0);
  const buf = new Uint8Array(head.byteLength + tail.byteLength + 16);
  buf.set(new Uint8Array(head), 0);
  buf.set(new Uint8Array(tail), head.byteLength);
  new DataView(buf.buffer).setFloat64(head.byteLength + tail.byteLength, file.size);
  const h = await crypto.subtle.digest('SHA-1', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
