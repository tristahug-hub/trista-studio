// 依旁白字句意思配對素材：關鍵字（檔名、標籤、說明）＋ AI 畫面語意（Chinese-CLIP，有分析過的素材才有）
// 找不到夠像的素材就不配，並提示「素材不足」，絕不硬塞不相關的畫面。
import { db } from './store.js';
import { norm, plain } from './text.js';

const bigrams = (s) => { const o = new Set(); for (let i = 0; i < s.length - 1; i++) o.add(s.slice(i, i + 2)); return o; };

export async function loadAssets() {
  return (await db.all('assets')).filter((a) => !a.disabled && !a.missing);
}

function keywordScore(sentence, asset) {
  const s = norm(sentence), sb = bigrams(s);
  let best = 0, hit = '';
  const tags = [...(asset.tags || []), ...(asset.user_tags || []).map((t) => [t, 1.05]),
    ...(asset.vision_tags || []).map(([t]) => [t, 0.85])];
  for (const item of tags) {
    const [raw, w] = Array.isArray(item) ? item : [item, 1];
    const t = norm(raw);
    if (!t) continue;
    let sc = 0;
    if (s.includes(t)) sc = 0.5 + 0.5 * Math.min(t.length - 1, 3) / 3;      // 1字0.5、2字0.67、4字以上1.0
    else if (t.length >= 3) { const tb = bigrams(t); let c = 0; for (const x of tb) if (sb.has(x)) c++; sc = 0.6 * c / tb.size; }
    sc *= w;
    if (sc > best) { best = sc; hit = `關鍵字「${raw}」`; }
  }
  return [Math.min(best, 1), hit];
}

let clip = null;
async function clipTexts(texts) {
  try {
    if (!clip) clip = await import('./vision.js');
    if (!(await clip.isReady())) return null;
    return await clip.embedTexts(texts);
  } catch { return null; }
}

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
// Chinese-CLIP 的相似度大多落在 0.15~0.40，換算到 0~1
const calib = (x) => Math.max(0, Math.min(1, (x - 0.2) / 0.16));

/** 每一句 → 所有素材的分數排序 [{asset, score, why, offset}] */
export async function rankForLines(lines, assets) {
  const texts = lines.map((l) => plain(l.text));
  const withFrames = assets.filter((a) => a.frames?.length);
  const temb = withFrames.length ? await clipTexts(texts) : null;
  return lines.map((ln, li) => {
    const ranked = assets.map((a) => {
      let [score, why] = keywordScore(texts[li], a);
      let offset = 0;
      if (temb && a.frames?.length) {
        let bs = -1, bt = 0;
        for (const f of a.frames) { const d = dot(temb[li], f.emb); if (d > bs) { bs = d; bt = f.t; } }
        const v = calib(bs);
        if (v > score) { score = v; why = `畫面語意 ${bs.toFixed(2)}`; offset = bt; }
        else if (v > 0.3) score = Math.min(1, score + 0.1 * v); // 兩種都像，加一點分
      }
      return { asset: a, score, why, offset };
    });
    ranked.sort((x, y) => y.score - x.score);
    return ranked;
  });
}

function suggestKeywords(lines) {
  const s = lines.map((l) => plain(l.text)).join(' ');
  return s.slice(0, 40);
}

