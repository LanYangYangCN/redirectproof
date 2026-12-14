#!/usr/bin/env node
// 规则表 ↔ 发射点 ↔ 见证 的双向对账。
//
// 一条「声明了但永远不会触发」的规则比没有规则更糟：读者会以为它在守着什么。
// 所以这里不查文档，只查可执行的事实。

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { RULES, LAYERS, ruleOf } from '../src/rules.mjs';
import { ABSTAIN_CODES, EXIT_CODES, VERDICT_LABEL } from '../src/verdict.mjs';
import { displayWidth } from '../src/text.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const BIN = join(ROOT, 'bin/redirectproof.mjs');
const checks = [];

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function check(name, fn) {
  try {
    const detail = await fn();
    checks.push({ name, ok: true, detail: detail ?? '' });
  } catch (err) {
    checks.push({ name, ok: false, detail: err.message });
  }
}

const allSrcFiles = readdirSync(SRC).filter((f) => f.endsWith('.mjs'));
const srcFiles = allSrcFiles.filter((f) => f !== 'index.mjs');
const srcText = new Map(allSrcFiles.map((f) => [f, readFileSync(join(SRC, f), 'utf8')]));
// 发射点只在「不是规则表本身」的文件里找：rules.mjs 里每条规则都有 code。
const emitText = [...srcText.entries()]
  .filter(([f]) => f !== 'rules.mjs')
  .map(([, t]) => t)
  .join('\n');

await check('规则编号唯一且严格升序', () => {
  const codes = RULES.map((r) => r.code);
  assert(new Set(codes).size === codes.length, '有重复编号');
  assert(/^RDP\d{3}$/.test(codes[0]), `编号格式不对：${codes[0]}`);
  for (let i = 1; i < codes.length; i += 1) {
    assert(codes[i] > codes[i - 1], `不是升序：${codes[i - 1]} 之后是 ${codes[i]}`);
  }
  return `${RULES.length} 条`;
});

await check('编号按分组连续', () => {
  const nums = RULES.map((r) => Number(r.code.slice(3)));
  const stray = nums.filter((n) => !LAYERS.some((l) => n >= l.from && n <= l.to));
  assert(stray.length === 0, `编号落在分组之外：${stray.join(',')}`);
  for (const layer of LAYERS) {
    const mine = nums.filter((n) => n >= layer.from && n <= layer.to).sort((a, b) => a - b);
    assert(mine.length > 0, `${layer.name}（${layer.from}–${layer.to}）一条规则都没有`);
    mine.forEach((n, i) => assert(n === layer.from + i, `${layer.name} 编号不连续：${n} 之前缺一条`));
  }
  return LAYERS.map((l) => `${l.name} ${nums.filter((n) => n >= l.from && n <= l.to).length}`).join(' · ');
});

await check('每条规则在 src/ 里有发射点', () => {
  const missing = RULES.filter((r) => !emitText.includes(`'${r.code}'`)).map((r) => r.code);
  assert(missing.length === 0, `没有发射点：${missing.join(',')}`);
  return `${RULES.length}/${RULES.length}`;
});

await check('src/ 里没有规则表之外的编号', () => {
  const known = new Set(RULES.map((r) => r.code));
  const found = new Set(emitText.match(/RDP\d{3}/g) ?? []);
  const ghosts = [...found].filter((c) => !known.has(c));
  assert(ghosts.length === 0, `幽灵编号：${ghosts.join(',')}`);
  return `${found.size} 个编号全部有定义`;
});

await check('每条规则的级别与文案都齐全', () => {
  for (const r of RULES) {
    assert(Object.hasOwn(VERDICT_LABEL, r.severity) || r.severity === 'error', `${r.code} 级别 ${r.severity} 没有标签`);
    assert(['error', 'warn', 'info', 'unknown'].includes(r.severity), `${r.code} 级别不在四档里`);
    assert(r.title.trim() !== '', `${r.code} 标题为空`);
    assert(r.when.trim() !== '', `${r.code} 缺少 when`);
    assert(r.consequence.trim() !== '', `${r.code} 缺少 consequence`);
    assert(LAYERS.some((l) => l.id === r.layer), `${r.code} 的层 ${r.layer} 不在层表里`);
  }
  const titles = RULES.map((r) => r.title);
  assert(new Set(titles).size === titles.length, '有重复标题');
  return `${RULES.length} 条 / ${new Set(RULES.map((r) => r.layer)).size} 层`;
});

