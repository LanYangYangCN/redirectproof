import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { normalizeSpec } from '../src/spec.mjs';
import { analyze } from '../src/model.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function run(name, patch = (spec) => spec) {
  const raw = JSON.parse(readFileSync(join(ROOT, 'examples/specs', name), 'utf8'));
  return analyze(normalizeSpec(patch(raw)));
}

const codes = (analysis) => analysis.findings.map((f) => f.code);

test('夹具 1：POST 跨源 302 —— 方法、体、凭证三条一起命中', () => {
  const a = run('post-302-cross-origin.json');
  assert.deepEqual(codes(a), ['RDP001', 'RDP002', 'RDP004']);
  assert.equal(a.verdict, 'unsafe');
  assert.equal(a.exitCode, 1);
  assert.equal(a.steps[0].next.method, 'GET');
  assert.equal(a.steps[0].next.hasBody, false);
  assert.equal(a.steps[0].next.auth, false);
  assert.equal(a.steps[0].next.contentType, false);
  assert.equal(a.summary.finalMethod, 'GET');
  assert.equal(a.summary.finalAuth, false);
  assert.equal(a.summary.crossOriginHops, 1);
  assert.match(a.findings[1].detail, /原本 14 字节/);
});

test('夹具 2：POST 同源 307 —— 一条发现都不该有', () => {
  const a = run('post-307-same-origin.json');
  assert.deepEqual(codes(a), []);
  assert.equal(a.verdict, 'faithful');
  assert.equal(a.exitCode, 0);
  assert.equal(a.steps[0].next.method, 'POST');
  assert.equal(a.steps[0].next.hasBody, true);
  assert.equal(a.steps[0].next.auth, true);
});

test('夹具 3：流式体在第一次重定向就死，且不再往下走', () => {
  const a = run('stream-307.json');
  assert.deepEqual(codes(a), ['RDP003']);
  assert.equal(a.verdict, 'broken');
  assert.equal(a.terminal, 'failed');
  assert.equal(a.failureCode, 'RDP003');
  assert.equal(a.steps.length, 1);
  // target 已解析出来（verify 要用它构造 Location），但 next 是 null（没有下一跳）
  assert.equal(a.steps[0].target, 'https://upload.example.com/blob/retry');
  assert.equal(a.steps[0].next, null);
});

test('夹具 4：https -> http 带凭证 —— 跨源剥离 + 明文暴露', () => {
  const a = run('downgrade-plaintext.json');
  assert.deepEqual(codes(a), ['RDP004', 'RDP005']);
  assert.equal(a.verdict, 'unsafe');
  assert.match(a.findings[1].detail, /https -> http，且请求带 Authorization/);
});

test('夹具 5：Location 带 userinfo —— 链直接断', () => {
  const a = run('userinfo-location.json');
  assert.deepEqual(codes(a), ['RDP006']);
  assert.equal(a.verdict, 'broken');
  assert.equal(a.failureCode, 'RDP006');
});

test('夹具 6：循环归因到「第一次访问的那一跳」', () => {
  const a = run('loop.json');
  assert.deepEqual(codes(a), ['RDP007']);
  assert.equal(a.verdict, 'broken');
  assert.equal(a.findings[0].at, 1);
  assert.match(a.findings[0].detail, /与第 0 跳相同/);
});

test('夹具 7：21 次重定向超预算，报在第 21 次', () => {
  const a = run('budget-exceeded.json');
  assert.deepEqual(codes(a), ['RDP008']);
  assert.equal(a.verdict, 'broken');
  assert.equal(a.summary.redirects, 20);
  assert.equal(a.findings[0].at, 20);
  assert.match(a.findings[0].detail, /已跟随 20 次，第 21 次超出上限/);
});

test('夹具 8：恰好 20 次是边界内，不能报超预算', () => {
  const a = run('budget-exact.json');
  assert.deepEqual(codes(a), []);
  assert.equal(a.verdict, 'faithful');
  assert.equal(a.summary.redirects, 20);
  assert.equal(a.summary.hops, 21);
});

