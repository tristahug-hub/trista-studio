// 音訊處理（純 JavaScript，在手機上執行）：靜音偵測、剪接、保持音高的變速（WSOLA）、
// 音量標準化、背景音樂自動避讓（ducking）

export const dbToGain = (db) => Math.pow(10, db / 20);

/** 偵測靜音區段 → [[start, end], ...]（秒） */
export function detectSilences(mono, rate, db = -35, minDur = 0.15) {
  const hop = Math.round(rate * 0.01), win = hop * 2;
  const th = dbToGain(db);
  const out = [];
  let start = null;
  const nFrames = Math.floor((mono.length - win) / hop) + 1;
  for (let f = 0; f < nFrames; f++) {
    let sum = 0;
    const o = f * hop;
    for (let i = 0; i < win; i++) { const v = mono[o + i]; sum += v * v; }
    const quiet = Math.sqrt(sum / win) < th;
    const t = o / rate;
    if (quiet && start === null) start = t;
    else if (!quiet && start !== null) { if (t - start >= minDur) out.push([start, t]); start = null; }
  }
  if (start !== null) out.push([start, Infinity]);
  return out;
}

/** 依保留片段剪接（每個接點 6ms 交叉淡化，避免爆音） */
export function cutAudio(channels, rate, segments) {
  const fade = Math.round(rate * 0.006);
  const parts = segments.map(([s, e]) => [Math.round(s * rate), Math.round(e * rate)]);
  const total = parts.reduce((a, [s, e]) => a + (e - s), 0);
  return channels.map((ch) => {
    const out = new Float32Array(total);
    let pos = 0;
    for (const [s, e] of parts) {
      const len = Math.min(e, ch.length) - s;
      if (len <= 0) continue;
      out.set(ch.subarray(s, s + len), pos);
      const f = Math.min(fade, len >> 1);
      for (let i = 0; i < f; i++) { out[pos + i] *= i / f; out[pos + len - 1 - i] *= i / f; }
      pos += len;
    }
    return out;
  });
}

/**
 * WSOLA 變速不變調。speed > 1 變快。
 * 搜尋最佳接合點時用降採樣的單聲道訊號，速度快；再套用到所有聲道。
 */
export function timeStretch(channels, rate, speed) {
  if (Math.abs(speed - 1) < 1e-3) return channels;
  const N = Math.round(rate * 0.04);           // 視窗 40ms
  const Hs = N >> 1;                           // 輸出步距
  const Ha = Hs * speed;                       // 輸入步距
  const tol = Math.round(rate * 0.012);        // 搜尋範圍 ±12ms
  const D = Math.max(1, Math.round(rate / 6000)); // 降採樣倍率
  const len = channels[0].length;
  const mono = new Float32Array(Math.ceil(len / D));
  for (let i = 0; i < mono.length; i++) {
    let s = 0;
    for (const ch of channels) s += ch[i * D] || 0;
    mono[i] = s / channels.length;
  }
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const outLen = Math.floor(len / speed) + N;
  const outs = channels.map(() => new Float32Array(outLen));
  const norm = new Float32Array(outLen);
  const cmpLen = Math.floor(Hs / D), tolD = Math.floor(tol / D);

  let prevIn = 0, k = 0;
  while (true) {
    const outPos = k * Hs;
    const nominal = Math.round(k * Ha);
    if (nominal + N >= len || outPos + N >= outLen) break;
    let best = nominal;
    if (k > 0) {
      const natural = (prevIn + Hs) / D | 0;   // 上一段自然延續的位置
      let bestScore = -Infinity;
      const c0 = (nominal / D) | 0;
      for (let d = -tolD; d <= tolD; d++) {
        const p = c0 + d;
        if (p < 0 || p + cmpLen >= mono.length || natural + cmpLen >= mono.length) continue;
        let sc = 0;
        for (let i = 0; i < cmpLen; i += 2) sc += mono[p + i] * mono[natural + i];
        if (sc > bestScore) { bestScore = sc; best = p * D; }
      }
    }
    for (let c = 0; c < channels.length; c++) {
      const src = channels[c], dst = outs[c];
      for (let i = 0; i < N; i++) dst[outPos + i] += (src[best + i] || 0) * win[i];
    }
    for (let i = 0; i < N; i++) norm[outPos + i] += win[i];
    prevIn = best;
    k++;
  }
  const finalLen = Math.min(outLen, Math.round(len / speed));
  return outs.map((o) => {
    for (let i = 0; i < finalLen; i++) if (norm[i] > 1e-3) o[i] /= norm[i];
    return o.subarray(0, finalLen);
  });
}