await check('弃权码集合与规则表的 severity=unknown 是同一个集合', () => {
  const fromRules = RULES.filter((r) => r.severity === 'unknown').map((r) => r.code).sort();
  const fromVerdict = [...ABSTAIN_CODES].sort();
  assert(
    fromRules.join(',') === fromVerdict.join(','),
    `规则表说 [${fromRules.join(',')}]，verdict.mjs 说 [${fromVerdict.join(',')}]`,
  );
  return `${fromRules.length} 个弃权码`;
});

await check('五个结论四个退出码，弃权只可能是 3', () => {
  assert(EXIT_CODES.faithful === 0, `faithful 退出码是 ${EXIT_CODES.faithful}`);
  assert(EXIT_CODES.degraded === 1 && EXIT_CODES.unsafe === 1 && EXIT_CODES.broken === 1, '三种问题必须是 1');
  assert(EXIT_CODES.unknown === 3, `弃权退出码是 ${EXIT_CODES.unknown}`);
  assert(EXIT_CODES.usage === 2, '用法错误必须是 2');
  assert(Object.keys(VERDICT_LABEL).length === 5, '结论只能是五个值');
  return Object.entries(EXIT_CODES).map(([k, v]) => `${k}=${v}`).join(' ');
});

const fixtureRules = RULES.filter((r) => r.witness.kind === 'fixture');

await check('夹具见证文件都存在', () => {
  const missing = fixtureRules.filter((r) => !existsSync(join(ROOT, r.witness.file))).map((r) => r.witness.file);
  assert(missing.length === 0, `缺文件：${missing.join(', ')}`);
  return `${fixtureRules.length} 条规则 / ${new Set(fixtureRules.map((r) => r.witness.file)).size} 个夹具`;
});

await check('每条夹具见证都真的让对应规则触发', () => {
  const bad = [];
  const cache = new Map();
  for (const r of fixtureRules) {
    let parsed = cache.get(r.witness.file);
    if (!parsed) {
      const p = spawnSync(process.execPath, [BIN, 'check', join(ROOT, r.witness.file), '--json'], { encoding: 'utf8' });
      try {
        parsed = JSON.parse(p.stdout);
      } catch {
        bad.push(`${r.code}: 输出不是 JSON（${(p.stderr || p.stdout).trim().slice(0, 60)}）`);
        continue;
      }
      cache.set(r.witness.file, parsed);
    }
    const codes = new Set(parsed.findings.map((f) => f.code));
    if (!codes.has(r.code)) bad.push(`${r.code}: 夹具没触发它，实际 [${[...codes].join(',')}]`);
  }
  assert(bad.length === 0, bad.join('；'));
  return `${fixtureRules.length}/${fixtureRules.length}`;
});

await check('变异见证在 scripts/mutate.mjs 里存在', () => {
  const mutations = RULES.filter((r) => r.witness.kind === 'mutation');
  const mutatePath = join(ROOT, 'scripts/mutate.mjs');
  assert(existsSync(mutatePath), 'scripts/mutate.mjs 不存在');
  const mutate = readFileSync(mutatePath, 'utf8');
  for (const m of mutations) {
    assert(mutate.includes(`id: '${m.witness.id}'`), `${m.code} 的变异 ${m.witness.id} 不在 mutate.mjs 里`);
  }
  return `${mutations.length} 条只靠变异触发（${mutations.map((m) => m.witness.id).join(',')}）`;
});

