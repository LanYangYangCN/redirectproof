#!/usr/bin/env node
// 六个场景，每条断言都打到具体值（不是「非空」）。
// 这个脚本同时是 README 的可执行版本：README 里的每段输出都由它或 CLI 真跑产生。

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { normalizeSpec } from '../src/spec.mjs';
import { analyze } from '../src/model.mjs';
import { applyVerify, verify } from '../src/verify.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const load = (name) => normalizeSpec(JSON.parse(readFileSync(join(HERE, 'specs', name), 'utf8')));
const codes = (a) => a.findings.map((f) => f.code);

let passed = 0;
let failed = 0;

function ok(label, fn) {
  try {
    fn();
    passed += 1;
    console.log(`   ok   ${label}`);
  } catch (err) {
    failed += 1;
    console.log(`   FAIL ${label}`);
    console.log(`        ${err.message.split('\n')[0]}`);
  }
}

console.log('redirectproof demo');
console.log('');

// 1
console.log('1  302 跨源：方法降级 + 体丢弃 + 凭证剥离，三条一起命中');
{
  const a = analyze(load('post-302-cross-origin.json'));
  ok('结论是 unsafe（不是 broken，链走得完）', () => assert.equal(a.verdict, 'unsafe'));
  ok('退出码 1', () => assert.equal(a.exitCode, 1));
  ok('三条规则按因果顺序排列', () => assert.deepEqual(codes(a), ['RDP001', 'RDP002', 'RDP004']));
  ok('终点方法是 GET', () => assert.equal(a.summary.finalMethod, 'GET'));
  ok('终点不再带 Authorization', () => assert.equal(a.summary.finalAuth, false));
  const r = await verify(load('post-302-cross-origin.json'), a);
  ok('本机 fetch 实测与推导一致', () => assert.equal(r.status, 'verified'));
}

// 2
console.log('');
console.log('2  307 同源：什么都不该变 —— 这是「不该报警」的那一半');
{
  const spec = load('post-307-same-origin.json');
  const a = analyze(spec);
  ok('一条发现都没有', () => assert.equal(a.findings.length, 0));
  ok('结论 faithful', () => assert.equal(a.verdict, 'faithful'));
  ok('方法仍是 POST', () => assert.equal(a.summary.finalMethod, 'POST'));
  ok('体还在', () => assert.equal(a.summary.finalHasBody, true));
  const r = await verify(spec, a);
  ok('实测也一致（2 次请求）', () => assert.equal(r.hops, 2));
}

// 3
console.log('');
console.log('3  流式体 + 307：第二跳前必死，只有真跑才能确认死法');
{
  const spec = load('stream-307.json');
  const a = analyze(spec);
  ok('报 RDP003', () => assert.deepEqual(codes(a), ['RDP003']));
  ok('结论 broken', () => assert.equal(a.verdict, 'broken'));
  ok('没有下一步（next 是 null，不是空对象）', () => assert.equal(a.steps[0].next, null));
  const r = await verify(spec, a);
  ok('实测确实失败', () => assert.equal(r.threw, true));
  ok('预测失败 + 实测失败 = 一致', () => assert.equal(r.status, 'verified'));
}

// 4
console.log('');
console.log('4  301 + PATCH：标准只把 POST 改 GET，PATCH 必须保留');
{
  const a = analyze(load('patch-301.json'));
  ok('一条发现都没有', () => assert.equal(a.findings.length, 0));
  ok('终点仍是 PATCH', () => assert.equal(a.summary.finalMethod, 'PATCH'));
  ok('体还在（没被当 POST 处理）', () => assert.equal(a.summary.finalHasBody, true));
}

// 5
console.log('');
console.log('5  预算边界：20 次过得去，21 次过不去');
{
  const exact = analyze(load('budget-exact.json'));
  const over = analyze(load('budget-exceeded.json'));
  ok('恰好 20 次不报超预算', () => assert.equal(exact.findings.length, 0));
  ok('20 次对应 21 次请求', () => assert.equal(exact.summary.hops, 21));
  ok('21 次报 RDP008', () => assert.deepEqual(codes(over), ['RDP008']));
  ok('超预算时不把第 21 次算进「已跟随」', () => assert.equal(over.summary.redirects, 20));
}

// 6
console.log('');
console.log('6  弃权：200 后面还有一跳，工具不猜');
{
  const spec = load('unknown-status.json');
  const a = analyze(spec);
  ok('报 RDP010', () => assert.deepEqual(codes(a), ['RDP010']));
  ok('结论 unknown', () => assert.equal(a.verdict, 'unknown'));
  ok('退出码 3（不是 0，也不是 1）', () => assert.equal(a.exitCode, 3));
  const r = await verify(spec, a);
  ok('链断开的场景不做实测，并说明原因', () => assert.match(r.reason, /RDP010/));
}

// 7 —— 不一致时必须降级
console.log('');
console.log('7  预测与实测打架：降级成 unknown，不挑一边信');
{
  const a = analyze(load('post-307-same-origin.json'));
  const final = applyVerify(a, {
    status: 'diverged',
    hops: 2,
    threw: false,
    error: null,
    divergences: [{ hop: 1, field: 'method', expected: 'POST', observed: 'GET' }],
  });
  ok('结论降成 unknown', () => assert.equal(final.verdict, 'unknown'));
  ok('退出码 3', () => assert.equal(final.exitCode, 3));
  ok('新增 RDP011 且原有发现不丢', () => assert.equal(final.findings.length, a.findings.length + 1));
}

console.log('');
console.log(`${passed + failed} 条断言：${passed} 通过 / ${failed} 失败`);
if (failed > 0) {
  process.exitCode = 1;
} else {
  console.log('退出码 0');
}