test('夹具 9：非 http(s) 的 Location 断链，且说清是 scheme 问题', () => {
  const a = run('bad-location.json');
  assert.deepEqual(codes(a), ['RDP009']);
  assert.equal(a.verdict, 'broken');
  assert.match(a.findings[0].detail, /scheme 是 ftp:/);
});

test('夹具 10：200 后面还有一跳 —— 弃权，不是判没问题', () => {
  const a = run('unknown-status.json');
  assert.deepEqual(codes(a), ['RDP010']);
  assert.equal(a.verdict, 'unknown');
  assert.equal(a.exitCode, 3);
  assert.equal(a.findings[0].at, 1);
});

test('夹具 11：301 + PATCH 必须保留 PATCH（最容易写错的一条）', () => {
  const a = run('patch-301.json');
  assert.deepEqual(codes(a), []);
  assert.equal(a.verdict, 'faithful');
  assert.equal(a.summary.finalMethod, 'PATCH');
  assert.equal(a.summary.finalHasBody, true);
});

test('夹具 12：303 + HEAD 必须还是 HEAD', () => {
  const a = run('head-303.json');
  assert.deepEqual(codes(a), []);
  assert.equal(a.summary.finalMethod, 'HEAD');
});

test('302 + PUT 不改方法也不丢体（规范只改 POST）', () => {
  const a = run('post-302-cross-origin.json', (spec) => {
    spec.request.method = 'PUT';
    spec.request.url = 'https://api.example.com/orders';
    spec.chain[0].location = '/orders/9';
    return spec;
  });
  assert.deepEqual(codes(a), []);
  assert.equal(a.summary.finalMethod, 'PUT');
  assert.equal(a.summary.finalHasBody, true);
});

test('跨源但本来就没带 Authorization —— 不报 RDP004', () => {
  const a = run('post-302-cross-origin.json', (spec) => {
    delete spec.request.headers.authorization;
    return spec;
  });
  assert.equal(codes(a).includes('RDP004'), false);
  assert.deepEqual(codes(a), ['RDP001', 'RDP002']);
});

test('明文降级但既无凭证也无 credentials=include —— 不报 RDP005', () => {
  const a = run('downgrade-plaintext.json', (spec) => {
    delete spec.request.headers.authorization;
    return spec;
  });
  assert.equal(codes(a).includes('RDP005'), false);
});

test('明文降级 + credentials=include 即使没有 Authorization 也报 RDP005', () => {
  const a = run('downgrade-plaintext.json', (spec) => {
    delete spec.request.headers.authorization;
    spec.request.credentials = 'include';
    return spec;
  });
  assert.deepEqual(codes(a), ['RDP005']);
  assert.match(a.findings[0].detail, /credentials=include/);
});

test('循环检查排在预算之前：短循环报循环，不报超预算', () => {
  const a = run('loop.json', (spec) => {
    spec.limits = { maxRedirects: 1 };
    return spec;
  });
  assert.deepEqual(codes(a), ['RDP007']);
});

test('maxRedirects=0 时第一次重定向就超预算', () => {
  const a = run('post-307-same-origin.json', (spec) => {
    spec.limits = { maxRedirects: 0 };
    return spec;
  });
  assert.deepEqual(codes(a), ['RDP008']);
  assert.equal(a.findings[0].at, 0);
});

test('同源 302 后再次跨源：凭证一旦被剥离就不会回来', () => {
  const raw = {
    request: {
      method: 'POST',
      url: 'https://a.example/start',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: { kind: 'text', text: '{}' },
    },
    chain: [
      { status: 302, location: 'https://b.example/mid' },
      { status: 307, location: 'https://b.example/end' },
      { status: 200 },
    ],
  };
  const a = analyze(normalizeSpec(raw));
  assert.equal(a.steps[1].request.auth, false, '第二跳起就没有 Authorization 了');
  assert.equal(a.steps[1].next.auth, false);
  assert.equal(a.summary.finalAuth, false);
  // 只有第一跳跨源，第二跳是同源，所以 RDP004 只该出现一次
  assert.equal(codes(a).filter((c) => c === 'RDP004').length, 1);
});

test('空 findings 时结论是 faithful，不是 unknown', () => {
  const a = run('post-307-same-origin.json');
  assert.equal(a.findings.length, 0);
  assert.equal(a.verdict, 'faithful');
});
