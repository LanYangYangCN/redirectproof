// 实测复核：把抽象链搬到本机回环上，用真实的 fetch 走一遍，逐跳比对。
//
// 为什么必须有这一层：规范推导的基准是「我以为标准怎么写的」，
// 而用户真正面对的是「他手上那个客户端怎么做的」。两个基准不一致时，
// 工具不该挑一边信 —— 那是只产绿灯的机器（铁律 14 / 92）。
//
// 做法：
//   1. 抽象 URL 里每个不同的 origin 分配一个本机回环 origin（不同端口）。
//      同源关系因此被原样保留：抽象上跨源的，本机也跨源。
//   2. 每个 origin 起一个 http 服务，按链的顺序播放响应。
//   3. 客户端就是 node 内置的 fetch —— undici 是外部事实，不是我的理解。
//   4. 服务端记录每一跳真正收到了什么（方法 / 体字节数 / Authorization / Content-Type）。
//
// 两个做不到的维度，如实标成未实测，而不是假装验过：
//   - https -> http 降级：本机没有证书，无法复现 scheme 变化；
//   - cookie 作用域：不在本项目范围（见 README 的边界表）。

import http from 'node:http';
import { originOf, pathAndQuery } from './urls.mjs';
import { ruleOf } from './rules.mjs';
import { exitCodeOf, mergeVerdict } from './verdict.mjs';

function finding(code, at, detail) {
  const rule = ruleOf(code);
  if (!rule) throw new Error(`未定义的规则码：${code}`);
  return { code, severity: rule.severity, title: rule.title, at, detail };
}

function streamBody(text) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

function listen() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

export async function verify(spec, analysis) {
  // 预测说链走不完时，绝大多数情况下实测也走不完 —— 但「走不完」的原因不同，
  // 逐一模拟循环/超预算没有意义。只有流式体这一种例外：它的死法是确定的，
  // 而且是最容易在真实环境里踩到的那一种，必须实测。
  if (analysis.terminal === 'failed' && analysis.failureCode !== 'RDP003') {
    return {
      status: 'skipped',
      reason: `预测该链无法完成（${analysis.failureCode}），不做实测`,
      hops: 0,
      divergences: [],
      threw: null,
      error: null,
    };
  }

  // 抽象 origin -> 本机 origin 的映射。顺序固定，端口由内核分配（不进输出）。
  const abstractOrigins = [];
  for (const step of analysis.steps) {
    const o = originOf(step.request.url);
    if (!abstractOrigins.includes(o)) abstractOrigins.push(o);
    if (step.target) {
      const t = originOf(step.target);
      if (!abstractOrigins.includes(t)) abstractOrigins.push(t);
    }
  }

  const servers = await Promise.all(abstractOrigins.map(() => listen()));
  const localOrigins = servers.map((s, i) => `http://127.0.0.1:${s.address().port}`);
  const indexOf = new Map(abstractOrigins.map((o, i) => [o, i]));

  const localize = (href) => {
    const idx = indexOf.get(originOf(href));
    return `${localOrigins[idx]}${pathAndQuery(href)}`;
  };

  // 按链的顺序给每个 origin 排响应。用的是 step.target（解析后的绝对地址），
  // 不是 step.next（变换后的请求）—— 后者在流式体那一跳是 null。
  const plans = abstractOrigins.map(() => []);
  for (const step of analysis.steps) {
    const oi = indexOf.get(originOf(step.request.url));
    plans[oi].push({
      status: step.status,
      location: step.target ? localize(step.target) : null,
    });
  }

  const counters = abstractOrigins.map(() => 0);
  const observations = [];

  servers.forEach((server, originIndex) => {
    server.on('request', async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      observations.push({
        hop: observations.length,
        originIndex,
        method: req.method,
        hasBody: Buffer.concat(chunks).length > 0,
        authorization: typeof req.headers.authorization === 'string',
        contentType: typeof req.headers['content-type'] === 'string',
      });
      const entry = plans[originIndex][counters[originIndex]];
      counters[originIndex] += 1;
      if (!entry) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('redirectproof: plan exhausted');
        return;
      }
      const headers = entry.location ? { location: entry.location } : {};
      res.writeHead(entry.status, headers);
      res.end();
    });
  });

  const init = {
    method: spec.request.method,
    redirect: 'follow',
    headers: { ...spec.request.headers },
    signal: AbortSignal.timeout(15000),
  };
  if (spec.request.body.kind === 'text') init.body = spec.request.body.text;
  if (spec.request.body.kind === 'stream') {
    init.body = streamBody('redirectproof-stream-body');
    init.duplex = 'half';
  }

  let threw = false;
  let error = null;
  try {
    await fetch(`${localOrigins[indexOf.get(originOf(spec.request.url))]}${pathAndQuery(spec.request.url)}`, init);
  } catch (err) {
    threw = true;
    error = String(err && err.message ? err.message : err);
  } finally {
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  }

  const expected = analysis.steps.map((s) => ({
    method: s.request.method,
    hasBody: s.request.hasBody,
    authorization: s.request.auth,
    contentType: s.request.contentType,
  }));
  const expectedFailure = analysis.failureCode === 'RDP003';
  const divergences = [];

  if (expectedFailure !== threw) {
    divergences.push({
      hop: null,
      field: 'failure',
      expected: expectedFailure ? '应当失败' : '应当走完',
      observed: threw ? '失败' : '走完',
    });
  }
  if (observations.length !== expected.length) {
    divergences.push({
      hop: null,
      field: 'hopCount',
      expected: expected.length,
      observed: observations.length,
    });
  }
  const shared = Math.min(observations.length, expected.length);
  for (let i = 0; i < shared; i += 1) {
    const obs = observations[i];
    const exp = expected[i];
    if (obs.method !== exp.method) {
      divergences.push({ hop: i, field: 'method', expected: exp.method, observed: obs.method });
    }
    if (obs.hasBody !== exp.hasBody) {
      divergences.push({ hop: i, field: 'body', expected: exp.hasBody, observed: obs.hasBody });
    }
    if (obs.authorization !== exp.authorization) {
      divergences.push({
        hop: i,
        field: 'authorization',
        expected: exp.authorization,
        observed: obs.authorization,
      });
    }
    // 只判「该在的时候在不在」：fetch 会给字符串体自动补 Content-Type，
    // 那是加了一个头，不是丢了凭证 —— 报出来只会变成噪音。
    if (exp.contentType && obs.contentType !== exp.contentType) {
      divergences.push({ hop: i, field: 'contentType', expected: true, observed: obs.contentType });
    }
  }

  return {
    status: divergences.length === 0 ? 'verified' : 'diverged',
    reason: null,
    hops: observations.length,
    divergences,
    threw,
    error,
  };
}

// 把实测结果并回分析结论。不一致时不是「判红」，是**降级成无法判定**：
// 两个基准打架时，「不安全」这个结论本身不值得信。
export function applyVerify(analysis, result) {
  if (result.status !== 'diverged') return analysis;
  const detail = result.divergences
    .map((d) => (d.hop === null ? `${d.field}：预测${d.expected}，实测${d.observed}` : `第 ${d.hop} 跳 ${d.field}：预测${d.expected}，实测${d.observed}`))
    .join('；');
  const findings = [...analysis.findings, finding('RDP011', null, detail)];
  const verdict = mergeVerdict(findings);
  return { ...analysis, findings, verdict, exitCode: exitCodeOf(verdict) };
}
