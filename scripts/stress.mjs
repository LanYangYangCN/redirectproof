// 压测：并发跑同一份输入，看输出是否逐字节一致。
//
// 为什么需要这个：推导层是纯函数（同输入同输出），但只要有任何一处共享可变状态
// （模块级缓存、全局计数器、就地排序的数组被复用），并发下就会抖。
// 抖出来的表现是「同样的输入两次跑出不同的数」—— 那种 bug 在单线程测试里永远看不见。
//
// 对 redirectproof 尤其重要：`verify` 会真的起 HTTP 服务（listen(0) 取随机端口）
// 并按链顺序播放响应。并发下端口、连接复用、响应顺序任何一处出问题都会让
// 「预测 vs 实测」的比对结果抖动 —— 而那正是本项目的核心判据。

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { displayWidth, padEnd } from '../src/text.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(ROOT, 'bin/redirectproof.mjs');
const FIX = 'examples/specs';

const CONCURRENCY = 4;
const ROUNDS = 3;

function runOnce(args) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [BIN, ...args], { cwd: ROOT });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err, ms: Date.now() - started }));
  });
}

const sha = (s) => createHash('sha256').update(s).digest('hex');

// 期望退出码是实测取的，不是照着代码推的：0 保真 / 1 降级·不安全·断链 / 3 弃权。
// 这里必须覆盖到 3，否则「弃权路径在并发下是否稳定」根本没被压到。
const CASES = [
  { id: 'check:cross-origin', args: ['check', `${FIX}/post-302-cross-origin.json`], expect: 1 },
  { id: 'check:same-origin', args: ['check', `${FIX}/post-307-same-origin.json`], expect: 0 },
  { id: 'check:stream', args: ['check', `${FIX}/stream-307.json`], expect: 1 },
  { id: 'check:budget-exact', args: ['check', `${FIX}/budget-exact.json`], expect: 0 },
  { id: 'check:unknown', args: ['check', `${FIX}/unknown-status.json`], expect: 3 },
  { id: 'verify:same-origin', args: ['verify', `${FIX}/post-307-same-origin.json`], expect: 0 },
  { id: 'verify:cross-origin', args: ['verify', `${FIX}/post-302-cross-origin.json`], expect: 1 },
];

const rows = [];
let failures = 0;

// ---------- 第一段：并发 × 轮次 ----------
for (const c of CASES) {
  const all = [];
  const t0 = Date.now();
  for (let r = 0; r < ROUNDS; r += 1) {
    const batch = await Promise.all(Array.from({ length: CONCURRENCY }, () => runOnce(c.args)));
    all.push(...batch);
  }
  const wall = Date.now() - t0;
  const digests = new Set(all.map((r) => sha(r.out)));
  const codes = new Set(all.map((r) => r.code));
  const ok = digests.size === 1 && codes.size === 1 && [...codes][0] === c.expect;
  if (!ok) failures += 1;
  rows.push([
    c.id,
    `${CONCURRENCY}×${ROUNDS}`,
    String(all.length),
    `${(wall / all.length).toFixed(0)}ms`,
    [...codes].join(','),
    digests.size === 1 ? digests.values().next().value.slice(0, 12) : `${digests.size} 种输出`,
    ok ? 'ok' : 'FAIL',
  ]);
}

// ---------- 第二段：每份 spec 单独 × 3 轮（--json） ----------
const extra = [];
const specs = readdirSync(join(ROOT, FIX)).filter((x) => /\.json$/.test(x)).sort();
for (const f of specs) {
  const args = ['check', `${FIX}/${f}`, '--json'];
  const outs = [];
  for (let i = 0; i < 3; i += 1) outs.push(await runOnce(args));
  const digests = new Set(outs.map((o) => sha(o.out)));
  const codes = new Set(outs.map((o) => o.code));
  const code = codes.values().next().value;
  // 退出码 2 说明 spec 不合法，那种情况下「输出一致」没有意义（两边都空也一样）
  const ok = digests.size === 1 && codes.size === 1 && code !== 2 && outs[0].out.length > 0;
  if (!ok) failures += 1;
  extra.push([f, String(code), digests.size === 1 ? digests.values().next().value.slice(0, 12) : `${digests.size} 种`, ok ? 'ok' : 'FAIL']);
}

// ---------- 第三段：描述型子命令必须稳定且退出 0 ----------
const MISC = [
  ['show', ['show', `${FIX}/post-302-cross-origin.json`]],
  ['rules', ['rules']],
  ['version', ['version']],
  ['help', ['--help']],
];
const miscRows = [];
for (const [id, args] of MISC) {
  const outs = [];
  for (let i = 0; i < 3; i += 1) outs.push(await runOnce(args));
  const digests = new Set(outs.map((o) => sha(o.out)));
  const codes = new Set(outs.map((o) => o.code));
  const ok = digests.size === 1 && codes.size === 1 && [...codes][0] === 0 && outs[0].out.length > 0;
  if (!ok) failures += 1;
  miscRows.push([id, [...codes].join(','), digests.size === 1 ? '1 种' : `${digests.size} 种`, ok ? 'ok' : 'FAIL']);
}

// ---------- 打印 ----------
function printTable(title, headers, data, aligns = []) {
  const widths = headers.map((h, i) => Math.max(displayWidth(h), ...data.map((r) => displayWidth(r[i] ?? ''))));
  const line = (cells) => cells.map((c, i) => (aligns[i] === 'right'
    ? padEnd('', Math.max(0, widths[i] - displayWidth(c))) + c
    : padEnd(c, widths[i]))).join('  ');
  console.log(title);
  console.log(line(headers));
  console.log(widths.map((w) => '─'.repeat(w)).join('  '));
  for (const r of data) console.log(line(r));
  console.log('');
}

console.log('压测 — 并发与重复运行下输出必须逐字节一致');
console.log('');
printTable(
  '第一段：同一输入 4 并发 × 3 轮',
  ['场景', '并发×轮', '次数', '均耗时', '退出码', '输出哈希', '结果'],
  rows,
  ['left', 'left', 'right', 'right', 'right', 'left', 'left'],
);
printTable(
  '第二段：每份 spec 3 轮（--json）',
  ['spec', '退出码', '输出哈希', '结果'],
  extra,
  ['left', 'right', 'left', 'left'],
);
printTable(
  '第三段：描述型子命令 3 轮',
  ['子命令', '退出码', '输出种类', '结果'],
  miscRows,
  ['left', 'right', 'left', 'left'],
);

const total = rows.length * CONCURRENCY * ROUNDS + extra.length * 3 + miscRows.length * 3;
console.log(`${total} 次运行 · 失败 ${failures} 项`);
if (failures > 0) console.log('并发下输出不一致 —— 有共享可变状态，或 verify 的端口/响应顺序不是确定性的。');

process.exitCode = failures === 0 ? 0 : 1;
