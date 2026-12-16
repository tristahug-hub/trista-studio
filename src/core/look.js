// 「風格」：主色、各用途字型（標題／金句／字卡／一般字幕）、開場標題，以及畫在畫面上的方式
import { drawSubtitle } from './subtitles.js';
import { plain } from './text.js';

export const PALETTES = {
  none: { name: '依字幕樣式', swatch: [], hl: [], card: [], ink: [] },
  milktea: { name: '奶茶', swatch: ['#C8A27C'], hl: ['#FFE3B3'], card: ['#C8A27C'], ink: ['#FFFFFF'] },
  blue: { name: '粉霧藍', swatch: ['#BCD0E3'], hl: ['#BCD0E3'], card: ['#BCD0E3'], ink: ['#36506B'] },
  yellow: { name: '奶油黃', swatch: ['#F5E3A3'], hl: ['#F5E3A3'], card: ['#F5E3A3'], ink: ['#6B5521'] },
  blue_yellow: { name: '粉霧藍＋奶油黃輪流', desc: '字幕重點、字卡一藍一黃交替', swatch: ['#BCD0E3', '#F5E3A3'], hl: ['#BCD0E3', '#F5E3A3'], card: ['#BCD0E3', '#F5E3A3'], ink: ['#36506B', '#6B5521'] },
};

export const ROLES = [
  { k: 'title', icon: 'H', name: '標題', desc: '開場大字、章節、封面' },
  { k: 'quote', icon: '❝', name: '金句', desc: '金句卡、轉折大字' },
  { k: 'card', icon: '▤', name: '字卡', desc: '清單、資訊卡、標籤' },
  { k: 'subtitle', icon: '≡', name: '一般字幕', desc: '跟著口播的字幕' },
];

export const LOOK_DEFAULT = { palette: 'none', fonts: {}, title: { text: '', dur: 2.8 }, auto_quotes: false };
export const lookOf = (tpl) => ({ ...LOOK_DEFAULT, ...(tpl.look || {}), fonts: { ...(tpl.look?.fonts || {}) }, title: { ...LOOK_DEFAULT.title, ...(tpl.look?.title || {}) } });

/** 所有會用到的字型（輸出前先載入） */
export const lookFonts = (look, st) => [...new Set([st.font, ...Object.values(look.fonts || {})].filter(Boolean))];

const pick = (arr, i) => (arr.length ? arr[i % arr.length] : null);

/** 一般字幕套主色 */
export function lineStyle(st, look, idx) {
  const pal = PALETTES[look.palette] || PALETTES.none;
  const s = { ...st };
  if (look.fonts.subtitle) s.font = look.fonts.subtitle;
  if (pal.hl.length) s.highlight_color = pick(pal.hl, idx);
  return s;
}

/** 畫一句：依種類（一般／金句／字卡） */
export function drawLine(ctx, W, H, ln, st, look, idx, t, dur) {
  const pal = PALETTES[look.palette] || PALETTES.none;
  if (ln.kind === 'quote') {
    ctx.save(); ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fillRect(0, 0, W, H); ctx.restore();
    drawSubtitle(ctx, W, H, ln, {
      ...st, font: look.fonts.quote || st.font, size: st.size * 1.55, position: 'middle', offset: 0, box: false,
      color: '#FFFFFF', highlight_color: pick(pal.hl, idx) || st.highlight_color, highlight_scale: 112,
      outline: Math.max(2, st.outline), animation: 'pop', bold: true,
    }, t, dur);
    return;
  }
  if (ln.kind === 'card') {
    const bg = pick(pal.card, idx) || '#FFFFFF', ink = pick(pal.ink, idx) || '#4A3A2E';
    drawSubtitle(ctx, W, H, ln, {
      ...st, font: look.fonts.card || st.font, size: st.size * 1.05, position: 'top', offset: 13, box: true,
      box_color: bg, box_opacity: 0.94, color: ink, highlight_color: ink, highlight_scale: 115, outline: 0, shadow: 0, animation: 'pop',
    }, t, dur);
    return;
  }
  drawSubtitle(ctx, W, H, ln, lineStyle(st, look, idx), t, dur);
}

/** 開場標題（成品前幾秒） */
export function drawTitle(ctx, W, H, look, st, T) {
  const text = (look.title?.text || '').trim();
  const dur = +look.title?.dur || 2.8;
  if (!text || T >= dur) return;
  const pal = PALETTES[look.palette] || PALETTES.none;
  const col = pick(pal.hl, 0) || st.highlight_color || '#FFE3B3';
  drawSubtitle(ctx, W, H, { text }, {
    ...st, font: look.fonts.title || st.font, size: st.size * 1.9, position: 'top', offset: 20, box: false, bold: true,
    color: '#FFFFFF', outline: Math.max(4, st.outline + 2), outline_color: pal.ink.length ? pick(pal.ink, 0) : st.outline_color,
    highlight_color: col, highlight_scale: 110, shadow: 2, animation: 'pop',
  }, T, dur);
}

/** 自動挑金句：有重點詞、長度適中，大約每 15 秒最多一句 */
export function autoQuotes(lines, look) {
  if (!look.auto_quotes) return;
  let last = -1e9;
  lines.forEach((l, i) => {
    if (l.kind || l.kind_manual) return;
    const len = plain(l.text).length;
    if (i > 0 && l.text.includes('【') && len >= 5 && len <= 14 && l.s - last > 15) { l.kind = 'quote'; l.kind_auto = true; last = l.s; }
  });
}

/** 把「剪輯前設定」的選擇變成模板的修改 */
export function choiceToOverrides(c, tpl) {
  const o = { look: { palette: c.palette, fonts: { ...c.fonts }, title: { text: c.title || '', dur: 2.8 }, auto_quotes: !!c.auto_quotes } };
  if (c.speed) o.speed = c.speed;
  if (c.aspect) o.output = { aspect: c.aspect };
  if (c.style) o.subtitle = { style: c.style };
  if (c.pace === 'natural') o.cut = { pause_max: 1.1, pause_keep: 0.45, pause_keep_sentence: 0.85 };
  if (c.pace === 'tight') o.cut = { pause_max: 0.4, pause_keep: 0.18, pause_keep_sentence: 0.3 };
  if (c.broll != null) o.broll = { enabled: c.broll };
  if (c.bgm != null) o.audio = { bgm: { enabled: c.bgm } };
  return o;
}
