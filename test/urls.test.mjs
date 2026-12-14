import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  UrlError,
  hasUserinfo,
  isPlaintext,
  originOf,
  parseAbsolute,
  pathAndQuery,
  resolveLocation,
  sameOrigin,
  schemeOf,
  withoutFragment,
} from '../src/urls.mjs';

const BASE = 'https://api.example.com/v1/orders/9?expand=items#top';

test('相对引用按 RFC 3986 解析（交给平台，不自己实现）', () => {
  const cases = [
    ['../pay', 'https://api.example.com/v1/pay'],
    ['./pay', 'https://api.example.com/v1/orders/pay'],
    ['/pay', 'https://api.example.com/pay'],
    ['//cdn.example.com/x', 'https://cdn.example.com/x'],
    ['?q=1', 'https://api.example.com/v1/orders/9?q=1'],
    ['#frag', 'https://api.example.com/v1/orders/9?expand=items#frag'],
    ['https://other.example/z', 'https://other.example/z'],
  ];
  for (const [ref, want] of cases) {
    const got = resolveLocation(BASE, ref);
    assert.equal(got.ok, true, `${ref} 应该能解析`);
    assert.equal(got.href, want, `${ref} 解析结果不对`);
  }
});

test('不可用的 Location 返回原因而不是抛错', () => {
  assert.deepEqual(resolveLocation(BASE, ''), { ok: false, reason: 'empty' });
  assert.deepEqual(resolveLocation(BASE, '   '), { ok: false, reason: 'empty' });
  assert.equal(resolveLocation(BASE, 'http://[bad').reason, 'invalid');
  const ftp = resolveLocation(BASE, 'ftp://files.example.com/x');
  assert.equal(ftp.ok, false);
  assert.equal(ftp.reason, 'scheme');
  assert.equal(ftp.scheme, 'ftp:');
  assert.equal(resolveLocation(BASE, 'mailto:a@b.c').reason, 'scheme');
});

test('非字符串 Location 不崩，按空处理', () => {
  for (const bad of [null, undefined, 42, {}, []]) {
    assert.equal(resolveLocation(BASE, bad).reason, 'empty');
  }
});

test('origin 由 scheme + host + port 决定，默认端口被归一化', () => {
  assert.equal(originOf('https://a.example/x'), 'https://a.example');
  assert.equal(originOf('https://a.example:443/x'), 'https://a.example', '默认端口不构成新 origin');
  assert.equal(originOf('https://a.example:8443/x'), 'https://a.example:8443');
  assert.notEqual(originOf('https://a.example/x'), originOf('http://a.example/x'), 'scheme 不同即跨源');
  assert.notEqual(originOf('https://a.example/x'), originOf('https://b.example/x'));
  assert.equal(sameOrigin('https://a.example/x', 'https://a.example/y'), true);
});

test('路径大小写不影响 origin，路径不同也不影响', () => {
  assert.equal(originOf('https://A.Example/x'), originOf('https://a.example/y'));
});

test('userinfo 检出', () => {
  assert.equal(hasUserinfo('https://user:pass@a.example/x'), true);
  assert.equal(hasUserinfo('https://user@a.example/x'), true);
  assert.equal(hasUserinfo('https://:pass@a.example/x'), true);
  assert.equal(hasUserinfo('https://a.example/x'), false);
});

test('明文判定只看 scheme', () => {
  assert.equal(isPlaintext('http://a.example/x'), true);
  assert.equal(isPlaintext('https://a.example/x'), false);
  assert.equal(schemeOf('https://a.example/x'), 'https:');
});

test('片段不参与请求目标与循环判定', () => {
  assert.equal(withoutFragment('https://a.example/x#a'), 'https://a.example/x');
  assert.equal(withoutFragment('https://a.example/x#b'), withoutFragment('https://a.example/x#a'));
  assert.equal(pathAndQuery('https://a.example/v1/x?q=1#f'), '/v1/x?q=1');
});

test('parseAbsolute 只接受 http/https 绝对地址', () => {
  assert.equal(parseAbsolute('https://a.example/x').href, 'https://a.example/x');
  assert.throws(() => parseAbsolute('ftp://a.example/x'), UrlError);
  assert.throws(() => parseAbsolute('/relative'), UrlError);
  assert.throws(() => parseAbsolute(''), UrlError);
  assert.throws(() => parseAbsolute(undefined), UrlError);
});
