import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX_REDIRECTS,
  REDIRECT_STATUSES,
  BODY_HEADER_NAMES,
  isRedirectStatus,
  isReplayableBody,
  methodChanges,
  transformMethod,
} from '../src/methods.mjs';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

test('301/302 只把 POST 改成 GET，其它方法原样保留', () => {
  for (const status of [301, 302]) {
    assert.equal(transformMethod(status, 'GET'), 'GET');
    assert.equal(transformMethod(status, 'HEAD'), 'HEAD');
    assert.equal(transformMethod(status, 'POST'), 'GET', `${status} 必须把 POST 改 GET`);
    // 这三条是最容易被写错的：大量资料说「301 一律变 GET」。
    assert.equal(transformMethod(status, 'PUT'), 'PUT', `${status} 不该改 PUT`);
    assert.equal(transformMethod(status, 'PATCH'), 'PATCH', `${status} 不该改 PATCH`);
    assert.equal(transformMethod(status, 'DELETE'), 'DELETE', `${status} 不该改 DELETE`);
  }
});

test('303 把非 GET/HEAD 都改成 GET，HEAD 保留', () => {
  assert.equal(transformMethod(303, 'GET'), 'GET');
  assert.equal(transformMethod(303, 'HEAD'), 'HEAD', 'HEAD 探活不能被 303 变成下载');
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal(transformMethod(303, method), 'GET', `303 必须把 ${method} 改 GET`);
  }
});

test('307/308 一个方法都不改', () => {
  for (const status of [307, 308]) {
    for (const method of METHODS) {
      assert.equal(transformMethod(status, method), method, `${status} 不该改 ${method}`);
    }
  }
});

test('方法名大小写不敏感，输出统一大写', () => {
  assert.equal(transformMethod(302, 'post'), 'GET');
  assert.equal(transformMethod(307, 'patch'), 'PATCH');
  assert.equal(transformMethod(301, 'Put'), 'PUT');
});

test('methodChanges 与 transformMethod 不可能分叉', () => {
  for (const status of REDIRECT_STATUSES) {
    for (const method of METHODS) {
      assert.equal(
        methodChanges(status, method),
        transformMethod(status, method) !== method,
        `${status} ${method}`,
      );
    }
  }
});

test('只有 stream 体不可重放', () => {
  assert.equal(isReplayableBody('text'), true);
  assert.equal(isReplayableBody('none'), true);
  assert.equal(isReplayableBody('stream'), false);
});

test('重定向状态码集合与 Node fetch 实测一致', () => {
  assert.deepEqual(REDIRECT_STATUSES, [301, 302, 303, 307, 308]);
  for (const status of [300, 304, 305, 306, 200, 201, 400]) {
    assert.equal(isRedirectStatus(status), false, `${status} 不该被当成可跟随的重定向`);
  }
});

test('上限常量是 Node fetch 的实测值 20，不是猜的', () => {
  assert.equal(DEFAULT_MAX_REDIRECTS, 20);
});

test('体头名单覆盖 Fetch 的四个 request-body-header name', () => {
  assert.deepEqual(BODY_HEADER_NAMES, [
    'content-encoding',
    'content-language',
    'content-location',
    'content-type',
  ]);
});