await check('rules 命令输出覆盖每一条规则', () => {
  const p = spawnSync(process.execPath, [BIN, 'rules'], { encoding: 'utf8' });
  assert(p.status === 0, `rules 退出码 ${p.status}（应该是 0，它不读 spec 也不判问题）`);
  for (const r of RULES) assert(p.stdout.includes(r.code), `输出里没有 ${r.code}`);
  const rows = p.stdout.split('\n').filter((l) => /^[^ ]/.test(l) && /RDP\d{3}/.test(l));
  assert(rows.length === RULES.length, `打印了 ${rows.length} 行，规则表有 ${RULES.length} 条`);
  return `${rows.length} 行`;
});

await check('index.mjs 的每个名字都能从对应模块导入', async () => {
  const index = srcText.get('index.mjs');
  const re = /export \{([^}]+)\} from '\.\/([^']+)';/g;
  const declared = [];
  let m;
  while ((m = re.exec(index)) !== null) {
    const names = m[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const [local, alias] = s.split(/\s+as\s+/);
        return { local: local.trim(), exported: (alias ?? local).trim() };
      });
    for (const n of names) declared.push({ name: n.local, exported: n.exported, file: m[2] });
  }
  assert(declared.length > 0, 'index.mjs 里没有 export 行');
  const modules = new Map();
  for (const { file } of declared) {
    if (modules.has(file)) continue;
    modules.set(file, await import(pathToFileURL(join(SRC, file)).href));
  }
  const missing = declared.filter(({ name, file }) => !(name in modules.get(file)));
  assert(missing.length === 0, `模块里没有这些名字：${missing.map((x) => `${x.file}#${x.name}`).join(', ')}`);
  return `${declared.length} 个名字 / ${modules.size} 个模块`;
});

await check('src/ 下每个模块都被 index.mjs 引用', () => {
  const index = srcText.get('index.mjs');
  const orphans = srcFiles.filter((f) => !index.includes(`'./${f}'`));
  assert(orphans.length === 0, `没有进 index.mjs：${orphans.join(', ')}`);
  return `${srcFiles.length} 个模块`;
});

await check('src/ 里的 export 都被 index.mjs 收录（双向）', () => {
  const index = srcText.get('index.mjs');
  const orphans = [];
  for (const [file, text] of srcText) {
    if (file === 'index.mjs') continue;
    for (const m of text.matchAll(/^export (?:async )?function (\w+)/gm)) {
      if (!index.includes(m[1])) orphans.push(`${file}#${m[1]}`);
    }
    for (const m of text.matchAll(/^export const (\w+)/gm)) {
      if (!index.includes(m[1])) orphans.push(`${file}#${m[1]}`);
    }
    for (const m of text.matchAll(/^export class (\w+)/gm)) {
      if (!index.includes(m[1])) orphans.push(`${file}#${m[1]}`);
    }
  }
  assert(orphans.length === 0, `模块导出但 index 没收录：${orphans.join(', ')}`);
  return '无孤儿导出';
});

// 分层是 ARCHITECTURE.md 里那张表的唯一事实来源。
// 写成可执行断言，而不是靠读者相信文档：文档不能自己证明自己。
const LAYER_OF = {
  'text.mjs': 0,
  'urls.mjs': 0,
  'methods.mjs': 0,
  'rules.mjs': 0,
  'verdict.mjs': 0,
  'spec.mjs': 1,
  'model.mjs': 1,
  'verify.mjs': 2,
  'report.mjs': 3,
  'cli.mjs': 4,
  'index.mjs': 5,
};

