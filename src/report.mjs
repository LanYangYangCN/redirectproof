// 文本渲染。所有列宽按显示宽度对齐，不用 String.length。
//
// 渲染层与判定层的契约由 test/report.test.mjs 的断言锁住：
// 生产者改了键名、渲染分支不再执行，都会在那里变红（铁律 84）。

import { RULES, LAYERS } from './rules.mjs';
import { UNVERIFIABLE_DIMENSIONS, VERDICT_LABEL } from './verdict.mjs';
import { columnWidths, row, truncate } from './text.mjs';

const TARGET_WIDTH = 52;

function stateCell(before, after) {
  if (before === after) return before ? '有' : '无';
  return `${before ? '有' : '无'}→${after ? '有' : '无'}`;
}

export function stepRows(analysis) {
  const rows = [['#', '状态', '方法', '体', '凭证', '跨源', '目标']];
  for (const step of analysis.steps) {
    const req = step.request;
    const next = step.next;
    rows.push([
      String(step.index),
      String(step.status),
      next && next.method !== req.method ? `${req.method}→${next.method}` : req.method,
      next ? stateCell(req.hasBody, next.hasBody) : req.hasBody ? '有' : '无',
      next ? stateCell(req.auth, next.auth) : req.auth ? '有' : '无',
      step.crossOrigin ? '是' : '—',
      step.target ? truncate(step.target, TARGET_WIDTH) : '（终点）',
    ]);
  }
  return rows;
}

function renderTable(rows) {
  const widths = columnWidths(rows);
  // 最后一列不补空格：行尾空白会让逐字节比对变脆。
  return rows.map((cells) => row(cells, widths)).join('\n');
}

export function renderCheck(analysis, spec, { title = 'check' } = {}) {
  const s = analysis.summary;
  const out = [];
  out.push(`redirectproof  ${title}`);
  out.push('');
  out.push(`起点  ${s.startMethod} ${s.startUrl}`);
  out.push(`链    ${s.hops} 跳 / 跟随 ${s.redirects} 次重定向（上限 ${s.maxRedirects}）`);
  out.push(`终点  ${s.finalMethod} ${s.finalUrl}`);
  out.push('');
  out.push(renderTable(stepRows(analysis)));
  out.push('');

  if (analysis.findings.length === 0) {
    out.push('发现  0 条 —— 方法、体、凭证在终点与起点等价');
  } else {
    out.push(`发现  ${analysis.findings.length} 条`);
    const rows = [['级别', '编号', '标题', '细节']];
    for (const f of analysis.findings) {
      rows.push([f.severity, f.code, f.title, truncate(f.detail, 64)]);
    }
    const widths = columnWidths(rows);
    for (const r of rows.slice(1)) {
      out.push(`  ${row(r, widths)}`);
    }
  }
  out.push('');
  out.push(`结论  ${VERDICT_LABEL[analysis.verdict]}（${analysis.verdict}）`);
  return out.join('\n');
}

export function renderVerify(result) {
  const out = ['', '实测复核'];
  if (result.status === 'skipped') {
    out.push(`  跳过    ${result.reason}`);
    return out.join('\n');
  }
  const label = result.status === 'verified' ? '一致' : '不一致';
  out.push(`  状态    ${label}（${result.hops} 次请求）`);
  if (result.threw) out.push(`  客户端  fetch 抛出 ${result.error}`);
  for (const d of result.divergences) {
    const where = d.hop === null ? d.field : `第 ${d.hop} 跳 ${d.field}`;
    out.push(`  差异    ${where}：预测 ${d.expected}，实测 ${d.observed}`);
  }
  out.push('  未实测  ' + UNVERIFIABLE_DIMENSIONS[0]);
  out.push('          ' + UNVERIFIABLE_DIMENSIONS[1]);
  return out.join('\n');
}

export function renderRules() {
  const out = ['redirectproof  规则表', ''];
  const rows = [['层', '编号', '级别', '标题', '触发条件']];
  for (const rule of RULES) {
    const layer = LAYERS.find((l) => l.id === rule.layer);
    rows.push([layer.name, rule.code, rule.severity, rule.title, truncate(rule.when, 58)]);
  }
  const widths = columnWidths(rows);
  out.push(row(rows[0], widths));
  out.push('-'.repeat(widths.reduce((a, b) => a + b + 2, 0) - 2));
  for (const r of rows.slice(1)) out.push(row(r, widths));
  out.push('');
  out.push(`${RULES.length} 条规则 / ${LAYERS.length} 层 / 每条都有可执行见证（npm run sync 会逐条实跑）`);
  return out.join('\n');
}

// 稳定的 JSON：键序由这里决定，不依赖对象插入顺序的偶然性。
export function toJson(analysis, spec, verifyResult) {
  return {
    tool: 'redirectproof',
    verdict: analysis.verdict,
    exitCode: analysis.exitCode,
    terminal: analysis.terminal,
    failureCode: analysis.failureCode,
    summary: analysis.summary,
    steps: analysis.steps.map((s) => ({
      hop: s.index,
      request: {
        url: s.request.url,
        method: s.request.method,
        hasBody: s.request.hasBody,
        authorization: s.request.auth,
        contentType: s.request.contentType,
      },
      status: s.status,
      location: s.location,
      crossOrigin: s.crossOrigin,
      transforms: s.transforms,
      next: s.next
        ? {
            url: s.next.url,
            method: s.next.method,
            hasBody: s.next.hasBody,
            authorization: s.next.auth,
            contentType: s.next.contentType,
          }
        : null,
    })),
    findings: analysis.findings.map((f) => ({
      code: f.code,
      severity: f.severity,
      title: f.title,
      hop: f.at,
      detail: f.detail,
    })),
    verify: verifyResult
      ? {
          status: verifyResult.status,
          reason: verifyResult.reason,
          hops: verifyResult.hops,
          threw: verifyResult.threw,
          error: verifyResult.error,
          divergences: verifyResult.divergences,
          unverified: UNVERIFIABLE_DIMENSIONS,
        }
      : null,
  };
}

// 退出码行由 CLI 层统一追加到**最后一行**，不由各报告体自己拼。
// 理由：verify 的报告体有两段（推导 + 实测复核），如果退出码由 renderCheck 打，
// 它就会夹在中间，屏幕最后一行变成「未实测 cookie-scope」—— 而屏幕上说的
// 退出码必须与进程真正返回的那个一致、并且找得到（否则用户只能靠 $? 猜）。
export function renderExit(analysis) {
  return `退出码 ${analysis.exitCode}`;
}
