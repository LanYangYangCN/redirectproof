// 结论与退出码。纯叶子。
//
// 五个结论，四个退出码：
//
//   faithful  0   方法、体、凭证在终点与起点等价
//   degraded  1   方法或体被改了，但凭证还在（可诊断、可修）
//   unsafe    1   凭证被剥离或落到明文（静默 401 / 泄露）
//   broken    1   链走不完（循环、超预算、坏 Location、体不可重放、userinfo）
//   unknown   3   有不可判定的跳转，或预测与实测打架
//
// 为什么 broken 排在 unsafe 前面：链走不完时，「凭证会不会被剥离」这件事还没发生。
// 先修链能不能走通，再谈凭证。
// 为什么 unknown 排在最前：证据不可信时，「不安全」这个结论本身不值得信。

export const VERDICTS = {
  FAITHFUL: 'faithful',
  DEGRADED: 'degraded',
  UNSAFE: 'unsafe',
  BROKEN: 'broken',
  UNKNOWN: 'unknown',
};

export const VERDICT_LABEL = {
  faithful: '保真',
  degraded: '已降级',
  unsafe: '不安全',
  broken: '链断开',
  unknown: '无法判定',
};

export const EXIT_CODES = {
  faithful: 0,
  degraded: 1,
  unsafe: 1,
  broken: 1,
  unknown: 3,
  usage: 2,
};

export const ABSTAIN_CODES = new Set(['RDP010', 'RDP011']);

// 实测层做不到的两个维度。写在结论模块里而不是实测模块里：
// 渲染层要打印它，但它不属于「怎么测」，属于「证据覆盖到哪里」。
// 声明出来是为了让读者知道哪两条结论只有推导、没有实测。
export const UNVERIFIABLE_DIMENSIONS = [
  'scheme-downgrade（本机无 TLS 证书，https->http 不实测）',
  'cookie-scope（cookie 作用域判定不在本项目范围）',
];

export const BROKEN_CODES = new Set(['RDP003', 'RDP006', 'RDP007', 'RDP008', 'RDP009']);
export const UNSAFE_CODES = new Set(['RDP004', 'RDP005']);
export const DEGRADED_CODES = new Set(['RDP001', 'RDP002']);

// 优先级由「先修什么」决定，不由编号决定。
const ORDER = [VERDICTS.UNKNOWN, VERDICTS.BROKEN, VERDICTS.UNSAFE, VERDICTS.DEGRADED, VERDICTS.FAITHFUL];

export function verdictOfCode(code) {
  if (ABSTAIN_CODES.has(code)) return VERDICTS.UNKNOWN;
  if (BROKEN_CODES.has(code)) return VERDICTS.BROKEN;
  if (UNSAFE_CODES.has(code)) return VERDICTS.UNSAFE;
  if (DEGRADED_CODES.has(code)) return VERDICTS.DEGRADED;
  return null;
}

export function mergeVerdict(findings) {
  const seen = new Set();
  for (const f of findings) {
    const v = verdictOfCode(f.code);
    if (v) seen.add(v);
  }
  for (const v of ORDER) if (seen.has(v)) return v;
  return VERDICTS.FAITHFUL;
}

export function exitCodeOf(verdict) {
  const code = EXIT_CODES[verdict];
  if (code === undefined) throw new Error(`未知结论：${verdict}`);
  return code;
}
