#!/usr/bin/env node
// 变异测试：把每条核心判据改坏，测试必须变红 —— 而且必须红在预期的那一条上。
//
// 四条纪律：
//   1. 先跑基线：基线不绿直接退出，否则「每个变异都被抓住」是假的（铁律 55）；
//   2. 只改一处，改之前断言那个字符串在文件里只出现一次；
//   3. 断言失败的是**预期的那条测试**，不是「随便红了一个」（铁律 27 / 86）；
//   4. 互斥锁 + try/finally 还原 + 结束时逐字节比对快照（铁律 100）。

import { readFileSync, writeFileSync, existsSync, unlinkSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOCK = join(ROOT, '.mutate.lock');
const TEST_FILES = readdirSync(join(ROOT, 'test'))
  .filter((f) => f.endsWith('.test.mjs'))
  .sort()
  .map((f) => join('test', f));

const MUTATIONS = [
  {
    id: 'M01',
    file: 'src/methods.mjs',
    find: "if (status === 301 || status === 302) return upper === 'POST' ? 'GET' : upper;",
    replace: "if (status === 301 || status === 302) return 'GET';",
    why: '301/302 一律改 GET（把 PUT/PATCH/DELETE 也降级）',
    expect: '301/302 只把 POST 改成 GET',
  },
  {
    id: 'M02',
    file: 'src/methods.mjs',
    find: "if (status === 303) return upper === 'GET' || upper === 'HEAD' ? upper : 'GET';",
    replace: "if (status === 303) return 'GET';",
    why: '303 把 HEAD 也改成 GET',
    expect: '303 把非 GET/HEAD 都改成 GET',
  },
  {
    id: 'M03',
    file: 'src/model.mjs',
    find: 'if (current.hasBody && !isReplayableBody(startBody.kind)) {',
    replace: 'if (false) {',
    why: '不检查请求体能不能重放',
    expect: '夹具 3：流式体在第一次重定向就死',
  },
  {
    id: 'M04',
    file: 'src/model.mjs',
    find: 'if (crossOrigin && current.auth) {',
    replace: 'if (current.auth) {',
    why: '同源也报凭证被剥离',
    // 注意：不能指向「跨源但本来就没带 Authorization」——那条用例先把 Authorization 删了，
    // current.auth 为假，变异在它身上根本不触发，永远是绿的。
    // 该变异的真实后果是「同源 + 带凭证」也报 RDP004，第一个红的就是夹具 2。
    expect: '夹具 2：POST 同源 307',
  },
  {
    id: 'M05',
    file: 'src/model.mjs',
    find: 'if (visited.has(key)) {',
    replace: 'if (false) {',
    why: '不判循环',
    expect: '夹具 6：循环归因到',
  },
  {
    id: 'M06',
    file: 'src/model.mjs',
    find: 'if (redirectsFollowed + 1 > limits.maxRedirects) {',
    replace: 'if (redirectsFollowed > limits.maxRedirects) {',
    why: '预算边界差一（多放一次）',
    expect: '夹具 7：21 次重定向超预算',
  },
  {
    id: 'M07',
    file: 'src/model.mjs',
    find: 'if (!isPlaintext(current.url) && isPlaintext(target) && (current.auth || request.credentials === \'include\')) {',
    replace: 'if (false) {',
    why: '不判明文降级',
    // 不能指向「明文降级但既无凭证也无 credentials=include —— 不报 RDP005」：
    // 那条用例断言的就是「不报」，把规则整个关掉后它仍然绿。
    // 真实后果是「该报的报不出来」，指向凭证=include 的那条（不依赖 Authorization）。
    expect: '明文降级 + credentials=include',
  },
  {
    id: 'M08',
    file: 'src/model.mjs',
    find: 'const crossOrigin = originOf(target) !== originOf(current.url);',
    replace: 'const crossOrigin = false;',
    why: '不判跨源',
    expect: '夹具 1：POST 跨源 302',
  },
  {
    id: 'M09',
    file: 'src/verify.mjs',
    find: "if (result.status !== 'diverged') return analysis;",
    replace: 'if (true) return analysis;',
    why: '预测与实测不一致时不降级（RDP011 永不发射）',
    expect: '预测与实测不一致时降级成无法判定',
  },
  {
    id: 'M10',
    file: 'src/model.mjs',
    find: 'hasBody: changed ? false : current.hasBody,',
    replace: 'hasBody: current.hasBody,',
    why: '方法被改后体还留着',
    expect: '夹具 1：POST 跨源 302',
  },
  {
    id: 'M11',
    file: 'src/spec.mjs',
    find: "if (b.text === '') fail('request.body.text', '空字符串请写成 kind=none');",
    replace: "if (false) fail('request.body.text', '空字符串请写成 kind=none');",
    why: '放过空字符串体',
    expect: '空字符串体必须写成 kind=none',
  },
  {
    id: 'M12',
    file: 'src/verdict.mjs',
    find: 'const ORDER = [VERDICTS.UNKNOWN, VERDICTS.BROKEN, VERDICTS.UNSAFE, VERDICTS.DEGRADED, VERDICTS.FAITHFUL];',
    replace: 'const ORDER = [VERDICTS.BROKEN, VERDICTS.UNKNOWN, VERDICTS.UNSAFE, VERDICTS.DEGRADED, VERDICTS.FAITHFUL];',
    why: '证据层不再优先（broken 压过 unknown）',
    expect: '优先级：unknown > broken > unsafe > degraded > faithful',
  },
  {
    id: 'M13',
    file: 'src/report.mjs',
    find: "  return `${before ? '有' : '无'}→${after ? '有' : '无'}`;",
    replace: "  return after ? '有' : '无';",
    why: '表格只显示变化后的状态，丢掉了「变化」本身',
    expect: '逐跳表格的每一格都由模型直接推出',
  },
  {
    id: 'M14',
    file: 'src/model.mjs',
    find: 'if (changed && current.hasBody) {',
    replace: 'if (current.hasBody) {',
    why: '方法没变也报体被丢弃',
    expect: '302 + PUT 不改方法也不丢体',
  },
  {
    id: 'M15',
    file: 'src/cli.mjs',
    find: 'parts.push(renderExit(final));',
    replace: 'parts.unshift(renderExit(final));',
    // 退出码行跑到第一行去了：check 的输出不受影响（另一条分支），
    // 所以只有 verify 的用例会红 —— 这正是「屏幕最后一行是不是退出码」的唯一见证。
    why: 'verify 的退出码行被挪到最前面',
    expect: 'verify 三种形态的退出码',
  },
];

function runTests() {
  const env = { ...process.env };
  // 不清掉它，spawn 出去的测试运行器会以为自己在一个测试上下文里，静默返回 0。
  delete env.NODE_TEST_CONTEXT;
  const p = spawnSync(process.execPath, ['--test', ...TEST_FILES], { cwd: ROOT, encoding: 'utf8', env });
  return { code: p.status, out: `${p.stdout ?? ''}${p.stderr ?? ''}` };
}

function failingNames(out) {
  return out
    .split('\n')
    .filter((l) => /^\s*not ok \d+ - /.test(l))
    .map((l) => l.replace(/^\s*not ok \d+ - /, '').trim());
}

// ---- 互斥锁 ----
if (existsSync(LOCK)) {
  const age = Date.now() - statSync(LOCK).mtimeMs;
  if (age < 10 * 60 * 1000) {
    console.error(`另一个 mutate 正在跑（锁文件 ${Math.round(age / 1000)} 秒前创建），退出`);
    process.exit(1);
  }
  console.error('发现过期锁文件，接管');
  unlinkSync(LOCK);
}
writeFileSync(LOCK, String(process.pid));

const snapshot = new Map();
for (const m of MUTATIONS) {
  if (!snapshot.has(m.file)) snapshot.set(m.file, readFileSync(join(ROOT, m.file), 'utf8'));
}

let restored = true;
try {
  console.log('基线');
  const base = runTests();
  if (base.code !== 0) {
    console.log('  FAIL  基线不绿，先修基线再看变异（否则「全部抓住」是假的）');
    const names = failingNames(base.out);
    for (const n of names) console.log(`        红：${n}`);
    process.exitCode = 1;
    restored = false;
    throw new Error('baseline-red');
  }
  console.log(`  ok    基线 ${TEST_FILES.length} 个测试文件全绿`);
  console.log('');
  console.log('变异');

  const results = [];
  for (const m of MUTATIONS) {
    const path = join(ROOT, m.file);
    const original = snapshot.get(m.file);
    const hits = original.split(m.find).length - 1;
    if (hits !== 1) {
      results.push({ ...m, status: 'invalid', detail: `find 字符串出现 ${hits} 次（必须是 1 次）` });
      continue;
    }
    try {
      writeFileSync(path, original.replace(m.find, m.replace));
      const r = runTests();
      const names = failingNames(r.out);
      if (r.code === 0) {
        results.push({ ...m, status: 'survived', detail: '测试仍然全绿' });
      } else if (!names.some((n) => n.includes(m.expect))) {
        results.push({ ...m, status: 'wrong-red', detail: `红在别处：${names.slice(0, 3).join(' / ') || '（没有具名失败）'}` });
      } else {
        results.push({ ...m, status: 'caught', detail: names.find((n) => n.includes(m.expect)) });
      }
    } finally {
      writeFileSync(path, original);
    }
  }

  let width = 0;
  for (const r of results) width = Math.max(width, r.why.length);
  for (const r of results) {
    const tag = { caught: 'ok  ', survived: 'FAIL', 'wrong-red': 'FAIL', invalid: 'FAIL' }[r.status];
    console.log(`  ${tag}  ${r.id}  ${r.why.padEnd(width)}  ${r.status === 'caught' ? `红在「${r.detail}」` : r.detail}`);
  }

  const bad = results.filter((r) => r.status !== 'caught');
  console.log('');
  console.log(`${results.length} 个变异：${results.length - bad.length} 抓住 / ${bad.filter((r) => r.status === 'survived').length} 存活 / ${bad.filter((r) => r.status === 'wrong-red').length} 红错地方 / ${bad.filter((r) => r.status === 'invalid').length} 无效`);
  console.log(`退出码 ${bad.length === 0 ? 0 : 1}`);
  process.exitCode = bad.length === 0 ? 0 : 1;
} catch (err) {
  if (err.message !== 'baseline-red') throw err;
} finally {
  // 逐字节还原校验：光靠 finally 不够，写坏了必须能被发现。
  for (const [file, original] of snapshot) {
    if (readFileSync(join(ROOT, file), 'utf8') !== original) {
      console.error(`源码没有还原：${file}`);
      restored = false;
      process.exitCode = 1;
    }
  }
  if (restored) console.log('源码逐字节还原：通过');
  unlinkSync(LOCK);
}
