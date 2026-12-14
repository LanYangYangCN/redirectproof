#!/usr/bin/env node
// 生成夹具。手写 21 跳的链一定会错一处，所以用脚本生成并当场断言字节数。
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'specs');

const write = (name, spec) => {
  writeFileSync(join(DIR, name), `${JSON.stringify(spec, null, 2)}\n`);
  console.log(`  ${name}`);
};

const authJson = { authorization: 'Bearer sk_live_1', 'content-type': 'application/json' };
const body = '{"amount":120}';
if (Buffer.byteLength(body, 'utf8') !== 14) throw new Error('body 不是 14 字节，README 的数字会错');

console.log('生成夹具：');

// 1. POST 跨源 302：方法降级 + 体丢弃 + 凭证剥离（三条规则同时命中）
write('post-302-cross-origin.json', {
  request: {
    method: 'POST',
    url: 'https://api.example.com/orders',
    headers: authJson,
    body: { kind: 'text', text: body },
  },
  chain: [{ status: 302, location: 'https://www.example.com/orders/9' }, { status: 200 }],
});

// 2. POST 同源 307：什么都不该变
write('post-307-same-origin.json', {
  request: {
    method: 'POST',
    url: 'https://api.example.com/orders',
    headers: authJson,
    body: { kind: 'text', text: body },
  },
  chain: [{ status: 307, location: '/orders/9' }, { status: 201 }],
});

// 3. 流式体 + 307：第二跳前必死
write('stream-307.json', {
  request: {
    method: 'POST',
    url: 'https://upload.example.com/blob',
    headers: { authorization: 'Bearer sk_live_1' },
    body: { kind: 'stream' },
  },
  chain: [{ status: 307, location: '/blob/retry' }, { status: 201 }],
});

// 4. https -> http：方法体都不变，但凭证落到明文
write('downgrade-plaintext.json', {
  request: {
    method: 'POST',
    url: 'https://api.example.com/pay',
    headers: authJson,
    body: { kind: 'text', text: body },
  },
  chain: [{ status: 307, location: 'http://api.example.com/pay' }, { status: 200 }],
});

// 5. Location 带 userinfo：cors 模式整条链拒绝
write('userinfo-location.json', {
  request: { method: 'GET', url: 'https://api.example.com/a' },
  chain: [{ status: 302, location: 'https://user:pass@cdn.example.com/a' }, { status: 200 }],
});

// 6. 循环
write('loop.json', {
  request: { method: 'GET', url: 'https://example.com/a' },
  chain: [{ status: 302, location: '/b' }, { status: 302, location: '/a' }, { status: 200 }],
});

// 7. 超预算：21 次重定向（上限 20）
write('budget-exceeded.json', {
  request: { method: 'GET', url: 'https://example.com/h0' },
  chain: [
    ...Array.from({ length: 21 }, (_, i) => ({ status: 302, location: `/h${i + 1}` })),
    { status: 200 },
  ],
});

// 8. 恰好 20 次：边界不能报超预算
write('budget-exact.json', {
  request: { method: 'GET', url: 'https://example.com/h0' },
  chain: [
    ...Array.from({ length: 20 }, (_, i) => ({ status: 302, location: `/h${i + 1}` })),
    { status: 200 },
  ],
});

// 9. Location 用了非 http(s) scheme
write('bad-location.json', {
  request: { method: 'GET', url: 'https://example.com/a' },
  chain: [{ status: 302, location: 'ftp://files.example.com/a' }, { status: 200 }],
});

// 10. 200 后面还有一跳：不可判定
write('unknown-status.json', {
  request: { method: 'GET', url: 'https://example.com/a' },
  chain: [{ status: 302, location: '/b' }, { status: 200 }, { status: 200 }],
});

// 11. PATCH + 301：标准只改 POST，PATCH 必须保留（最容易被写错的一条）
write('patch-301.json', {
  request: {
    method: 'PATCH',
    url: 'https://api.example.com/orders/9',
    headers: authJson,
    body: { kind: 'text', text: body },
  },
  chain: [{ status: 301, location: '/orders/10' }, { status: 200 }],
});

// 12. HEAD + 303：HEAD 必须还是 HEAD
write('head-303.json', {
  request: { method: 'HEAD', url: 'https://example.com/health' },
  chain: [{ status: 303, location: '/health/ready' }, { status: 204 }],
});

console.log('12 个夹具已写入 examples/specs/');
