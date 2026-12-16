// 字幕：組句、成品時間換算、SRT、Canvas 繪製（描邊／陰影／底色／重點跳色／動畫）
import { applyGlossary, cleanLine, endsWithPunct, HL_RE, plain, PUNCT, SENT_END } from './text.js';

export function buildLines(words, cuts, sub, maxChars) {
  const spans = cuts.filter((c) => c.status === 'cut').map((c) => [c.s, c.e]);
  const inCut = (t) => spans.some(([s, e]) => s <= t && t < e);
  const gapBreak = sub.line_break_gap ?? 0.6;
  const kept = words.filter((w) => w.t.trim() && !inCut((w.s + w.e) / 2));
  const len = (ws) => cleanLine(ws.map((x) => x.t).join(''), true).length;

  const groups = [];
  let cur = [];
  for (const w of kept) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      const crossed = spans.some(([s, e]) => last.e <= s && e <= w.s + 0.05 && e - s > 0.6);
      if (w.s - last.e > gapBreak || len(cur) + cleanLine(w.t, true).length > maxChars || crossed) { groups.push(cur); cur = []; }
    }
    cur.push(w);
    const t = w.t.trim(), lc = t[t.length - 1] || '';
    if ((PUNCT.includes(lc) && len(cur) >= Math.max(4, Math.floor(maxChars / 3))) || SENT_END.includes(lc)) { groups.push(cur); cur = []; }
  }
  if (cur.length) groups.push(cur);

  const kws = [...new Set((sub.keywords || []).filter(Boolean))].sort((a, b) => b.length - a.length);
  const lines = [];
  for (const g of groups) {
    let text = cleanLine(applyGlossary(g.map((x) => x.t).join(''), sub.glossary), sub.strip_punct !== false);
    if (!text) continue;
    for (const k of kws) if (text.includes(k) && !text.includes(`【${k}】`)) text = text.replace(k, `【${k}】`);
    lines.push({ id: 'L' + (lines.length + 1), s: g[0].s, e: g[g.length - 1].e, text });
  }
  return lines;
}

export function outputLines(lines, tmap) {
  const out = [];
  for (const ln of lines) {
    const s = tmap.map(ln.s), e = tmap.map(ln.e);
    if (e - s < 0.08 || !ln.text.trim()) continue;
    out.push({ id: ln.id, start: s, end: e, text: ln.text, kind: ln.kind });
  }
  out.sort((a, b) => a.start - b.start);
  out.forEach((ln, i) => {
    const nxt = i + 1 < out.length ? out[i + 1].start : tmap.total;
    if (nxt - ln.end < 0.35) ln.end = nxt;
    ln.end = Math.min(Math.max(ln.end, ln.start + 0.5), Math.max(nxt, ln.start + 0.1));
  });
  return out;
}

const srtT = (t) => {
  let ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3600000); ms -= h * 3600000;
  const m = Math.floor(ms / 60000); ms -= m * 60000;
  const s = Math.floor(ms / 1000); ms -= s * 1000;
  const p = (x, n = 2) => String(x).padStart(n, '0');
  return `${p(h)}:${p(m)}:${p(s)},${p(ms, 3)}`;
};
export function toSRT(lines) {
  return lines.map((l, i) => `${i + 1}\n${srtT(l.start)} --> ${srtT(l.end)}\n${plain(l.text)}\n`).join('\n');
}

// ---------------------------------------------------------------- Canvas 繪製
function hexA(hex, a = 1) {
  let h = (hex || '#fff').replace('#', '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** 把一行字拆成 [{text, hl}] */
export function runsOf(text) {
  const runs = [];
  let last = 0;
  for (const m of text.matchAll(HL_RE)) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index), hl: false });
    runs.push({ text: m[1], hl: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), hl: false });
  return runs;
}

/**
 * 在 ctx 上畫一句字幕。t = 這句已顯示的秒數（做動畫用）
 */
export function drawSubtitle(ctx, W, H, line, st, t = 1, dur = 2) {
  const scale = Math.min(W, H) / 1080;
  const size = Math.max(12, st.size * scale);
  const runs = runsOf(line.text);
  const weight = st.bold ? 800 : 500;
  const fontOf = (k) => `${weight} ${size * k}px "${st.font}", "PingFang TC", "Noto Sans TC", "Heiti TC", sans-serif`;
  const hk = (st.highlight_scale || 100) / 100;

  // 量寬度；太寬就自動縮小
  ctx.save();
  let widths = runs.map((r) => { ctx.font = fontOf(r.hl ? hk : 1); return ctx.measureText(r.text).width; });
  let total = widths.reduce((a, b) => a + b, 0);
  const maxW = W * 0.9;
  let shrink = total > maxW ? maxW / total : 1;

  let alpha = 1, pop = 1;
  if (st.animation === 'fade') alpha = Math.min(1, t / 0.15, Math.max(0, (dur - t) / 0.1));
  if (st.animation === 'pop') pop = t < 0.11 ? 0.7 + 0.36 * (t / 0.11) : t < 0.19 ? 1.06 - 0.06 * ((t - 0.11) / 0.08) : 1;
  const k = shrink * pop;
  ctx.globalAlpha = Math.max(0, alpha);

  const lineH = size * Math.max(1, hk) * k;
  const offset = (st.offset ?? 9) / 100 * H;
  let cy;
  if (st.position === 'top') cy = offset + lineH / 2;
  else if (st.position === 'middle') cy = H / 2 + offset;
  else cy = H - offset - lineH / 2;
  const totalW = total * k;
  let x = W / 2 - totalW / 2;

  if (st.box) {
    const pad = size * 0.35 * k;
    ctx.fillStyle = hexA(st.box_color, st.box_opacity ?? 0.55);
    const r = size * 0.2;
    const bx = x - pad, by = cy - lineH / 2 - pad * 0.6, bw = totalW + pad * 2, bh = lineH + pad * 1.2;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(bx, by, bw, bh, r) : ctx.rect(bx, by, bw, bh);
    ctx.fill();
  }
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  runs.forEach((r, i) => {
    ctx.font = fontOf((r.hl ? hk : 1) * k);
    const w = widths[i] * k;
    if (st.shadow > 0) {
      ctx.shadowColor = hexA(st.shadow_color, st.shadow_opacity ?? 0.5);
      ctx.shadowOffsetX = ctx.shadowOffsetY = st.shadow * scale * 1.5;
      ctx.shadowBlur = st.shadow * scale * 2;
    }
    if (st.outline > 0 && !st.box) {
      ctx.strokeStyle = st.outline_color;
      ctx.lineWidth = st.outline * scale * 2 * k;
      ctx.strokeText(r.text, x, cy);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = r.hl ? st.highlight_color : st.color;
    ctx.fillText(r.text, x, cy);
    ctx.shadowColor = 'transparent';
    x += w;
  });
  ctx.restore();
}

export const isEndOfSentence = endsWithPunct;
