// 核心邏輯單元測試（Node 執行）
import assert from 'node:assert/strict';
import { findCuts } from '../src/core/analyze.js';
import { TimeMap, keepSegments } from '../src/core/timeline.js';
import { buildLines, outputLines, toSRT } from '../src/core/subtitles.js';
import { builtinTemplates } from '../src/core/presets.js';
import { detectSilences, cutAudio, timeStretch, normalize, mixBgm } from '../src/core/audio.js';
import { toTW } from '../src/core/text.js';

let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('✓', name); };
const tpl = builtinTemplates().find((x) => x.id === 'direct_talk');

const W = (s, e, t) => ({ s, e, t, p: 0.9 });
const words = [
  W(0.6, 0.9, '大家好'), W(0.9, 1.3, '，今天'), W(1.3, 1.8, '我們要來'), W(2.4, 2.6, '呃'),
  W(2.8, 3.1, '今天'), W(3.1, 3.6, '我們要來'), W(3.6, 4.2, '聊咖啡。'),
  W(5.6, 5.9, '嗯'), W(6.1, 6.3, '我'), W(6.3, 6.5, '我'), W(6.5, 6.9, '覺得'), W(6.9, 7.6, '早上的咖啡'),
  W(7.6, 8.3, '很重要。'), W(8.6, 8.9, '那個'), W(9.3, 9.9, '寶寶'), W(9.9, 10.4, '睡覺'),
];
const silences = [[0, 0.55], [1.85, 2.35], [4.25, 5.5], [8.35, 8.55], [8.95, 9.25], [10.5, 12]];

t('簡轉繁台灣用語', () => assert.equal(toTW('我们用软件看视频'), '我們用軟體看影片'));

let cuts;
t('偵測贅字／口吃／重說／停頓', () => {
  cuts = findCuts(words, silences, 12, tpl.cut);
  const kinds = cuts.map((c) => `${c.kind}:${c.text || ''}:${c.status}`);
  console.log('   ', kinds.join(' | '));
  assert.ok(cuts.some((c) => c.kind === 'lead' && c.status === 'cut'));
  assert.ok(cuts.some((c) => c.kind === 'tail'));
  assert.ok(cuts.some((c) => c.kind === 'filler' && c.text === '呃' && c.status === 'cut'));
  assert.ok(cuts.some((c) => c.kind === 'filler' && c.text === '嗯'));
  assert.ok(cuts.some((c) => c.kind === 'stutter' && c.text === '我'));
  assert.ok(cuts.some((c) => c.kind === 'restart' && c.status === 'review'), '重說應列為待確認');
  assert.ok(cuts.some((c) => c.kind === 'soft_filler' && c.text === '那個'));
  assert.ok(cuts.some((c) => c.kind === 'pause'));
  assert.ok(!cuts.some((c) => c.text === '寶寶'), '寶寶不是口吃');
});

let tm;
t('保留片段與時間換算', () => {
  const segs = keepSegments(cuts, 12, 30, 0.2);
  tm = new TimeMap(segs, 1.25);
  assert.ok(tm.total > 5 && tm.total < 9, 'total ' + tm.total);
  for (const x of [0.7, 3.0, 7.0, 9.5]) if (tm.contains(x)) assert.ok(Math.abs(tm.unmap(tm.map(x)) - x) < 1e-6);
  assert.equal(tm.map(0), 0);
});

t('字幕組句與 SRT', () => {
  const lines = buildLines(words, cuts, { ...tpl.subtitle, keywords: ['咖啡'] }, 14);
  const out = outputLines(lines, tm);
  console.log('   ', out.map((l) => l.text).join(' / '));
  assert.ok(out.every((l) => l.end > l.start));
  assert.ok(out.some((l) => l.text.includes('【咖啡】')));
  assert.ok(!out.some((l) => /嗯|呃/.test(l.text)));
  assert.ok(toSRT(out).includes('-->'));
  assert.ok(!toSRT(out).includes('【'));
});

t('靜音偵測', () => {
  const rate = 16000, a = new Float32Array(rate * 3);
  for (let i = 0; i < a.length; i++) { const s = i / rate; if (s > 1 && s < 2) a[i] = 0.3 * Math.sin(2 * Math.PI * 300 * s); }
  const sil = detectSilences(a, rate, -35, 0.2);
  assert.equal(sil.length, 2);
  assert.ok(Math.abs(sil[0][1] - 1) < 0.03 && Math.abs(sil[1][0] - 2) < 0.03);
});

t('剪接長度與變速長度（保持音高）', () => {
  const rate = 48000, a = new Float32Array(rate * 4);
  for (let i = 0; i < a.length; i++) a[i] = 0.3 * Math.sin(2 * Math.PI * 220 * i / rate);
  const cut = cutAudio([a, a], rate, [[0, 1], [2, 3.5]]);
  assert.equal(cut[0].length, rate * 2.5);
  const st = timeStretch(cut, rate, 1.25);
  assert.equal(st[0].length, Math.round(rate * 2.5 / 1.25));
  // 音高檢查：計算過零次數，頻率應仍約 220Hz
  let z = 0; const seg = st[0].subarray(rate * 0.5, rate * 1.5);
  for (let i = 1; i < seg.length; i++) if (seg[i - 1] < 0 && seg[i] >= 0) z++;
  assert.ok(Math.abs(z - 220) < 12, 'freq ' + z);
});

t('音量標準化與背景音樂避讓', () => {
  const rate = 48000, v = new Float32Array(rate * 9), m = new Float32Array(rate);
  for (let i = 0; i < v.length; i++) if (i < rate * 2) v[i] = 0.05 * Math.sin(i / 10);
  for (let i = 0; i < m.length; i++) m[i] = 0.5 * Math.sin(i / 7);
  const [nv] = normalize([v], rate);
  const peak = nv.reduce((a, b) => Math.max(a, Math.abs(b)), 0);
  assert.ok(peak > 0.1 && peak <= 0.93);
  const voiceCopy = new Float32Array(nv);
  const mixed = mixBgm([new Float32Array(nv)], [m], rate, { volume_db: -20, ducking: true, duck_db: -12 });
  const rms = (a, s, e) => Math.sqrt(a.subarray(s, e).reduce((x, y) => x + y * y, 0) / (e - s));
  const musicOnlyDuring = rms(mixed[0], rate * 3.5, rate * 5.0);
  const musicPart = mixed[0].map((x, i) => x - voiceCopy[i]);
  const duckedRms = rms(musicPart, rate * 0.8, rate * 1.5);
  assert.ok(musicOnlyDuring > 0.025, '沒有人聲時音樂要出來 ' + musicOnlyDuring);
  assert.ok(duckedRms < musicOnlyDuring * 0.5, `說話時音樂要降低 ${duckedRms} vs ${musicOnlyDuring}`);
});

console.log(`\n全部通過：${pass} 項`);
