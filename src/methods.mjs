// 状态码 -> 方法变换。纯叶子。
//
// 唯一的权威是 Fetch 标准 §4.4（HTTP-redirect fetch）：
//
//   301 / 302 且方法为 POST        -> GET，体置空
//   303 且方法不是 GET 或 HEAD      -> GET，体置空
//   307 / 308                      -> 方法、体都不动
//
// 三条最容易被写错的地方：
//
// 1. **301/302 只把 POST 改 GET**。PATCH / PUT / DELETE 在 301/302 上是保留的。
//    绝大多数「301 一律变 GET」的说法来自浏览器上古行为，不是标准。
// 2. **303 对 HEAD 不改**。写成「303 一律 GET」会把 HEAD 探活变成 GET 下载。
// 3. **体被置空时，体头也被删**（Content-Encoding / Language / Location / Type）。
//    体丢了却留着 Content-Type，服务端会按 JSON 解析一个空体。

export const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

// Fetch 里的 "request-body-header name"。
export const BODY_HEADER_NAMES = ['content-encoding', 'content-language', 'content-location', 'content-type'];

// Node fetch（undici）实测上限：最多跟随 20 次重定向，第 21 次请求后报
// `redirect count exceeded`。声明成常量而不是散在代码里，README 的数字才对得上。
export const DEFAULT_MAX_REDIRECTS = 20;

export const BODY_KINDS = ['none', 'text', 'stream'];

export function isRedirectStatus(status) {
  return REDIRECT_STATUSES.includes(status);
}

export function transformMethod(status, method) {
  const upper = String(method).toUpperCase();
  if (status === 301 || status === 302) return upper === 'POST' ? 'GET' : upper;
  if (status === 303) return upper === 'GET' || upper === 'HEAD' ? upper : 'GET';
  return upper;
}

// 方法变了 <=> 体被置空。两件事在标准里是同一条分支，写成两个独立判断就会分叉。
export function methodChanges(status, method) {
  return transformMethod(status, method) !== String(method).toUpperCase();
}

// 流式体只能读一次：只要还要再发一次请求，就必然失败。
// text 体在标准里是「safely extracting source」，可以重放。
export function isReplayableBody(kind) {
  return kind !== 'stream';
}
