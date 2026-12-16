// 剪輯模板（6 種預設）與字幕樣式（7 種預設）

export const BASE_TEMPLATE = {
  id: '', name: '未命名模板', description: '',
  workflow: 'talking_head',          // talking_head 拍攝影片為主；voiceover 先錄旁白再配素材
  asr: { model: 'base', language: 'chinese', prompt: '' },  // tiny / base / small
  cut: {
    pauses: true, silence_db: -35,
    pause_max: 0.7, pause_keep: 0.3, pause_keep_sentence: 0.55, trim_ends: true,
    fillers: true,
    hard_fillers: ['嗯', '呃', '欸', '痾', '唔', '嗯哼', 'hmm', 'um', 'uh'],
    soft_fillers: ['那個', '就是', '就是說', '然後', '然後呢', '對', '對對', '對對對', '這個', '那', '啊'],
    soft_pause: 0.25,
    stutters: true,
    repeat_whitelist: ['謝謝', '看看', '慢慢', '常常', '剛剛', '哈哈', '好好', '試試', '想想', '寶寶', '媽媽', '爸爸',
      '哥哥', '姐姐', '姊姊', '弟弟', '妹妹', '爺爺', '奶奶', '漂漂亮亮', '乾乾淨淨', '大大', '小小', '天天', '人人'],
    restarts: true,
    auto_threshold: 0.8, review_threshold: 0.5, min_segment: 0.2,
  },
  speed: 1.0,
  audio: { normalize: true, bgm: { enabled: false, track: '', volume_db: -20, ducking: true, duck_db: -10 } },
  broll: {
    enabled: true, mode: 'fullscreen', pip_position: 'top-right', pip_scale: 0.42,
    min_score: 0.55, min_gap: 4, min_duration: 1.5, max_duration: 4, max_coverage: 0.35,
    skip_first: 2, fade: 0.2, cooldown: 3, shot_max: 5, fallback_color: '#EFE4D6',
  },
  subtitle: {
    enabled: true, burn: true, style: 'milktea', overrides: {},
    strip_punct: true, line_break_gap: 0.6, keywords: [], glossary: [],
  },
  output: { aspect: '9:16', fit: 'blur', quality: 'high', fps: 30, short_side: 1080 },
  look: { palette: 'none', fonts: {}, title: { text: '', dur: 2.8 }, auto_quotes: false },
};

const BUILTIN = {
  life_vlog: {
    name: '生活 Vlog', workflow: 'talking_head',
    description: '保留生活感與自然停頓，只修掉明顯空白，背景音樂自動避讓人聲',
    cut: { pause_max: 1.2, pause_keep: 0.45, pause_keep_sentence: 0.8, soft_fillers: [], restarts: false },
    audio: { bgm: { enabled: true, volume_db: -18 } },
    broll: { min_gap: 6, max_coverage: 0.25 }, subtitle: { style: 'elegant' },
  },
  parenting: {
    name: '育兒知識', workflow: 'talking_head',
    description: '知識型口播：剪乾淨、1.1 倍速、重點詞跳色、素材輔助說明',
    cut: { pause_max: 0.6 }, speed: 1.1,
    subtitle: { style: 'yellow', keywords: ['重點', '一定要', '千萬不要', '寶寶', '記得'] },
  },
  product: {
    name: '商品帶貨', workflow: 'talking_head',
    description: '節奏快：剪很緊、1.15 倍速、大字幕、商品素材子母畫面',
    cut: { pause_max: 0.4, pause_keep: 0.18, pause_keep_sentence: 0.3 }, speed: 1.15,
    audio: { bgm: { enabled: true, volume_db: -22 } },
    broll: { mode: 'pip', min_gap: 2.5, max_duration: 3, max_coverage: 0.45, skip_first: 1 },
    subtitle: { style: 'sale', keywords: ['限時', '優惠', '免運', '折扣', '必買', '推薦'] },
  },
  women_growth: {
    name: '女性成長', workflow: 'voiceover',
    description: '先錄旁白再配素材：保留情緒停頓、柔和節奏、優雅字幕與輕音樂',
    cut: { pause_max: 1.0, pause_keep: 0.4, pause_keep_sentence: 0.9 },
    audio: { bgm: { enabled: true, volume_db: -19 } }, broll: { shot_max: 4.5 }, subtitle: { style: 'elegant' },
  },
  family_travel: {
    name: '親子旅行探店', workflow: 'voiceover',
    description: '旁白＋大量店家／景點素材，畫面節奏明快，背景音樂',
    speed: 1.05, audio: { bgm: { enabled: true, volume_db: -18 } }, broll: { shot_max: 3.5 },
    subtitle: { style: 'milktea' },
  },
  direct_talk: {
    name: '直視鏡頭口播', workflow: 'talking_head',
    description: '對鏡頭說話：剪空白、贅字、重說，1.1 倍速，白字黑邊',
    cut: { pause_max: 0.5, pause_keep: 0.22 }, speed: 1.1,
    broll: { min_gap: 5, max_coverage: 0.25 }, subtitle: { style: 'classic' },
  },
};
export const BUILTIN_ORDER = Object.keys(BUILTIN);

