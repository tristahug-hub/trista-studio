// 端對端測試：在真的瀏覽器（Chromium）裡跑完整流程
// 用法：node tests/e2e/run.mjs <測試素材資料夾> <輸出資料夾>
// 語音辨識用「假的已知逐字稿」代替（測試環境無法下載模型），其餘全部是真的：
// 解碼、剪接、變速、字幕燒錄、素材配對（檔名關鍵字）、背景音樂、MP4 編碼、OPFS 儲存。
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join, extname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const MEDIA = resolve(process.argv[2]);
const OUT = resolve(process.argv[3] || 'e2e-out');
const DIST = resolve('dist');
mkdirSync(OUT, { recursive: true });

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.mp4': 'video/mp4', '.m4a': 'audio/mp4', '.jpg': 'image/jpeg' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = u.startsWith('/media/') ? join(MEDIA, u.slice(7)) : join(DIST, u === '/' ? 'index.html' : u);
  if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(8812);

// 已知逐字稿（對應測試影片裡有聲音的區段）
const SCRIPT = [
  [1.5, 4.0, '今天我們來聊咖啡'],
  [6.0, 6.4, '呃'],
  [6.8, 10.0, '這個咖啡真的很好喝'],
  [12.0, 16.0, '我我我推薦大家試試看'],
];
const VO_SCRIPT = [[0.5, 3.5, '早上去公園散步'], [5.5, 9.0, '喝一杯咖啡很放鬆']];
const toWords = (sc) => sc.flatMap(([s, e, txt]) => { const cs = [...txt]; const d = (e - s) / cs.length; return cs.map((t, i) => ({ s: +(s + i * d).toFixed(3), e: +(s + (i + 1) * d).toFixed(3), t, p: 0.9 })); });

const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok, info }); console.log(`${ok ? '✅' : '❌'} ${name} ${info}`); };
const probe = (f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f]).toString());

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.addInitScript(({ a, b }) => {
  globalThis.__TRISTA_FAKE_ASR__ = async (audio) => (audio.length / 16000 > 15 ? a : b);
}, { a: toWords(SCRIPT), b: toWords(VO_SCRIPT) });
await page.goto('http://localhost:8812/#home');
await page.waitForFunction(() => window.trista);
await page.screenshot({ path: join(OUT, '01_home.png') });

const fileFrom = (names) => page.evaluateHandle(async (ns) => Promise.all(ns.map(async (n) => {
  const b = await (await fetch('/media/' + encodeURIComponent(n))).blob();
  return new File([b], n, { type: b.type, lastModified: 1 });
})), names);

// ---- 素材庫：關閉畫面辨識（模型無法下載），用檔名關鍵字配對
await page.evaluate(() => window.trista.kvSet('vision_enabled', false));
const assetFiles = await fileFrom(['咖啡.mp4', '推薦.jpg', '公園散步.mp4']);
const ar = await page.evaluate((fs) => window.trista.assets.addAssets(fs), assetFiles);
check('加入素材', ar.added === 3, JSON.stringify(ar));
const ar2 = await page.evaluate((fs) => window.trista.assets.addAssets(fs), assetFiles);
check('重複素材不重複加入', ar2.added === 0 && ar2.skipped === 3, JSON.stringify(ar2));
const mus = await fileFrom(['bgm.m4a']);
const mr = await page.evaluate((fs) => window.trista.assets.addAssets(fs, true), mus);
check('加入背景音樂', mr.added === 1);

