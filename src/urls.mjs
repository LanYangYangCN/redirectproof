// URL 解析、Location 解析、origin 比较。纯叶子。
//
// 这里**不自己实现** RFC 3986 的相对引用解析：`new URL(ref, base)` 就是平台提供的
// 外部事实。自己写一个只会引入「我以为的解析」——而本项目全部结论都建立在这一步上。
// 自己实现的只有三件平台不给的东西：origin 比较、userinfo 检出、明文判定。

export class UrlError extends Error {}

const ALLOWED_SCHEMES = new Set(['http:', 'https:']);

export function parseAbsolute(raw, path = 'url') {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new UrlError(`${path}: 必须是非空字符串`);
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new UrlError(`${path}: 不是合法 URL（${raw}）`);
  }
  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    throw new UrlError(`${path}: 只支持 http/https，收到 ${parsed.protocol}`);
  }
  return parsed;
}

// Location 可以是相对引用、协议相对引用、绝对 URL。
// 失败时返回原因而不是抛错：原因本身是 RDP009 的证据。
export function resolveLocation(baseHref, location) {
  if (typeof location !== 'string' || location.trim() === '') {
    return { ok: false, reason: 'empty' };
  }
  let parsed;
  try {
    parsed = new URL(location, baseHref);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    return { ok: false, reason: 'scheme', scheme: parsed.protocol };
  }
  return { ok: true, href: parsed.href };
}

// origin = scheme + host + port。fetch 判「跨源」用的就是它。
export function originOf(href) {
  return new URL(href).origin;
}

export function schemeOf(href) {
  return new URL(href).protocol;
}

export function hasUserinfo(href) {
  const parsed = new URL(href);
  return parsed.username !== '' || parsed.password !== '';
}

// 明文 = http。https 之外的 scheme 在 resolveLocation 已经被拒。
export function isPlaintext(href) {
  return new URL(href).protocol === 'http:';
}

// 片段不参与请求，也不参与循环判定：/a#x 与 /a 是同一个请求目标。
export function withoutFragment(href) {
  const parsed = new URL(href);
  parsed.hash = '';
  return parsed.href;
}

export function pathAndQuery(href) {
  const parsed = new URL(href);
  return `${parsed.pathname}${parsed.search}`;
}

export function sameOrigin(a, b) {
  return originOf(a) === originOf(b);
}