/** 規劃素材，結果存在 p.placements；口播模式＝偶爾蓋上素材，旁白模式＝整支影片都由素材組成 */
export async function planBroll(p, onProgress = () => {}) {
  const b = p.template.broll;
  const voiceover = p.template.workflow === 'voiceover' || !p.source.hasVideo;
  p.placements = [];
  if (!b.enabled && !voiceover) return;
  const assets = await loadAssets();
  if (!assets.length) {
    p.warnings.push({ type: 'broll', text: voiceover ? '素材庫是空的：旁白模式需要素材畫面，請先到「素材」頁加入素材' : '素材庫是空的，這次沒有配素材' });
    return;
  }
  const lines = p.lines;
  const ranks = await rankForLines(lines, assets);
  onProgress(0.6);
  const minScore = b.min_score ?? 0.55;
  const missing = [];
  const used = [];
  const pickFor = (li, avoid = new Set()) => {
    const r = ranks[li].find((x) => !avoid.has(x.asset.id) && !used.slice(-(b.cooldown ?? 3)).includes(x.asset.id));
    return r && r.score >= minScore ? r : null;
  };
  const speed = +p.template.speed || 1;

  if (!voiceover) {
    let lastEnd = -1e9, covered = 0;
    const totalApprox = (p.source.duration || 0) / speed;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (ln.s / speed < (b.skip_first ?? 2) || ln.s < lastEnd + (b.min_gap ?? 4) * speed) continue;
      const r = pickFor(i);
      if (!r) continue;
      const dur = Math.min(Math.max((ln.e - ln.s) / speed, b.min_duration ?? 1.5), b.max_duration ?? 4);
      if (covered + dur > (b.max_coverage ?? 0.35) * totalApprox) break;
      p.placements.push({ id: 'B' + (p.placements.length + 1), line_id: ln.id, s: ln.s, dur, asset_id: r.asset.id,
        name: r.asset.name, kind: r.asset.kind, offset: r.offset, score: +r.score.toFixed(2), why: r.why, text: plain(ln.text) });
      used.push(r.asset.id);
      lastEnd = ln.s + dur * speed;
      covered += dur;
    }
  } else {
    // 旁白模式：每一句一個畫面；太短的句子併到上一個畫面、太長的拆成多個畫面
    const shotMax = (b.shot_max ?? 5) * speed;
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const start = i === 0 ? 0 : ln.s;
      if (cur && (ln.e - cur.s) / speed < 1.6 && !cur.missing) { cur.e = ln.e; cur.line_ids.push(ln.id); cur.text += ' ' + plain(ln.text); continue; }
      let s = start;
      while (s < ln.e - 0.05) {
        const e = Math.min(ln.e, s + shotMax);
        const avoid = new Set(cur ? [cur.asset_id] : []);
        const r = pickFor(i, avoid);
        cur = { id: 'S' + (p.placements.length + 1), line_ids: [ln.id], s, e, text: plain(ln.text) };
        if (r) Object.assign(cur, { asset_id: r.asset.id, name: r.asset.name, kind: r.asset.kind, offset: r.offset, score: +r.score.toFixed(2), why: r.why });
        else { cur.missing = true; missing.push(ln); }
        if (r) used.push(r.asset.id);
        p.placements.push(cur);
        s = e;
      }
    }
    if (missing.length) {
      p.warnings.push({ type: 'broll_missing', count: missing.length,
        text: `有 ${missing.length} 句找不到合適素材（先以底色畫面代替）。建議補充與這些內容相關的素材：「${suggestKeywords(missing)}…」`,
        lines: missing.map((l) => l.id) });
    }
  }
  onProgress(1);
}

/** 換算成成品時間軸：[{out_start, out_end, asset_id, kind, offset, missing, ...}] */
export function layout(p, tmap) {
  const voiceover = p.template.workflow === 'voiceover' || !p.source.hasVideo;
  const total = tmap.total;
  if (!voiceover) {
    return p.placements.filter((x) => !x.removed).map((x) => {
      const st = tmap.map(x.s);
      return { ...x, out_start: st, out_end: Math.min(total, st + x.dur) };
    }).filter((x) => x.out_end - x.out_start > 0.5);
  }
  const shots = p.placements.map((x) => ({ ...x, out_start: tmap.map(x.s) }));
  if (shots.length) shots[0].out_start = 0;
  const out = [];
  shots.forEach((sh, i) => {
    sh.out_end = i + 1 < shots.length ? shots[i + 1].out_start : total;
    if (sh.out_end - sh.out_start > 0.02) out.push(sh);
  });
  if (!out.length) out.push({ id: 'S0', out_start: 0, out_end: total, missing: true, text: '' });
  return out;
}
