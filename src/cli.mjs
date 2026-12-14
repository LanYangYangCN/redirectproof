// CLI。退出码 0 保真 / 1 有问题 / 2 用法错误 / 3 无法判定。
//
// 全程不用 process.exit()：管道场景下它会丢掉尚未 flush 的 stdout
// （`redirectproof check x.json | head -1` 会看到空输出）。只用 process.exitCode。

import { readFileSync } from 'node:fs';
import { normalizeSpec, SpecError } from './spec.mjs';
import { analyze } from './model.mjs';
import { verify, applyVerify } from './verify.mjs';
import { renderCheck, renderExit, renderRules, renderVerify, toJson } from './report.mjs';
import { EXIT_CODES } from './verdict.mjs';
import { RULES } from './rules.mjs';

export const VERSION = '0.1.0';

export const USAGE = `redirectproof ${VERSION} —— 重定向链对请求做了什么

用法
  redirectproof check  <spec.json> [--json]   推导每一跳后方法/体/凭证的状态
  redirectproof verify <spec.json> [--json]   在本机回环上真跑一遍，逐跳比对推导
  redirectproof show   <spec.json>            打印归一化后的 spec（含默认值）
  redirectproof rules                         规则表
  redirectproof version                       版本号

退出码
  0  保真（faithful）
  1  已降级 / 不安全 / 链断开
  2  用法错误或 spec 不合法
  3  无法判定（状态码不可判定，或预测与实测不一致）

边界
  不判 cookie 作用域（见 cookiejarproof）；https->http 降级只推导、不实测。`;

const COMMANDS = new Set(['check', 'verify', 'show', 'rules', 'version']);

class UsageError extends Error {}

function parseArgs(argv) {
  const opts = { json: false, help: false, command: null, file: null };
  const positional = [];
  for (const arg of argv) {
    if (arg === '--json') opts.json = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--version') opts.version = true;
    else if (arg.startsWith('-')) throw new UsageError(`未知选项：${arg}`);
    else positional.push(arg);
  }
  opts.command = positional[0] ?? null;
  opts.file = positional[1] ?? null;
  if (positional.length > 2) throw new UsageError(`多余的位置参数：${positional.slice(2).join(' ')}`);
  return opts;
}

function readSpec(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new UsageError(`读不到文件：${file}（${err.code ?? err.message}）`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new UsageError(`${file} 不是合法 JSON：${err.message}`);
  }
  try {
    return normalizeSpec(raw);
  } catch (err) {
    if (err instanceof SpecError) throw new UsageError(`${file} 的 spec 不合法 —— ${err.message}`);
    throw err;
  }
}

export async function main(argv, io = { out: (s) => process.stdout.write(`${s}\n`), err: (s) => process.stderr.write(`${s}\n`) }) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    io.err(`redirectproof: ${err.message}`);
    io.err(USAGE);
    return EXIT_CODES.usage;
  }

  if (opts.version || opts.command === 'version') {
    io.out(VERSION);
    return 0;
  }
  if (opts.help || opts.command === null) {
    io.out(USAGE);
    return opts.help ? 0 : EXIT_CODES.usage;
  }
  if (!COMMANDS.has(opts.command)) {
    io.err(`redirectproof: 未知子命令 ${opts.command}`);
    io.err(USAGE);
    return EXIT_CODES.usage;
  }

  if (opts.command === 'rules') {
    io.out(opts.json ? JSON.stringify({ rules: buildRuleJson() }, null, 2) : renderRules());
    return 0;
  }

  if (opts.file === null) {
    io.err(`redirectproof: ${opts.command} 需要一个 spec 文件`);
    io.err(USAGE);
    return EXIT_CODES.usage;
  }

  let spec;
  try {
    spec = readSpec(opts.file);
  } catch (err) {
    if (err instanceof UsageError) {
      io.err(`redirectproof: ${err.message}`);
      return EXIT_CODES.usage;
    }
    throw err;
  }

  if (opts.command === 'show') {
    io.out(JSON.stringify(spec, null, 2));
    return 0;
  }

  const analysis = analyze(spec);

  if (opts.command === 'check') {
    if (opts.json) io.out(JSON.stringify(toJson(analysis, spec, null), null, 2));
    else io.out(`${renderCheck(analysis, spec, { title: `check  ${opts.file}` })}\n${renderExit(analysis)}`);
    return analysis.exitCode;
  }

  // verify
  const result = await verify(spec, analysis);
  const final = applyVerify(analysis, result);
  if (opts.json) {
    io.out(JSON.stringify(toJson(final, spec, result), null, 2));
  } else {
    const parts = [renderCheck(final, spec, { title: `verify  ${opts.file}` }), renderVerify(result)];
    if (final !== analysis) parts.push('', '预测与实测不一致 —— 结论降级为无法判定');
    parts.push(renderExit(final));
    io.out(parts.join('\n'));
  }
  return final.exitCode;
}

function buildRuleJson() {
  return RULES.map((r) => ({
    code: r.code,
    layer: r.layer,
    severity: r.severity,
    title: r.title,
    when: r.when,
    consequence: r.consequence,
    witness: r.witness,
  }));
}