export function deepMerge(base, over) {
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) out[k] = deepMerge(out[k], v);
    else out[k] = structuredClone(v);
  }
  return out;
}

export function builtinTemplates() {
  return BUILTIN_ORDER.map((id) => ({ ...deepMerge(BASE_TEMPLATE, BUILTIN[id]), id, builtin: true }));
}

// ---------------------------------------------------------------- 字幕樣式
export const STYLE_DEFAULTS = {
  name: '未命名樣式', font: 'Noto Sans TC', size: 64, color: '#FFFFFF',
  outline_color: '#000000', outline: 4, shadow: 0, shadow_color: '#000000', shadow_opacity: 0.5,
  bold: true, box: false, box_color: '#000000', box_opacity: 0.55,
  position: 'bottom', offset: 9, highlight_color: '#FFD166', highlight_scale: 110,
  animation: 'none', max_chars: 14,
};

const BUILTIN_STYLES = {
  milktea: { name: '奶茶簡約', color: '#FFFFFF', outline_color: '#8B6B4E', outline: 4, shadow: 2, shadow_color: '#5C4636', highlight_color: '#FFE3B3', animation: 'fade' },
  classic: { name: '白字黑邊', outline: 4 },
  yellow: { name: '黃字重點', outline_color: '#1E1E1E', outline: 5, highlight_color: '#FFD400', highlight_scale: 118 },
  box: { name: '黑底白字', box: true, box_opacity: 0.6, bold: false, size: 58, outline: 0 },
  variety: { name: '綜藝彈跳', size: 92, outline_color: '#E0457B', outline: 7, shadow: 3, position: 'middle', offset: 0, highlight_color: '#FFE14D', highlight_scale: 125, animation: 'pop', max_chars: 9 },
  elegant: { name: '優雅細字', font: 'Noto Serif TC', size: 56, bold: false, color: '#FFFDF8', outline_color: '#6E5A4B', outline: 2, shadow: 1, highlight_color: '#F2C6B4', animation: 'fade', max_chars: 16 },
  sale: { name: '帶貨大字', size: 84, outline_color: '#C8102E', outline: 6, shadow: 2, highlight_color: '#FFF200', highlight_scale: 125, animation: 'pop', max_chars: 10 },
};

export function builtinStyles() {
  return Object.fromEntries(Object.entries(BUILTIN_STYLES).map(([k, v]) => [k, { ...STYLE_DEFAULTS, ...v, id: k, builtin: true }]));
}

export const FONTS = [
  { name: 'Noto Sans TC', label: '思源黑體', google: 'Noto+Sans+TC:wght@400;700;900' },
  { name: 'Noto Serif TC', label: '思源宋體', google: 'Noto+Serif+TC:wght@400;700' },
  { name: 'LXGW WenKai TC', label: '霞鶩文楷', google: 'LXGW+WenKai+TC:wght@400;700' },
  { name: 'Huninn', label: '粉圓體', google: 'Huninn' },
  { name: 'Chiron GoRound TC', label: '昭源圓體', google: 'Chiron+GoRound+TC:wght@400;700' },
  { name: 'PingFang TC', label: '蘋方（iPhone 內建）', google: null },
];
