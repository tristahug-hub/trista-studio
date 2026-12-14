// 剪輯判斷：空白、過長停頓、贅字、口吃、重說（口誤）＋信心分數
// 信心 ≥ 自動門檻 → 直接刪；介於兩門檻 → 「待確認」（預設保留，由使用者決定）
import { norm, PUNCT, SENT_END } from './text.js';

export const KIND_LABEL = {
  lead: '開頭空白', tail: '結尾空白', pause: '過長停頓', filler: '贅字',
  soft_filler: '口頭禪', stutter: '口吃重複', restart: '重說／口誤',
};

function statusOf(conf, cfg) {
  if (conf >= (cfg.auto_threshold ?? 0.8)) return 'cut';
  if (conf >= (cfg.review_threshold ?? 0.5)) return 'review';
  return null;
}

const lastChar = (t) => { const s = t.trim(); return s ? s[s.length - 1] : ''; };

/**
 * @param {{s:number,e:number,t:string,p?:number}[]} words
 * @param {[number,number][]} silences
 */
export function findCuts(words, silences, duration, cfg) {
  const cuts = [];
  const add = (s, e, kind, conf, text = '') => {
    if (e - s < 0.04) return;
    const st = statusOf(conf, cfg);
    if (st) cuts.push({ s: +s.toFixed(3), e: +e.toFixed(3), kind, label: KIND_LABEL[kind], text, conf: +conf.toFixed(2), status: st });
  };

  // ---- 空白與停頓（縮短而不是整段刪，保留自然呼吸）
  if (cfg.pauses !== false) {
    const pmax = cfg.pause_max ?? 0.7, keep = cfg.pause_keep ?? 0.3, keepSent = cfg.pause_keep_sentence ?? 0.55;
    for (let [s, e] of silences) {
      e = Math.min(e, duration);
      if (e - s < 0.15) continue;
      const inside = words.some((w) => { const m = (w.s + w.e) / 2; return m > s + 0.1 && m < e - 0.1; });
      const conf = inside ? 0.6 : 0.95;
      const note = inside ? '（偵測到小聲說話，請確認）' : '';
      if (s <= 0.05 && cfg.trim_ends !== false) add(0, Math.max(0, e - 0.15), 'lead', conf, note);
      else if (e >= duration - 0.05 && cfg.trim_ends !== false) add(s + 0.25, duration, 'tail', conf, note);
      else if (e - s > pmax) {
        const prev = words.filter((w) => w.e <= s + 0.15);
        const k = prev.length && SENT_END.includes(lastChar(prev[prev.length - 1].t)) ? keepSent : keep;
        add(s + k / 2, e - k / 2, 'pause', conf, `停頓 ${(e - s).toFixed(1)} 秒 → 保留 ${k.toFixed(2)} 秒${note}`);
      }
    }
  }

  const n = words.length;
  const normed = words.map((w) => norm(w.t));
  const gapBefore = (i) => (i > 0 ? words[i].s - words[i - 1].e : 9);
  const gapAfter = (j) => (j < n ? words[j].s - words[j - 1].e : 9);
  const endsP = (i) => i >= 0 && i < n && PUNCT.includes(lastChar(words[i].t));
  const joinT = (a, b) => words.slice(a, b).map((w) => w.t).join('').trim();

  // ---- 贅字
  if (cfg.fillers !== false) {
    const hard = new Set((cfg.hard_fillers || []).map(norm));
    const soft = new Set((cfg.soft_fillers || []).map(norm));
    const sp = cfg.soft_pause ?? 0.25;
    let i = 0;
    while (i < n) {
      let hit = false;
      for (const len of [3, 2, 1]) {
        const j = i + len;
        if (j > n) continue;
        const chunk = normed.slice(i, j).join('');
        if (!chunk) continue;
        let kind, conf;
        if (hard.has(chunk) || (len === 1 && [...chunk].every((c) => hard.has(c)))) {
          const alone = gapBefore(i) >= 0.12 || gapAfter(j) >= 0.12 || endsP(j - 1) || endsP(i - 1);
          conf = alone ? 0.9 : 0.72; kind = 'filler';
        } else if (soft.has(chunk)) {
          const sides = (gapBefore(i) >= sp || endsP(i - 1) ? 1 : 0) + (gapAfter(j) >= sp || endsP(j - 1) ? 1 : 0);
          if (!sides) continue;
          conf = sides === 2 ? 0.72 : 0.55; kind = 'soft_filler';
        } else continue;
        add(words[i].s, words[j - 1].e, kind, conf, joinT(i, j));
        i = j; hit = true; break;
      }
      if (!hit) i++;
    }
  }

  // ---- 口吃重複：「我我我覺得」
  if (cfg.stutters !== false) {
    const white = new Set((cfg.repeat_whitelist || []).map(norm));
    for (const len of [1, 2]) {
      for (let i = 0; i + 2 * len <= n; i++) {
        const a = normed.slice(i, i + len).join(''), b = normed.slice(i + len, i + 2 * len).join('');
        if (a && a === b && !white.has(a) && !white.has(a + b)) add(words[i].s, words[i + len].s, 'stutter', 0.85, joinT(i, i + len));
      }
    }
  }

  // ---- 重說：「今天我們要來…呃…今天我們要來聊咖啡」→ 刪第一次
  if (cfg.restarts !== false) {
    const chars = [], owner = [];
    normed.forEach((t, idx) => { for (const c of t) { chars.push(c); owner.push(idx); } });
    const minLen = cfg.restart_min_chars ?? 3;
    let usedUntil = -1, a = 0;
    while (a < chars.length - minLen) {
      if (owner[a] <= usedUntil || (a > 0 && owner[a - 1] === owner[a])) { a++; continue; }
      let best = null;
      for (let b = a + minLen; b < Math.min(chars.length, a + 30); b++) {
        if (owner[b] === owner[b - 1]) continue;
        let L = 0;
        while (b + L < chars.length && a + L < b && chars[a + L] === chars[b + L]) L++;
        if (L >= minLen && words[owner[b]].s - words[owner[a]].s < 8) {
          const between = b - (a + L);
          if (between <= 12 && (!best || L > best[1])) best = [b, L];
        }
      }
      if (best) {
        const [b] = best;
        const wa = owner[a], wb = owner[b];
        const gap = wb > 0 ? words[wb].s - words[wb - 1].e : 0;
        add(words[wa].s, words[wb].s - 0.02, 'restart', gap >= 0.25 ? 0.7 : 0.6, joinT(wa, wb));
        usedUntil = wb - 1; a = b;
      } else a++;
    }
  }

  cuts.sort((x, y) => x.s - y.s || x.e - y.e);
  cuts.forEach((c, k) => { c.id = 'c' + (k + 1); });
  return cuts;
}