await check('依赖只从上层指向下层，没有反向与同层', () => {
  const unknown = allSrcFiles.filter((f) => !(f in LAYER_OF));
  assert(unknown.length === 0, `新模块没登记层级：${unknown.join(', ')}`);
  const ghosts = Object.keys(LAYER_OF).filter((f) => !allSrcFiles.includes(f));
  assert(ghosts.length === 0, `层级表里有已删除的模块：${ghosts.join(', ')}`);

  const bad = [];
  for (const [file, text] of srcText) {
    for (const m of text.matchAll(/from '\.\/([^']+)'/g)) {
      const target = m[1];
      if (!(target in LAYER_OF)) {
        bad.push(`${file} → ${target}（目标不在 src/）`);
        continue;
      }
      if (LAYER_OF[target] >= LAYER_OF[file]) {
        bad.push(`${file}(L${LAYER_OF[file]}) → ${target}(L${LAYER_OF[target]})`);
      }
    }
  }
  assert(bad.length === 0, `层级倒挂：${bad.join('；')}`);
  const deepest = Math.max(...Object.values(LAYER_OF));
  return `${Object.keys(LAYER_OF).length} 个模块 / ${deepest + 1} 层`;
});

await check('ruleOf 对每条规则都返回它自己', () => {
  const bad = RULES.filter((r) => ruleOf(r.code)?.code !== r.code).map((r) => r.code);
  assert(bad.length === 0, `查表结果不一致：${bad.join(',')}`);
  assert(ruleOf('RDP999') === null, '未知编号应该返回 null');
  return `${RULES.length} 条一致`;
});

// 用例数是「数出来」的数字，而「数出来」有多个口径：文档里手写的、源码里静态的、
// 测试运行器实际跑的。家族里真翻过车：静态数 199、实跑 398，两个都「对」，
// 错在拿静态口径去核文档 —— 单向核对拦不住口径分叉。所以这里三向都要对上。
await check('用例数三向一致：文档 = 静态 test( = 实跑 # tests', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const m = readme.match(/npm test\s+#\s*(\d+) 个用例 \/ (\d+) 个文件/);
  assert(m, 'README 里找不到「npm test # N 个用例 / M 个文件」这一行');
  const [, docCount, docFiles] = m;

  const testFiles = readdirSync(join(ROOT, 'test')).filter((f) => f.endsWith('.test.mjs')).sort();
  const staticCount = testFiles.reduce(
    (a, f) => a + (readFileSync(join(ROOT, 'test', f), 'utf8').match(/^test\(/gm) ?? []).length,
    0,
  );

  // 不清 NODE_TEST_CONTEXT，spawn 出去的运行器会以为自己已在测试上下文里，静默返回 0。
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const p = spawnSync(process.execPath, ['--test', ...testFiles.map((f) => join('test', f))], {
    cwd: ROOT,
    encoding: 'utf8',
    env,
  });
  const actual = Number((p.stdout.match(/^# tests (\d+)$/m) ?? [])[1]);
  assert(Number.isFinite(actual) && actual > 0, `实跑拿不到 # tests：${(p.stderr ?? '').split('\n')[0]}`);

  assert(String(docFiles) === String(testFiles.length), `文档说 ${docFiles} 个测试文件，实际 ${testFiles.length} 个`);
  assert(Number(docCount) === staticCount, `文档 ${docCount} ≠ 静态 test( ${staticCount}`);
  assert(staticCount === actual, `静态 test( ${staticCount} ≠ 实跑 # tests ${actual}`);
  return `文档 ${docCount} = 静态 ${staticCount} = 实跑 ${actual}（${testFiles.length} 个文件）`;
});

let width = 0;
for (const c of checks) width = Math.max(width, displayWidth(c.name));
const pad = (s) => s + ' '.repeat(Math.max(0, width - displayWidth(s)));

console.log('规则同步对账');
console.log('-'.repeat(width + 46));
for (const c of checks) {
  console.log(`${c.ok ? 'ok  ' : 'FAIL'}  ${pad(c.name)}  ${c.detail}`);
}
const failed = checks.filter((c) => !c.ok);
console.log('');
if (failed.length === 0) {
  console.log(`${checks.length} 项对账全部通过 —— 规则表、发射点、见证三者一致，用例数三向对上`);
  console.log('退出码 0');
  process.exitCode = 0;
} else {
  console.log(`${failed.length} 项失败：`);
  for (const f of failed) console.log(`  ${f.name}: ${f.detail}`);
  console.log('退出码 1');
  process.exitCode = 1;
}
