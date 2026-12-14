// 時間換算：原始時間 ↔ 成品時間（剪接＋倍速）

export class TimeMap {
  constructor(segments, speed = 1) {
    this.segments = segments.map(([s, e]) => [s, e]);
    this.speed = speed || 1;
    this.starts = this.segments.map((s) => s[0]);
    this.offsets = [];
    let acc = 0;
    for (const [s, e] of this.segments) { this.offsets.push(acc); acc += e - s; }
    this.totalRaw = acc;
  }
  get total() { return this.totalRaw / this.speed; }
  _idx(arr, t) { // 最後一個 <= t 的位置
    let lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans;
  }
  contains(t) { const i = this._idx(this.starts, t); return i >= 0 && t < this.segments[i][1]; }
  map(t) {
    const i = this._idx(this.starts, t);
    if (i < 0) return 0;
    const [s, e] = this.segments[i];
    return (this.offsets[i] + Math.min(t - s, e - s)) / this.speed;
  }
  unmap(outT) {
    const raw = outT * this.speed;
    const i = this._idx(this.offsets, raw);
    if (i < 0) return this.segments.length ? this.segments[0][0] : 0;
    const [s, e] = this.segments[i];
    return Math.min(s + raw - this.offsets[i], e);
  }
  /** 給預覽用：原始時間 t 若落在剪掉的區段，回傳下一段開頭；全部結束回傳 null */
  nextKept(t) {
    const i = this._idx(this.starts, t);
    if (i >= 0 && t < this.segments[i][1]) return t;
    return i + 1 < this.segments.length ? this.segments[i + 1][0] : null;
  }
}

export function keepSegments(cuts, duration, fps = 30, minSegment = 0.2) {
  const rem = cuts.filter((c) => c.status === 'cut').map((c) => [c.s, c.e]).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of rem) {
    if (merged.length && s <= merged[merged.length - 1][1] + 0.02) merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
    else merged.push([s, e]);
  }
  const keep = [];
  let cur = 0;
  for (const [s, e] of merged) { if (s > cur) keep.push([cur, s]); cur = Math.max(cur, e); }
  if (cur < duration) keep.push([cur, duration]);
  const out = [];
  for (const [s, e] of keep) {
    const s2 = Math.round(s * fps) / fps, e2 = Math.min(Math.round(e * fps) / fps, duration);
    if (e2 - s2 < minSegment) continue;
    if (out.length && s2 - out[out.length - 1][1] < 1.5 / fps) out[out.length - 1][1] = e2;
    else out.push([s2, e2]);
  }
  return out;
}
