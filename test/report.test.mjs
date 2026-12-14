import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { normalizeSpec } from '../src/spec.mjs';
import { analyze } from '../src/model.mjs';
import { renderCheck, renderExit, renderRules, renderVerify, stepRows, toJson } from '../src/report.mjs';
import { RULES } from '../src/rules.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function load(name) {
  const raw = JSON.parse(readFileSync(join(ROOT, 'examples/specs', name), 'utf8'));
  const spec = normalizeSpec(raw);
  return { spec, analysis: analyze(spec) };
}

// CLI 实际打印的是「报告体 + 换行 + 退出码行」。退出码行由 renderExit 统一产出，
// 所以凡是断言「最后一行是退出码」的用例都必须用这个组合，而不是单看 renderCheck。
const full = (analysis, spec) => `${renderCheck(analysis, spec)}\n${renderExit(analysis)}`;

test('逐跳表格的每一格都由模型直接推出（不是渲染层另算一遍）', () => {
  const { analysis } = load('post-302-cross-origin.json');
  const rows = stepRows(analysis);
  assert.deepEqual(rows[0], ['#', '状态', '方法', '体', '凭证', '跨源', '目标']);
  assert.deepEqual(rows[1], [
    '0',
    '302',
    'POST→GET',
    '有→无',
    '有→无',
    '是',
    'https://www.example.com/orders/9',
  ]);
  assert.deepEqual(rows[2], ['1', '200', 'GET', '无', '无', '—', '（终点）']);
});

test('发现的三个字段都出现在渲染结果里（生产者↔渲染器契约）', () => {
  const { spec, analysis } = load('post-302-cross-origin.json');
  const text = full(analysis, spec);
  assert.match(text, /error\s+RDP001\s+方法被降级\s+302：POST -> GET/);
  assert.match(text, /error\s+RDP002\s+请求体被丢弃\s+原本 14 字节/);
  assert.match(text, /error\s+RDP004\s+跨源后 Authorization 被剥离\s+https:\/\/api\.example\.com -> https:\/\/www\.example\.com/);
  assert.match(text, /结论\s+不安全（unsafe）/);
  assert.match(text, /退出码 1$/);
});

test('保真时打印的是「0 条」而不是空白', () => {
  const { spec, analysis } = load('post-307-same-origin.json');
  const text = full(analysis, spec);
  assert.match(text, /发现  0 条 —— 方法、体、凭证在终点与起点等价/);
  assert.match(text, /结论\s+保真（faithful）/);
  assert.match(text, /退出码 0$/);
});

test('弃权时结论与退出码都写 3', () => {
  const { spec, analysis } = load('unknown-status.json');
  const text = full(analysis, spec);
  assert.match(text, /结论\s+无法判定（unknown）/);
  assert.match(text, /退出码 3$/);
});

test('起点/链/终点三行都来自 summary，不是渲染层重新数一遍', () => {
  const { spec, analysis } = load('budget-exact.json');
  const text = renderCheck(analysis, spec);
  assert.match(text, /起点  GET https:\/\/example\.com\/h0/);
  assert.match(text, /链    21 跳 \/ 跟随 20 次重定向（上限 20）/);
  assert.match(text, /终点  GET https:\/\/example\.com\/h20/);
});

test('规则表渲染覆盖每一条规则，并打印总数', () => {
  const text = renderRules();
  for (const rule of RULES) {
    assert.match(text, new RegExp(`${rule.code}\\s+${rule.severity}\\s+${rule.title}`), `${rule.code} 没有正确渲染`);
  }
  assert.match(text, new RegExp(`${RULES.length} 条规则 / 5 层`));
  const rows = text.split('\n').filter((l) => /^[^ ]/.test(l) && /RDP\d{3}/.test(l));
  assert.equal(rows.length, RULES.length, `打印了 ${rows.length} 行，规则表有 ${RULES.length} 条`);
});

test('verify 渲染：一致 / 跳过 / 不一致三种形态', () => {
  const ok = renderVerify({ status: 'verified', hops: 2, divergences: [], threw: false, error: null });
  assert.match(ok, /状态    一致（2 次请求）/);
  assert.match(ok, /未实测  scheme-downgrade/);
  assert.match(ok, /cookie-scope/);

  const skipped = renderVerify({ status: 'skipped', reason: '预测该链无法完成（RDP007），不做实测', hops: 0, divergences: [] });
  assert.match(skipped, /跳过    预测该链无法完成（RDP007），不做实测/);

  const bad = renderVerify({
    status: 'diverged',
    hops: 2,
    threw: false,
    error: null,
    divergences: [{ hop: 1, field: 'method', expected: 'GET', observed: 'POST' }],
  });
  assert.match(bad, /状态    不一致（2 次请求）/);
  assert.match(bad, /差异    第 1 跳 method：预测 GET，实测 POST/);
});

test('JSON 输出是稳定的：同一份分析序列化两次逐字节一致', () => {
  const { spec, analysis } = load('post-302-cross-origin.json');
  const a = JSON.stringify(toJson(analysis, spec, null));
  const b = JSON.stringify(toJson(analysis, spec, null));
  assert.equal(a, b);
  const parsed = JSON.parse(a);
  assert.equal(parsed.findings[0].hop, 0);
  assert.equal(parsed.steps[0].next.method, 'GET');
  assert.equal(parsed.steps[0].next.authorization, false);
  assert.equal(parsed.verify, null);
});

test('JSON 里的 verify 段落把未实测维度也写进去', () => {
  const { spec, analysis } = load('post-307-same-origin.json');
  const parsed = JSON.parse(
    JSON.stringify(
      toJson(analysis, spec, {
        status: 'verified',
        reason: null,
        hops: 2,
        threw: false,
        error: null,
        divergences: [],
      }),
    ),
  );
  assert.equal(parsed.verify.status, 'verified');
  assert.equal(parsed.verify.unverified.length, 2);
});
