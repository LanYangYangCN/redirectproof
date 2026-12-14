// 显示宽度与对齐。CJK 字符占两列，用 String.length 对齐会让表格错位。
//
// 这一层是纯叶子：不 import 任何内部模块，任何模块都可以依赖它。

const WIDE = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1faff],
  [0x20000, 0x3fffd],
];

export function codePointWidth(cp) {
  if (cp === 0) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  for (const [lo, hi] of WIDE) if (cp >= lo && cp <= hi) return 2;
  return 1;
}

export function displayWidth(value) {
  const s = String(value);
  let width = 0;
  for (const ch of s) width += codePointWidth(ch.codePointAt(0));
  return width;
}

export function padEnd(value, width, fill = ' ') {
  const s = String(value);
  const missing = width - displayWidth(s);
  return missing > 0 ? s + fill.repeat(missing) : s;
}

export function padStart(value, width, fill = ' ') {
  const s = String(value);
  const missing = width - displayWidth(s);
  return missing > 0 ? fill.repeat(missing) + s : s;
}

// 按显示宽度截断，绝不把一个宽字符切成半个。
export function truncate(value, width) {
  const s = String(value);
  if (displayWidth(s) <= width) return s;
  let out = '';
  let used = 0;
  for (const ch of s) {
    const w = codePointWidth(ch.codePointAt(0));
    if (used + w > width - 1) break;
    out += ch;
    used += w;
  }
  return `${out}…`;
}

// 把多列按显示宽度对齐成一行。列与列之间固定两个空格。
export function row(cells, widths) {
  return cells.map((c, i) => padEnd(c, widths[i])).join('  ').replace(/\s+$/, '');
}

export function columnWidths(rows) {
  const widths = [];
  for (const r of rows) {
    r.forEach((cell, i) => {
      const w = displayWidth(cell);
      if (widths[i] === undefined || w > widths[i]) widths[i] = w;
    });
  }
  return widths;
}
