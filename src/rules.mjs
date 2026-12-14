// 规则表：唯一的事实来源。每条规则都带一个**可执行见证**。
//
// 「声明了但永远不会触发」的规则比没有规则更糟：读者会以为它在守着什么。
// 所以每条规则要么指向一个夹具（scripts/check-rules-sync.mjs 会真的跑它、
// 断言这个 code 出现在 findings 里），要么显式写明只靠变异触发。

export const LAYERS = [
  { id: 'method', name: '方法', from: 1, to: 2 },
  { id: 'body', name: '请求体', from: 3, to: 3 },
  { id: 'credentials', name: '凭证', from: 4, to: 6 },
  { id: 'structure', name: '链路结构', from: 7, to: 9 },
  { id: 'evidence', name: '证据', from: 10, to: 11 },
];

export const RULES = [
  {
    code: 'RDP001',
    layer: 'method',
    severity: 'error',
    title: '方法被降级',
    when: '301/302 且方法是 POST，或 303 且方法不是 GET/HEAD',
    consequence: '下一跳以 GET 发出，服务端看到一个读请求，写操作静默变成读',
    witness: { kind: 'fixture', file: 'examples/specs/post-302-cross-origin.json' },
  },
  {
    code: 'RDP002',
    layer: 'method',
    severity: 'error',
    title: '请求体被丢弃',
    when: '方法被降级且原请求带体',
    consequence: '服务端收到空体；若它还按 JSON 解析，报的是解析错误而不是「体没了」',
    witness: { kind: 'fixture', file: 'examples/specs/post-302-cross-origin.json' },
  },
  {
    code: 'RDP003',
    layer: 'body',
    severity: 'error',
    title: '请求体不可重放',
    when: '体是流式（stream）且链上还有下一跳',
    consequence: '第二次发送时体已被读完，fetch 直接失败，链在第 2 跳前中断',
    witness: { kind: 'fixture', file: 'examples/specs/stream-307.json' },
  },
  {
    code: 'RDP004',
    layer: 'credentials',
    severity: 'error',
    title: '跨源后 Authorization 被剥离',
    when: '下一跳的 origin 与当前不同，且当前请求带 Authorization',
    consequence: '下一跳变成匿名请求；服务端回 401，而调用方以为是权限配置问题',
    witness: { kind: 'fixture', file: 'examples/specs/post-302-cross-origin.json' },
  },
  {
    code: 'RDP005',
    layer: 'credentials',
    severity: 'error',
    title: '降级到明文仍带凭证',
    when: 'https 跳到 http，且请求带 Authorization 或 credentials=include',
    consequence: '凭证在明文链路上传输，任何中间人都能读到',
    witness: { kind: 'fixture', file: 'examples/specs/downgrade-plaintext.json' },
  },
  {
    code: 'RDP006',
    layer: 'credentials',
    severity: 'error',
    title: 'Location 里带 userinfo',
    when: 'Location 解析出的 URL 含用户名或密码',
    consequence: 'cors 模式下 fetch 直接拒绝整条链，报的是「跨源不允许」而不是「URL 里有密码」',
    witness: { kind: 'fixture', file: 'examples/specs/userinfo-location.json' },
  },
  {
    code: 'RDP007',
    layer: 'structure',
    severity: 'error',
    title: '链上有循环',
    when: '某一跳的目标 URL（忽略片段）此前已经访问过',
    consequence: '请求会一直转到预算耗尽；日志里看到的是一串相同的 URL',
    witness: { kind: 'fixture', file: 'examples/specs/loop.json' },
  },
  {
    code: 'RDP008',
    layer: 'structure',
    severity: 'error',
    title: '超过重定向预算',
    when: '跟随的重定向次数超过 limits.maxRedirects（默认 20）',
    consequence: 'fetch 抛 redirect count exceeded，调用方拿到的是网络错误而不是 3xx',
    witness: { kind: 'fixture', file: 'examples/specs/budget-exceeded.json' },
  },
  {
    code: 'RDP009',
    layer: 'structure',
    severity: 'error',
    title: 'Location 缺失或不可用',
    when: '重定向响应没有 Location，或 Location 解析出的 scheme 不是 http/https',
    consequence: '链在这里断掉；调用方拿到的是解析错误，而服务端日志里只有一个 302',
    witness: { kind: 'fixture', file: 'examples/specs/bad-location.json' },
  },
  {
    code: 'RDP010',
    layer: 'evidence',
    severity: 'unknown',
    title: '状态码不可判定',
    when: '链上还有下一跳，但当前状态码不是 301/302/303/307/308',
    consequence: '工具不猜「这个 200 后面为什么还有一个请求」——弃权，而不是判它没问题',
    witness: { kind: 'fixture', file: 'examples/specs/unknown-status.json' },
  },
  {
    code: 'RDP011',
    layer: 'evidence',
    severity: 'unknown',
    title: '预测与实测不一致',
    when: 'verify 模式下，本机 fetch 的实际行为与规范推导不同',
    consequence: '两个基准打架，说明「你的客户端会怎么做」取决于实现；工具不挑一边信',
    witness: { kind: 'mutation', id: 'M09' },
  },
];

const BY_CODE = new Map(RULES.map((r) => [r.code, r]));

export function ruleOf(code) {
  return BY_CODE.get(code) ?? null;
}

export function layerOf(code) {
  const rule = ruleOf(code);
  return rule ? LAYERS.find((l) => l.id === rule.layer) : null;
}