async function waitJobs(timeout = 300000) {
  return page.evaluate(async (to) => {
    const t0 = Date.now();
    for (;;) {
      const js = await window.trista.jobs.listJobs();
      if (js.length && js.every((j) => !['queued', 'running'].includes(j.status))) return js;
      if (Date.now() - t0 > to) return js;
      await new Promise((r) => setTimeout(r, 500));
    }
  }, timeout);
}
async function pullOutput(pid, idx = 0) {
  const r = await page.evaluate(async ({ pid, idx }) => {
    const p = await window.trista.api.loadProject(pid);
    const o = p.outputs.at(idx);
    const read = async (path) => { const f = await window.trista.getFile(path); if (!f) return null; const u8 = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
    return { o, mp4: await read(o.path), srt: await read(o.srtPath), tl: await read(o.timelinePath), csv: await read(o.csvPath) };
  }, { pid, idx });
  return r;
}
const save = (name, b64) => { const f = join(OUT, name); writeFileSync(f, Buffer.from(b64, 'base64')); return f; };

// ---- 1. 口播：直視鏡頭口播模板（剪空白／贅字／口吃、1.1 倍速、9:16、字幕、素材）
const talk = await fileFrom(['talk.mp4']);
let t0 = Date.now();
await page.evaluate(async (fs) => { await window.trista.startJobs(fs, 'direct_talk', { setup: false }); }, talk);
let jobs = await waitJobs();
const j1 = jobs.find((j) => j.kind === 'process');
check('口播任務完成', j1?.status === 'done', `${j1?.status} ${j1?.error || ''} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const pid = j1.project_id;
const proj = await page.evaluate((id) => window.trista.api.loadProject(id), pid);
const kinds = proj.cuts.map((c) => `${c.kind}:${c.status}`);
console.log('  刪除項目', kinds.join(' '));
check('偵測開頭空白', proj.cuts.some((c) => c.kind === 'lead' && c.status === 'cut'));
check('偵測長停頓', proj.cuts.some((c) => c.kind === 'pause' && c.status === 'cut'));
check('剪掉贅字「呃」', proj.cuts.some((c) => c.kind === 'filler' && c.text === '呃' && c.status === 'cut'));
check('剪掉口吃「我我我」', proj.cuts.some((c) => c.kind === 'stutter' && c.status === 'cut'));
check('字幕不含贅字', !proj.lines.some((l) => l.text.includes('呃')) && !proj.lines.some((l) => l.text.includes('我我')), proj.lines.map((l) => l.text).join('/'));
check('配到「咖啡」素材', proj.placements.some((x) => x.name === '咖啡.mp4'), proj.placements.map((x) => `${x.name}(${x.score})`).join(','));
let out = await pullOutput(pid);
let f1 = save('talk_9x16.mp4', out.mp4);
let pr = probe(f1);
const v = pr.streams.find((s) => s.codec_type === 'video'), a = pr.streams.find((s) => s.codec_type === 'audio');
const dur = +pr.format.duration;
check('輸出 9:16 1080x1920', v.width === 1080 && v.height === 1920, `${v.width}x${v.height} ${v.codec_name}`);
check('有聲音軌', !!a, a ? `${a.codec_name} ${a.sample_rate}Hz ${a.channels}ch` : '');
check('長度變短（剪輯＋1.1倍速）', dur > 6 && dur < 12, `原片 20s → ${dur.toFixed(2)}s（app 記錄 ${out.o.duration?.toFixed(2)}s）`);
save('talk.srt', out.srt); save('talk_timeline.json', out.tl); save('talk_assets.csv', out.csv);
const srt = Buffer.from(out.srt, 'base64').toString();
check('SRT 字幕', /00:00:0\d,\d{3} --> /.test(srt) && !srt.includes('【'), srt.split('\n').slice(0, 3).join(' | '));
// 抽幾張畫面檢查（字幕、素材）
for (const t of [1, 3, 5, 7]) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(t), '-i', f1, '-frames:v', '1', '-vf', 'scale=270:-1', join(OUT, `talk_frame_${t}s.png`)]);
// 聲音：有聲音的比例應該很高（空白被剪掉）
const vol = execFileSync('ffmpeg', ['-i', f1, '-af', 'silencedetect=n=-35dB:d=0.8', '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const silLong = (execFileSync('bash', ['-c', `ffmpeg -i "${f1}" -af silencedetect=n=-40dB:d=0.9 -f null - 2>&1 | grep -c silence_end || true`]).toString().trim());
check('成品沒有超過 0.9 秒的空白', silLong === '0', `長空白數 ${silLong}`);

// ---- 2. 改設定重新輸出：16:9、1:1
for (const [aspect, W, H] of [['16:9', 1920, 1080], ['1:1', 1080, 1080]]) {
  await page.evaluate(async ({ pid, aspect }) => { const p = await window.trista.api.loadProject(pid); p.template.output.aspect = aspect; p.template.output.quality = 'small'; await window.trista.api.saveProject(p); await window.trista.jobs.addJob('render', pid, {}); }, { pid, aspect });
  jobs = await waitJobs();
  out = await pullOutput(pid);
  const f = save(`talk_${aspect.replace(':', 'x')}.mp4`, out.mp4);
  const vv = probe(f).streams.find((s) => s.codec_type === 'video');
  check(`輸出 ${aspect}`, vv.width === W && vv.height === H, `${vv.width}x${vv.height}`);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', '4', '-i', f, '-frames:v', '1', '-vf', 'scale=320:-1', join(OUT, `talk_${aspect.replace(':', 'x')}_frame.png`)]);
}

// ---- 3. 編輯器畫面
await page.goto(`http://localhost:8812/#p-${pid}`);
await page.waitForSelector('#panel .cutrow, #panel p', { timeout: 15000 });
await page.screenshot({ path: join(OUT, '02_editor_review.png'), fullPage: true });
for (const t of ['words', 'subs', 'broll', 'opts', 'out']) {
  await page.click(`#seg [data-t="${t}"]`);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, `03_editor_${t}.png`), fullPage: true });
}
// 預覽播放
await page.click('#seg [data-t="review"]');
await page.click('#play');
await page.waitForTimeout(1500);
const playT = await page.textContent('#tt');
await page.screenshot({ path: join(OUT, '04_preview_playing.png') });
check('即時預覽可播放', /^0:0[1-9]/.test(playT), playT);
// 逐字稿點字：還原「呃」
await page.click('#seg [data-t="words"]');
const before = await page.evaluate((id) => window.trista.api.loadProject(id).then((p) => p.cuts.find((c) => c.text === '呃').status), pid);
await page.click('#panel .w.cut >> text=呃');
await page.waitForTimeout(800);
const after = await page.evaluate((id) => window.trista.api.loadProject(id).then((p) => p.cuts.find((c) => c.text === '呃').status), pid);
check('點字還原被刪的片段', before === 'cut' && after === 'keep', `${before} → ${after}`);

