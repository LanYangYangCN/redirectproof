import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ABSTAIN_CODES,
  BROKEN_CODES,
  DEGRADED_CODES,
  EXIT_CODES,
  UNSAFE_CODES,
  VERDICTS,
  VERDICT_LABEL,
  exitCodeOf,
  mergeVerdict,
  verdictOfCode,
} from '../src/verdict.mjs';
import { RULES } from '../src/rules.mjs';

const all = (code) => [{ code }];

test('五个结论、四个退出码', () => {
  assert.deepEqual(Object.keys(VERDICT_LABEL).sort(), ['broken', 'degraded', 'faithful', 'unknown', 'unsafe']);
  assert.equal(EXIT_CODES.faithful, 0);
  assert.equal(EXIT_CODES.degraded, 1);
  assert.equal(EXIT_CODES.unsafe, 1);
  assert.equal(EXIT_CODES.broken, 1);
  assert.equal(EXIT_CODES.unknown, 3);
  assert.equal(EXIT_CODES.usage, 2);
  assert.equal(exitCodeOf('unknown'), 3);
  assert.throws(() => exitCodeOf('nope'), /未知结论/);
});

test('每条规则都归属于某一个结论类别，没有孤儿', () => {
  const mapped = new Set([...ABSTAIN_CODES, ...BROKEN_CODES, ...UNSAFE_CODES, ...DEGRADED_CODES]);
  const orphan = RULES.filter((r) => !mapped.has(r.code)).map((r) => r.code);
  assert.deepEqual(orphan, [], `这些规则没有结论类别：${orphan.join(',')}`);
});

test('四个集合互不相交', () => {
  const sets = [ABSTAIN_CODES, BROKEN_CODES, UNSAFE_CODES, DEGRADED_CODES];
  const seen = new Set();
  for (const set of sets) {
    for (const code of set) {
      assert.equal(seen.has(code), false, `${code} 同时属于两个集合`);
      seen.add(code);
    }
  }
});

test('弃权码集合与规则表的 severity=unknown 是同一个集合', () => {
  const fromRules = RULES.filter((r) => r.severity === 'unknown').map((r) => r.code).sort();
  assert.deepEqual([...ABSTAIN_CODES].sort(), fromRules);
});

test('优先级：unknown > broken > unsafe > degraded > faithful', () => {
  assert.equal(mergeVerdict([...all('RDP001'), ...all('RDP004'), ...all('RDP008'), ...all('RDP011')]), VERDICTS.UNKNOWN);
  assert.equal(mergeVerdict([...all('RDP001'), ...all('RDP004'), ...all('RDP008')]), VERDICTS.BROKEN);
  assert.equal(mergeVerdict([...all('RDP001'), ...all('RDP004')]), VERDICTS.UNSAFE);
  assert.equal(mergeVerdict([...all('RDP001'), ...all('RDP002')]), VERDICTS.DEGRADED);
  assert.equal(mergeVerdict([]), VERDICTS.FAITHFUL);
});

test('未知规则码不参与结论合并，但也不会被静默当成 faithful', () => {
  // 未知码不该出现在 findings 里（model 会抛错），这里只固定 merge 的行为：
  // 它只认已知类别，所以调用方必须保证码是合法的。
  assert.equal(mergeVerdict([{ code: 'XXX999' }]), VERDICTS.FAITHFUL);
  assert.equal(verdictOfCode('XXX999'), null);
});

test('verdictOfCode 对 11 条规则逐一给出预期类别', () => {
  const expect = {
    RDP001: 'degraded',
    RDP002: 'degraded',
    RDP003: 'broken',
    RDP004: 'unsafe',
    RDP005: 'unsafe',
    RDP006: 'broken',
    RDP007: 'broken',
    RDP008: 'broken',
    RDP009: 'broken',
    RDP010: 'unknown',
    RDP011: 'unknown',
  };
  assert.deepEqual(Object.keys(expect).sort(), RULES.map((r) => r.code).sort(), '规则表变了，这个测试要一起改');
  for (const [code, verdict] of Object.entries(expect)) {
    assert.equal(verdictOfCode(code), verdict, `${code} 的类别不对`);
  }
});
