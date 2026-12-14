// 文字工具：簡轉繁（台灣用語）、正規化、詞彙修正
import * as OpenCC from 'opencc-js/cn2t';

let conv = null;
export function toTW(text) {
  if (!conv) {
    try { conv = OpenCC.Converter({ from: 'cn', to: 'twp' }); } catch { conv = (t) => t; }
  }
  return conv(text);
}

export const PUNCT = '，。、！？；：,.!?;:…—～~「」『』（）()"\'“”‘’《》〈〉-';
export const SENT_END = '。！？!?…';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\\-]/g, '\\$&');
const PUNCT_RE = new RegExp('[' + escapeRe(PUNCT) + '\\s]+', 'g');

export function norm(text) {
  return toTW(text).replace(PUNCT_RE, '').toLowerCase();
}

export function endsWithPunct(text) {
  const t = text.trim();
  return t.length > 0 && PUNCT.includes(t[t.length - 1]);
}

export function applyGlossary(text, glossary) {
  for (const pair of glossary || []) {
    if (Array.isArray(pair) && pair.length === 2 && pair[0]) text = text.split(pair[0]).join(pair[1]);
  }
  return text;
}

const STRIP_RE = new RegExp('[' + escapeRe(PUNCT) + ']+', 'g');
export function cleanLine(text, stripPunct) {
  let t = text.trim();
  if (stripPunct) t = t.replace(STRIP_RE, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  return t.replace(/(?<=[一-鿿])\s+(?=[一-鿿])/g, '');
}

export const HL_RE = /【([^】]+)】/g;
export const plain = (t) => t.replace(HL_RE, '$1');