// ---- 3b. 檔名不同也能配對影片＋旁白
const pairT = await fileFrom(['talk.mp4', '旁白.m4a']);
const pr2 = await page.evaluate((fs) => window.trista.pairFiles(fs).map((p) => [p.video?.name, p.audio?.name]), pairT);
check('檔名不同的影片與旁白自動配對', pr2.length === 1 && pr2[0][0] === 'talk.mp4' && pr2[0][1] === '旁白.m4a', JSON.stringify(pr2));

// ---- 3c. 匯入購買的字型
await page.goto('http://localhost:8812/#home');
await page.waitForFunction(() => window.trista);
const fontF = await fileFrom(['測試字型.ttc']);
const fr = await page.evaluate((fs) => window.trista.fonts.importFonts(fs), fontF);
check('匯入字型並讀出中文名稱', fr.added.length === 1 && /文泉/.test(fr.added[0]), JSON.stringify(fr));
const fam = fr.added[0];
const fontOk = await page.evaluate((f) => [...document.fonts].some((x) => x.family.replace(/"/g, '') === f && x.status === 'loaded'), fam);
check('匯入的字型可使用', fontOk);

// ---- 3d. 剪輯前設定選單（實際點選）
const talk2 = await fileFrom(['talk.mp4']);
await page.evaluate((fs) => { window.__setupDone = window.trista.startJobs(fs, 'direct_talk').then(() => true); }, talk2);
await page.waitForSelector('#setup .opt');
const clickOpt = (g, v) => page.click(`#setup .opt[data-g="${g}"][data-v="${v}"]`);
await clickOpt('speed', '1.2');
await clickOpt('pace', 'natural');
await clickOpt(`font:${fam}`, 'title');
await clickOpt(`font:${fam}`, 'quote');
await clickOpt('palette', 'blue_yellow');
await clickOpt('aspect', '9:16');
await page.fill('#ttl', '咖啡的三個秘密');
await page.screenshot({ path: join(OUT, '06_setup_menu.png'), fullPage: false });
await page.evaluate(() => document.querySelector('#setup').scrollIntoView());
const sheetEl = await page.$('.sheet');
await page.setViewportSize({ width: 390, height: 3400 });
await page.waitForTimeout(300);
await page.screenshot({ path: join(OUT, '06_setup_menu_full.png') });
await page.setViewportSize({ width: 390, height: 844 });
await page.click('#ok');
await page.waitForSelector('.sheet [data-ok]', { timeout: 5000 }).then(() => page.click('.sheet [data-ok]')).catch(() => {});
await page.waitForFunction(() => window.__setupDone);
jobs = await waitJobs();
const j3 = jobs.filter((j) => j.kind === 'process').sort((a, b) => b.created - a.created)[0];
check('選單設定後完成剪輯', j3.status === 'done', `${j3.status} ${j3.error || ''}`);
const p3 = await page.evaluate((id) => window.trista.api.loadProject(id), j3.project_id);
check('選單選擇有套用', p3.template.speed === 1.2 && p3.template.look.palette === 'blue_yellow' && p3.template.look.fonts.title === fam && p3.template.look.title.text === '咖啡的三個秘密' && p3.template.cut.pause_max === 1.1,
  JSON.stringify({ speed: p3.template.speed, look: p3.template.look, pause: p3.template.cut.pause_max }));
const remembered = await page.evaluate(() => window.trista.db.get('kv', 'my_look').then((r) => r?.value));
check('記住習慣的風格', remembered?.palette === 'blue_yellow' && remembered?.speed === 1.2, JSON.stringify(remembered));
// 把一句設成字卡、一句設成金句再輸出
await page.evaluate(async (id) => {
  const p = await window.trista.api.loadProject(id);
  p.lines[1].kind = 'quote'; p.lines[1].kind_manual = true;
  p.lines[2].kind = 'card'; p.lines[2].kind_manual = true;
  await window.trista.api.saveProject(p);
  await window.trista.jobs.addJob('render', id, {});
}, j3.project_id);
await waitJobs();
out = await pullOutput(j3.project_id);
const f3 = save('look_9x16.mp4', out.mp4);
const tl3 = JSON.parse(Buffer.from(out.tl, 'base64').toString());
const findLine = (k) => (tl3.subtitles || tl3.lines || []).find((l) => l.kind === k);
console.log('  timeline keys', Object.keys(tl3).join(','));
for (const t of [0.8, 2.0]) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(t), '-i', f3, '-frames:v', '1', '-vf', 'scale=270:-1', join(OUT, `look_frame_${t}s.png`)]);
const lines3 = await page.evaluate(async (id) => { const p = await window.trista.api.loadProject(id); const tm = window.trista.api.timemap(p); return p.lines.map((l) => ({ k: l.kind, t: tm.map(l.s), e: tm.map(l.e), text: l.text })); }, j3.project_id);
console.log('  lines', JSON.stringify(lines3));
for (const l of lines3.filter((x) => x.k)) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(((l.t + l.e) / 2).toFixed(2)), '-i', f3, '-frames:v', '1', '-vf', 'scale=270:-1', join(OUT, `look_${l.k}.png`)]);
// 編輯器畫面：字幕分頁（含種類選單）與設定分頁
await page.goto(`http://localhost:8812/#p-${j3.project_id}`);
await page.waitForSelector('#seg');
await page.click('#seg [data-t="subs"]'); await page.waitForTimeout(400);
await page.screenshot({ path: join(OUT, '07_editor_subs_kind.png'), fullPage: true });
await page.click('#seg [data-t="opts"]'); await page.waitForTimeout(600);
await page.screenshot({ path: join(OUT, '07_editor_opts_look.png'), fullPage: true });

