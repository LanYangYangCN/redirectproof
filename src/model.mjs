// 逐跳推导：这条链对请求做了什么。
//
// 顺序就是因果顺序（铁律 20：第一个问题的位置就是归因）：
//   能不能判定 -> 有没有 Location -> 能不能解析 -> 能不能发出去
//   -> 会不会绕圈 -> 预算够不够 -> 这一跳把请求改成了什么
//
// 「能不能发出去」排在「绕圈」前面是有意的：流式体在第一次重定向就死了，
// 它根本走不到循环那一步。顺序反了会把死因报成「循环」。

import { isReplayableBody, isRedirectStatus, methodChanges, transformMethod } from './methods.mjs';
import { hasUserinfo, isPlaintext, originOf, resolveLocation, withoutFragment } from './urls.mjs';
import { ruleOf } from './rules.mjs';
import { exitCodeOf, mergeVerdict } from './verdict.mjs';

function finding(code, at, detail) {
  const rule = ruleOf(code);
  if (!rule) throw new Error(`未定义的规则码：${code}`);
  return { code, severity: rule.severity, title: rule.title, at, detail };
}

function bodySize(body) {
  if (body.kind === 'none') return 0;
  if (body.kind === 'text') return Buffer.byteLength(body.text, 'utf8');
  return null;
}

export function analyze(spec) {
  const { request, chain, limits } = spec;
  const findings = [];
  const steps = [];

  const startBody = request.body;
  let current = {
    url: request.url,
    method: request.method,
    hasBody: startBody.kind !== 'none',
    auth: Object.hasOwn(request.headers, 'authorization'),
    contentType: Object.hasOwn(request.headers, 'content-type'),
  };

  const visited = new Map([[withoutFragment(current.url), 0]]);
  let redirectsFollowed = 0;
  let terminal = 'completed';
  let failureCode = null;
  let crossOriginHops = 0;

  for (let i = 0; i < chain.length; i += 1) {
    const hop = chain[i];
    const step = {
      index: i,
      request: { ...current },
      status: hop.status,
      location: hop.location,
      target: null,
      crossOrigin: false,
      transforms: [],
      next: null,
    };
    steps.push(step);

    const isLast = i === chain.length - 1;
    if (isLast) break;

    // 1. 状态码必须能判定成一次重定向。
    if (!isRedirectStatus(hop.status)) {
      findings.push(finding('RDP010', i, `状态码 ${hop.status} 后面还有 ${chain.length - i - 1} 跳`));
      terminal = 'failed';
      failureCode = 'RDP010';
      break;
    }

    // 2. Location 必须存在且可用。
    if (hop.location === null) {
      findings.push(finding('RDP009', i, `${hop.status} 没有 Location`));
      terminal = 'failed';
      failureCode = 'RDP009';
      break;
    }
    const resolved = resolveLocation(current.url, hop.location);
    if (!resolved.ok) {
      const why =
        resolved.reason === 'scheme'
          ? `Location 的 scheme 是 ${resolved.scheme}，只支持 http/https`
          : resolved.reason === 'empty'
            ? 'Location 是空字符串'
            : 'Location 不是合法 URL';
      findings.push(finding('RDP009', i, `${hop.status} 的 Location 不可用：${why}`));
      terminal = 'failed';
      failureCode = 'RDP009';
      break;
    }
    const target = resolved.href;
    // 记下解析结果：即使这一跳走不下去（体不可重放），verify 也要用它构造 Location。
    step.target = target;

    // 3. userinfo：cors 模式下整条链直接拒绝，报的还不是这件事。
    if (hasUserinfo(target)) {
      findings.push(finding('RDP006', i, `Location 含 userinfo：${hop.location}`));
      terminal = 'failed';
      failureCode = 'RDP006';
      break;
    }

    // 4. 体能不能再发一次。流式体在第一次重定向就死了。
    if (current.hasBody && !isReplayableBody(startBody.kind)) {
      findings.push(finding('RDP003', i, `体是 ${startBody.kind}，第 2 跳前已被读完`));
      terminal = 'failed';
      failureCode = 'RDP003';
      break;
    }

    // 5. 循环。
    const key = withoutFragment(target);
    if (visited.has(key)) {
      findings.push(finding('RDP007', i, `目标与第 ${visited.get(key)} 跳相同：${target}`));
      terminal = 'failed';
      failureCode = 'RDP007';
      break;
    }
    visited.set(key, i + 1);

    // 6. 预算。先判再加：summary.redirects 必须是「真的跟随了几次」，
    //    写成先加后判会让超预算的那一次也被算进已跟随次数（20 变 21）。
    if (redirectsFollowed + 1 > limits.maxRedirects) {
      findings.push(
        finding('RDP008', i, `已跟随 ${limits.maxRedirects} 次，第 ${redirectsFollowed + 1} 次超出上限`),
      );
      terminal = 'failed';
      failureCode = 'RDP008';
      break;
    }
    redirectsFollowed += 1;

    // 7. 这一跳把请求改成了什么。
    const nextMethod = transformMethod(hop.status, current.method);
    const changed = methodChanges(hop.status, current.method);
    const crossOrigin = originOf(target) !== originOf(current.url);
    if (crossOrigin) crossOriginHops += 1;
    step.crossOrigin = crossOrigin;

    if (changed) {
      step.transforms.push(`method:${current.method}->${nextMethod}`);
      findings.push(finding('RDP001', i, `${hop.status}：${current.method} -> ${nextMethod}`));
    }
    if (changed && current.hasBody) {
      step.transforms.push('body:dropped');
      const size = bodySize(startBody);
      findings.push(finding('RDP002', i, size === null ? '原体是流式' : `原本 ${size} 字节`));
    }
    if (crossOrigin && current.auth) {
      step.transforms.push('authorization:stripped');
      findings.push(finding('RDP004', i, `${originOf(current.url)} -> ${originOf(target)}`));
    }
    if (!isPlaintext(current.url) && isPlaintext(target) && (current.auth || request.credentials === 'include')) {
      findings.push(
        finding('RDP005', i, current.auth ? 'https -> http，且请求带 Authorization' : 'https -> http，且 credentials=include'),
      );
    }
    // 体被置空时，体头也被删（methods.mjs 的 BODY_HEADER_NAMES）。
    // 这里只跟踪 Content-Type 一个：它是唯一会让服务端「按错误格式解析空体」的那个。
    if (changed && current.contentType) step.transforms.push('header:content-type');

    const next = {
      url: target,
      method: nextMethod,
      hasBody: changed ? false : current.hasBody,
      auth: crossOrigin ? false : current.auth,
      contentType: changed ? false : current.contentType,
    };
    step.next = next;
    current = next;
  }

  const last = steps[steps.length - 1];
  const verdict = mergeVerdict(findings);
  return {
    verdict,
    exitCode: exitCodeOf(verdict),
    terminal,
    failureCode,
    steps,
    findings,
    summary: {
      startUrl: request.url,
      startMethod: request.method,
      hops: steps.length,
      redirects: redirectsFollowed,
      maxRedirects: limits.maxRedirects,
      crossOriginHops,
      finalUrl: last.next ? last.next.url : last.request.url,
      finalMethod: last.next ? last.next.method : last.request.method,
      finalHasBody: last.next ? last.next.hasBody : last.request.hasBody,
      finalAuth: last.next ? last.next.auth : last.request.auth,
    },
  };
}
