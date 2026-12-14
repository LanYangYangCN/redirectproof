import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { normalizeSpec } from '../src/spec.mjs';
import { analyze } from '../src/model.mjs';
import { applyVerify, verify } from '../src/verify.mjs';
import { toJson } from '../src/report.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function load(name) {
  const raw = JSON.parse(readFileSync(join(ROOT, 'examples/specs', name), 'utf8'));
  const spec = normalizeSpec(raw);
  return { spec, analysis: analyze(spec) };
}

async function run(name) {
  const { spec, analysis } = load(name);
  const result = await verify(spec, analysis);
  return { spec, analysis, result, final: applyVerify(analysis, result) };
}

test('302 跨源：规范推导与本机 fetch 实测一致', async () => {
  const { result } = await run('post-302-cross-origin.json');
  assert.equal(result.status, 'verified');
  assert.equal(result.hops, 2);
  assert.deepEqual(result.divergences, []);
  assert.equal(result.threw, false);
});

test('307 同源：方法、体、凭证全部保住，实测也一致', async () => {
  const { result } = await run('post-307-same-origin.json');
  assert.equal(result.status, 'verified');
  assert.equal(result.hops, 2);
  assert.deepEqual(result.divergences, []);
});

test('流式体：预测「必失败」，实测也失败（这一条只有真跑才能确认）', async () => {
  const { result } = await run('stream-307.json');
  assert.equal(result.threw, true);
  assert.equal(result.status, 'verified', '预测失败 + 实测失败 = 一致');
  assert.equal(result.hops, 1, '只有第一跳发出去了');
});

test('恰好 20 次重定向：实测 21 次请求，与推导一致', async () => {
  const { result } = await run('budget-exact.json');
  assert.equal(result.status, 'verified');
  assert.equal(result.hops, 21);
});

test('链断开的场景不做实测，并说明原因（跳过 ≠ 做不到）', async () => {
  for (const [name, code] of [
    ['loop.json', 'RDP007'],
    ['budget-exceeded.json', 'RDP008'],
    ['bad-location.json', 'RDP009'],
    ['userinfo-location.json', 'RDP006'],
    ['unknown-status.json', 'RDP010'],
  ]) {
    const { result } = await run(name);
    assert.equal(result.status, 'skipped', `${name} 应该跳过`);
    assert.match(result.reason, new RegExp(code), `${name} 的跳过原因要指出是哪条规则`);
  }
});

test('本机回环端口绝不进输出（否则 JSON 每次都不一样）', async () => {
  const { spec, result, final } = await run('post-302-cross-origin.json');
  const json = JSON.stringify(toJson(final, spec, result));
  assert.equal(json.includes('127.0.0.1'), false, '输出里漏出了本机地址');
  assert.equal(json.includes('localhost'), false);
});

test('实测两次结果完全一致', async () => {
  const a = await run('post-302-cross-origin.json');
  const b = await run('post-302-cross-origin.json');
  assert.deepEqual(a.result, b.result);
});

test('并发 verify 互不干扰（每个实例用自己的回环端口）', async () => {
  const names = ['post-302-cross-origin.json', 'post-307-same-origin.json', 'stream-307.json', 'patch-301.json'];
  const results = await Promise.all(names.map((n) => run(n)));
  assert.deepEqual(results.map((r) => r.result.status), ['verified', 'verified', 'verified', 'verified']);
  assert.deepEqual(results.map((r) => r.result.hops), [2, 2, 1, 2]);
});

test('预测与实测不一致时降级成无法判定，而不是判红', () => {
  const { spec, analysis } = load('post-307-same-origin.json');
  const synthetic = {
    status: 'diverged',
    reason: null,
    hops: 2,
    threw: false,
    error: null,
    divergences: [{ hop: 1, field: 'method', expected: 'POST', observed: 'GET' }],
  };
  const final = applyVerify(analysis, synthetic);
  assert.equal(final.verdict, 'unknown');
  assert.equal(final.exitCode, 3);
  const added = final.findings.find((f) => f.code === 'RDP011');
  assert.ok(added, '必须新增 RDP011');
  assert.match(added.detail, /第 1 跳 method：预测POST，实测GET/);
  assert.equal(final.findings.length, analysis.findings.length + 1, '原有发现不能丢');
  assert.equal(toJson(final, spec, synthetic).verify.status, 'diverged');
});

test('一致时 applyVerify 原样返回（不制造新的 finding）', () => {
  const { analysis } = load('post-307-same-origin.json');
  const same = applyVerify(analysis, {
    status: 'verified',
    reason: null,
    hops: 2,
    threw: false,
    error: null,
    divergences: [],
  });
  assert.equal(same, analysis);
  assert.equal(same.findings.length, 0);
});

test('不一致的分支里 hop=null 的差异也能渲染成一句话', () => {
  const { analysis } = load('post-307-same-origin.json');
  const final = applyVerify(analysis, {
    status: 'diverged',
    hops: 3,
    threw: false,
    error: null,
    divergences: [{ hop: null, field: 'hopCount', expected: 2, observed: 3 }],
  });
  assert.match(final.findings.at(-1).detail, /hopCount：预测2，实测3/);
});