// ---- 4. 旁白模式：女性成長模板（旁白＋素材組成畫面＋背景音樂）
await page.goto('http://localhost:8812/#home');
await page.waitForFunction(() => window.trista);
const vo = await fileFrom(['旁白.m4a']);
t0 = Date.now();
await page.evaluate(async (fs) => { await window.trista.startJobs(fs, 'women_growth', { setup: false }); }, vo);
jobs = await waitJobs();
const j2 = jobs.find((j) => j.kind === 'process' && j.project_id !== pid);
check('旁白任務完成', j2?.status === 'done', `${j2?.status} ${j2?.error || ''} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const p2 = await page.evaluate((id) => window.trista.api.loadProject(id), j2.project_id);
check('旁白每句都配素材', p2.placements.length >= 2, p2.placements.map((x) => `${x.text}→${x.name || '缺'}(${x.score ?? ''})`).join(' ; '));
out = await pullOutput(j2.project_id);
const f2 = save('voiceover_9x16.mp4', out.mp4);
pr = probe(f2);
check('旁白成品有畫面與聲音', pr.streams.some((s) => s.codec_type === 'video') && pr.streams.some((s) => s.codec_type === 'audio'), `${(+pr.format.duration).toFixed(2)}s`);
for (const t of [1, 4]) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(t), '-i', f2, '-frames:v', '1', '-vf', 'scale=270:-1', join(OUT, `vo_frame_${t}s.png`)]);
// 背景音樂：旁白之間的空檔應有 660Hz 音樂
const astats = execFileSync('bash', ['-c', `ffmpeg -i "${f2}" -af "highpass=f=500,astats=metadata=1:reset=0" -f null - 2>&1 | grep 'RMS level' | tail -1`]).toString().trim();
check('有背景音樂', /RMS level dB: -[1-3]\d/.test(astats), astats);

// ---- 5. 其他頁面
for (const h of ['assets', 'templates', 'templates/parenting', 'styles', 'styles/sale', 'projects', 'settings']) {
  if (h === 'styles/sale') await page.waitForTimeout(500);
  await page.goto(`http://localhost:8812/#${h}`);
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(OUT, `05_${h.replace('/', '_')}.png`), fullPage: true });
}
check('沒有程式錯誤', !errors.filter((e) => !/favicon|fonts\.g/.test(e)).length, errors.slice(0, 5).join(' | '));

writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} 通過`);
await browser.close();
server.close();