/** 音量標準化（以有聲段落的 RMS 約略對應 -16 LUFS）＋軟限幅 */
export function normalize(channels, rate, targetDb = -17) {
  const block = Math.round(rate * 0.4);
  const levels = [];
  for (let o = 0; o + block <= channels[0].length; o += block) {
    let s = 0;
    for (const ch of channels) for (let i = o; i < o + block; i++) s += ch[i] * ch[i];
    const rms = Math.sqrt(s / (block * channels.length));
    if (rms > dbToGain(-50)) levels.push(rms);
  }
  if (!levels.length) return channels;
  levels.sort((a, b) => a - b);
  const typical = levels[Math.floor(levels.length * 0.6)];
  const gain = Math.min(dbToGain(targetDb) / typical, dbToGain(20));
  for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] *= gain;
  limit(channels);
  return channels;
}

export function limit(channels, ceiling = 0.92) {
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i], a = Math.abs(v);
      if (a > ceiling * 0.8) ch[i] = Math.sign(v) * (ceiling * 0.8 + (ceiling * 0.2) * Math.tanh((a - ceiling * 0.8) / (ceiling * 0.2)));
    }
  }
}

/**
 * 背景音樂：循環到影片長度、淡入淡出、人聲出現時自動降低音量，混入人聲。
 * voice: 輸出聲道陣列（會被就地修改）
 */
export function mixBgm(voice, bgm, rate, cfg) {
  const len = voice[0].length;
  const base = dbToGain(cfg.volume_db ?? -20);
  const duck = cfg.ducking !== false ? dbToGain(cfg.duck_db ?? -10) : 1;
  // 人聲包絡
  const hop = Math.round(rate * 0.02);
  const env = new Float32Array(Math.ceil(len / hop));
  for (let f = 0; f < env.length; f++) {
    let s = 0;
    const o = f * hop, end = Math.min(o + hop, len);
    for (let i = o; i < end; i++) s += voice[0][i] * voice[0][i];
    env[f] = Math.sqrt(s / Math.max(1, end - o));
  }
  const th = dbToGain(-40);
  const gainF = new Float32Array(env.length);
  let g = 1;
  const att = 1 - Math.exp(-0.02 / 0.08), rel = 1 - Math.exp(-0.02 / 0.45);
  let hold = 0;
  for (let f = 0; f < env.length; f++) {
    if (env[f] > th) hold = 12; else hold = Math.max(0, hold - 1);
    const target = hold > 0 ? duck : 1;
    g += (target - g) * (target < g ? att : rel);
    gainF[f] = g;
  }
  const fadeIn = rate * 1.5, fadeOut = rate * 2.5;
  for (let c = 0; c < voice.length; c++) {
    const src = bgm[Math.min(c, bgm.length - 1)];
    if (!src || !src.length) continue;
    const dst = voice[c];
    for (let i = 0; i < len; i++) {
      let fade = 1;
      if (i < fadeIn) fade = i / fadeIn;
      if (len - i < fadeOut) fade = Math.min(fade, (len - i) / fadeOut);
      const f = (i / hop) | 0;
      dst[i] += src[i % src.length] * base * gainF[Math.min(f, gainF.length - 1)] * fade;
    }
  }
  limit(voice);
  return voice;
}

/** 線性內插重新取樣（用於背景音樂取樣率不同時） */
export function resampleLinear(ch, from, to) {
  if (from === to) return ch;
  const ratio = from / to, out = new Float32Array(Math.floor(ch.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const x = i * ratio, i0 = x | 0, fr = x - i0;
    out[i] = (ch[i0] || 0) * (1 - fr) + (ch[i0 + 1] || 0) * fr;
  }
  return out;
}

/** 降成 16kHz 單聲道（給語音辨識）：先平均聲道，再以區間平均＋內插降採樣 */
export function toMono16k(channels, rate) {
  const len = channels[0].length;
  const mono = new Float32Array(len);
  for (const ch of channels) for (let i = 0; i < len; i++) mono[i] += ch[i] / channels.length;
  if (rate === 16000) return mono;
  const ratio = rate / 16000;
  const out = new Float32Array(Math.floor(len / ratio));
  const half = Math.max(1, Math.floor(ratio / 2));
  for (let i = 0; i < out.length; i++) {
    const c = Math.round(i * ratio);
    let s = 0, n = 0;
    for (let j = c - half; j <= c + half; j++) if (j >= 0 && j < len) { s += mono[j]; n++; }
    out[i] = s / n;
  }
  return out;
}
