// spec 归一化与校验。
//
// 严格拒绝未知字段：把 `location` 写成 `Location` 的笔误如果被静默忽略，
// 工具会得出「这一跳没有 Location」的结论 —— 而那是它自己读错了文件。
// 这类错误必须变成退出码 2，不能变成一条 finding。

import { parseAbsolute, UrlError } from './urls.mjs';
import { BODY_KINDS, DEFAULT_MAX_REDIRECTS } from './methods.mjs';

export class SpecError extends Error {}

const TOP_KEYS = new Set(['request', 'chain', 'limits']);
const REQUEST_KEYS = new Set(['method', 'url', 'headers', 'body', 'credentials']);
const BODY_KEYS = new Set(['kind', 'text']);
const LIMIT_KEYS = new Set(['maxRedirects']);
const HOP_KEYS = new Set(['status', 'location']);
const CREDENTIAL_MODES = ['omit', 'same-origin', 'include'];

const TOKEN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

function fail(path, msg) {
  throw new SpecError(`${path}: ${msg}`);
}

function object(value, path, allowed) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(path, '必须是对象');
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(`${path}.${key}`, `未知字段（可用：${[...allowed].join(', ')}）`);
  }
  return value;
}

function intInRange(value, path, lo, hi) {
  if (!Number.isInteger(value) || value < lo || value > hi) {
    fail(path, `必须是 ${lo}–${hi} 的整数，收到 ${JSON.stringify(value)}`);
  }
  return value;
}

function normalizeHeaders(raw) {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('request.headers', '必须是对象');
  const out = {};
  for (const [name, value] of Object.entries(raw)) {
    if (name.trim() === '') fail('request.headers', '有空的头名');
    if (typeof value !== 'string') {
      fail(`request.headers.${name}`, `必须是字符串，收到 ${JSON.stringify(value)}`);
    }
    // 头名大小写不敏感：Authorization 与 authorization 是同一个头。
    // 归一化到小写，后面所有判定只认小写，避免同一件事写两遍。
    const key = name.toLowerCase();
    if (Object.hasOwn(out, key)) fail(`request.headers.${name}`, '与另一个头重名（大小写不同）');
    out[key] = value;
  }
  return out;
}

function normalizeBody(raw) {
  if (raw === undefined) return { kind: 'none', text: null };
  const b = object(raw, 'request.body', BODY_KEYS);
  const kind = b.kind;
  if (!BODY_KINDS.includes(kind)) {
    fail('request.body.kind', `必须是 ${BODY_KINDS.join(' / ')}，收到 ${JSON.stringify(kind)}`);
  }
  if (kind === 'none') {
    if (b.text !== undefined) fail('request.body.text', 'kind=none 时不能给 text');
    return { kind: 'none', text: null };
  }
  if (kind === 'text') {
    if (typeof b.text !== 'string') fail('request.body.text', 'kind=text 时必须给字符串 text');
    // 空体在 HTTP 层与「没有体」不可区分，而 verify 用「服务端收到的字节数」判体是否存在。
    // 允许空字符串会让这一层凭空多出一类假不一致 —— 用 kind=none 表达「没有体」。
    if (b.text === '') fail('request.body.text', '空字符串请写成 kind=none');
    return { kind: 'text', text: b.text };
  }
  // stream：体由 verify 现场造一个 ReadableStream，spec 里不能带内容
  if (b.text !== undefined) fail('request.body.text', 'kind=stream 时不能给 text（流的内容不在 spec 里）');
  return { kind: 'stream', text: null };
}

export function normalizeSpec(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SpecError('spec 必须是 JSON 对象');
  }
  for (const key of Object.keys(raw)) {
    if (!TOP_KEYS.has(key)) fail(key, `未知顶层字段（可用：${[...TOP_KEYS].join(', ')}）`);
  }

  const reqRaw = object(raw.request, 'request', REQUEST_KEYS);

  if (typeof reqRaw.method !== 'string' || !TOKEN.test(reqRaw.method)) {
    fail('request.method', `必须是 HTTP token，收到 ${JSON.stringify(reqRaw.method)}`);
  }
  const method = reqRaw.method.toUpperCase();

  if (reqRaw.url === undefined) fail('request.url', '必须给出');
  let startUrl;
  try {
    startUrl = parseAbsolute(reqRaw.url, 'request.url').href;
  } catch (err) {
    if (err instanceof UrlError) fail('request.url', err.message.replace(/^request\.url: /, ''));
    throw err;
  }

  const headers = normalizeHeaders(reqRaw.headers);
  const body = normalizeBody(reqRaw.body);

  const credentials = reqRaw.credentials ?? 'same-origin';
  if (!CREDENTIAL_MODES.includes(credentials)) {
    fail('request.credentials', `必须是 ${CREDENTIAL_MODES.join(' / ')}，收到 ${JSON.stringify(credentials)}`);
  }

  if (!Array.isArray(raw.chain) || raw.chain.length === 0) {
    fail('chain', '必须是非空数组（最后一个元素是终点响应）');
  }
  const chain = raw.chain.map((hop, i) => {
    const h = object(hop, `chain[${i}]`, HOP_KEYS);
    const status = intInRange(h.status, `chain[${i}].status`, 100, 599);
    if (h.location !== undefined && typeof h.location !== 'string') {
      fail(`chain[${i}].location`, `必须是字符串，收到 ${JSON.stringify(h.location)}`);
    }
    return { status, location: h.location ?? null };
  });

  const limitsRaw = raw.limits === undefined ? {} : object(raw.limits, 'limits', LIMIT_KEYS);
  const maxRedirects =
    limitsRaw.maxRedirects === undefined
      ? DEFAULT_MAX_REDIRECTS
      : intInRange(limitsRaw.maxRedirects, 'limits.maxRedirects', 0, 200);

  return {
    request: { method, url: startUrl, headers, body, credentials },
    chain,
    limits: { maxRedirects },
  };
}
