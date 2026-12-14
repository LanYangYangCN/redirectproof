import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpecError, normalizeSpec } from '../src/spec.mjs';

const minimal = () => ({
  request: { method: 'GET', url: 'https://a.example/x' },
  chain: [{ status: 200 }],
});

const withRequest = (patch) => {
  const spec = minimal();
  Object.assign(spec.request, patch);
  return spec;
};

test('最小 spec 的默认值就是文档里写的默认值', () => {
  const spec = normalizeSpec(minimal());
  assert.equal(spec.limits.maxRedirects, 20);
  assert.equal(spec.request.credentials, 'same-origin');
  assert.equal(spec.request.method, 'GET');
  assert.deepEqual(spec.request.headers, {});
  assert.deepEqual(spec.request.body, { kind: 'none', text: null });
});

test('方法被归一化成大写', () => {
  assert.equal(normalizeSpec(withRequest({ method: 'post' })).request.method, 'POST');
});

test('头名归一化到小写，且拒绝大小写重名', () => {
  const spec = normalizeSpec(withRequest({ headers: { Authorization: 'Bearer t' } }));
  assert.equal(spec.request.headers.authorization, 'Bearer t');
  assert.throws(
    () => normalizeSpec(withRequest({ headers: { Authorization: 'a', authorization: 'b' } })),
    /重名/,
  );
});

test('拒绝未知字段 —— 笔误不能变成一条 finding', () => {
  assert.throws(() => normalizeSpec({ ...minimal(), extra: 1 }), /未知顶层字段/);
  assert.throws(() => normalizeSpec(withRequest({ header: {} })), /未知字段/);
  assert.throws(
    () => normalizeSpec({ request: minimal().request, chain: [{ status: 200, Location: '/x' }] }),
    /未知字段/,
  );
  assert.throws(() => normalizeSpec({ ...minimal(), limits: { max: 3 } }), /未知字段/);
});

test('request 缺 method / url 直接报错', () => {
  assert.throws(() => normalizeSpec({ request: { url: 'https://a.example/x' }, chain: [{ status: 200 }] }), /request.method/);
  assert.throws(() => normalizeSpec({ request: { method: 'GET' }, chain: [{ status: 200 }] }), /request.url/);
});

test('method 必须是 HTTP token', () => {
  for (const bad of ['', 'GET POST', 'GE\nT', 42]) {
    assert.throws(() => normalizeSpec(withRequest({ method: bad })), SpecError, `${JSON.stringify(bad)} 应被拒`);
  }
});

test('url 只接受 http/https 绝对地址', () => {
  assert.throws(() => normalizeSpec(withRequest({ url: '/x' })), /request.url/);
  assert.throws(() => normalizeSpec(withRequest({ url: 'ftp://a.example/x' })), /http\/https/);
});

test('body.kind 三选一，text 与 stream 的约束不同', () => {
  assert.equal(normalizeSpec(withRequest({ body: { kind: 'text', text: 'x' } })).request.body.kind, 'text');
  assert.equal(normalizeSpec(withRequest({ body: { kind: 'stream' } })).request.body.kind, 'stream');
  assert.throws(() => normalizeSpec(withRequest({ body: { kind: 'blob' } })), /none \/ text \/ stream/);
  assert.throws(() => normalizeSpec(withRequest({ body: { kind: 'text' } })), /必须给字符串 text/);
  assert.throws(() => normalizeSpec(withRequest({ body: { kind: 'none', text: 'x' } })), /不能给 text/);
  assert.throws(() => normalizeSpec(withRequest({ body: { kind: 'stream', text: 'x' } })), /不能给 text/);
});

test('空字符串体必须写成 kind=none（否则 verify 会多出一类假不一致）', () => {
  assert.throws(() => normalizeSpec(withRequest({ body: { kind: 'text', text: '' } })), /kind=none/);
});

test('credentials 三选一', () => {
  for (const mode of ['omit', 'same-origin', 'include']) {
    assert.equal(normalizeSpec(withRequest({ credentials: mode })).request.credentials, mode);
  }
  assert.throws(() => normalizeSpec(withRequest({ credentials: 'always' })), /omit \/ same-origin \/ include/);
});

test('chain 必须非空，状态码必须在 100–599', () => {
  assert.throws(() => normalizeSpec({ ...minimal(), chain: [] }), /非空数组/);
  assert.throws(() => normalizeSpec({ ...minimal(), chain: [{ status: 99 }] }), /100–599/);
  assert.throws(() => normalizeSpec({ ...minimal(), chain: [{ status: 600 }] }), /100–599/);
  assert.throws(() => normalizeSpec({ ...minimal(), chain: [{ status: 200.5 }] }), /整数/);
  assert.throws(() => normalizeSpec({ ...minimal(), chain: ['200'] }), /必须是对象/);
});

test('location 只接受字符串或省略', () => {
  assert.equal(normalizeSpec({ ...minimal(), chain: [{ status: 302 }] }).chain[0].location, null);
  assert.throws(() => normalizeSpec({ ...minimal(), chain: [{ status: 302, location: 42 }] }), /必须是字符串/);
});

test('maxRedirects 是 0–200 的整数，0 是合法值', () => {
  assert.equal(normalizeSpec({ ...minimal(), limits: { maxRedirects: 0 } }).limits.maxRedirects, 0);
  assert.throws(() => normalizeSpec({ ...minimal(), limits: { maxRedirects: -1 } }), /0–200/);
  assert.throws(() => normalizeSpec({ ...minimal(), limits: { maxRedirects: 201 } }), /0–200/);
  assert.throws(() => normalizeSpec({ ...minimal(), limits: { maxRedirects: '20' } }), /整数/);
});

test('spec 不是对象时报错，不是崩在别处', () => {
  for (const bad of [null, [], 'x', 42]) {
    assert.throws(() => normalizeSpec(bad), /必须是 JSON 对象/);
  }
});
