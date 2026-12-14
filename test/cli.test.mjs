import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin/redirectproof.mjs');
const TMP = mkdtempSync(join(tmpdir(), 'redirectproof-cli-'));

function cli(args, opts = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const p = spawnSync(process.execPath, [BIN, ...args], { cwd: ROOT, encoding: 'utf8', env, ...opts });
  return { code: p.status, out: p.stdout ?? '', err: p.stderr ?? '' };
}

const spec = (name) => join('examples/specs', name);

test('version 与 --version 都只打印版本号', () => {
  for (const args of [['version'], ['--version']]) {
    const r = cli(args);
    assert.equal(r.code, 0);
    assert.equal(r.out.trim(), '0.1.0');
  }
});

test('--help 打印用法并退出 0；无参数打印用法但退出 2', () => {
  const help = cli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /用法/);
  assert.match(help.out, /redirectproof check {2}<spec\.json>/);

  const none = cli([]);
  assert.equal(none.code, 2);
  assert.match(none.out, /用法/);
});

test('未知子命令与未知选项都是用法错误', () => {
  const unknown = cli(['frobnicate']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /未知子命令 frobnicate/);

  const opt = cli(['check', spec('loop.json'), '--nope']);
  assert.equal(opt.code, 2);
  assert.match(opt.err, /未知选项：--nope/);
});

test('缺文件参数、文件不存在、JSON 坏、spec 不合法 —— 四种都退 2 且说清原因', () => {
  const noFile = cli(['check']);
  assert.equal(noFile.code, 2);
  assert.match(noFile.err, /check 需要一个 spec 文件/);

  const missing = cli(['check', join(TMP, 'nope.json')]);
  assert.equal(missing.code, 2);
  assert.match(missing.err, /读不到文件/);

  const badJson = join(TMP, 'bad.json');
  writeFileSync(badJson, '{ this is not json');
  const r1 = cli(['check', badJson]);
  assert.equal(r1.code, 2);
  assert.match(r1.err, /不是合法 JSON/);

  const badSpec = join(TMP, 'bad-spec.json');
  writeFileSync(badSpec, JSON.stringify({ request: { method: 'GET', url: 'https://a.example/x' }, chain: [{ status: 200 }], extra: 1 }));
  const r2 = cli(['check', badSpec]);
  assert.equal(r2.code, 2);
  assert.match(r2.err, /spec 不合法/);
  assert.match(r2.err, /未知顶层字段/);
});

test('多余的位置参数被拒（不能静默忽略）', () => {
  const r = cli(['check', spec('loop.json'), 'another.json']);
  assert.equal(r.code, 2);
  assert.match(r.err, /多余的位置参数/);
});

test('check 的退出码与屏幕最后一行一致：12 个夹具逐个核', () => {
  const expect = {
    'post-302-cross-origin.json': [1, '不安全（unsafe）'],
    'post-307-same-origin.json': [0, '保真（faithful）'],
    'stream-307.json': [1, '链断开（broken）'],
    'downgrade-plaintext.json': [1, '不安全（unsafe）'],
    'userinfo-location.json': [1, '链断开（broken）'],
    'loop.json': [1, '链断开（broken）'],
    'budget-exceeded.json': [1, '链断开（broken）'],
    'budget-exact.json': [0, '保真（faithful）'],
    'bad-location.json': [1, '链断开（broken）'],
    'unknown-status.json': [3, '无法判定（unknown）'],
    'patch-301.json': [0, '保真（faithful）'],
    'head-303.json': [0, '保真（faithful）'],
  };
  for (const [name, [code, verdict]] of Object.entries(expect)) {
    const r = cli(['check', spec(name)]);
    assert.equal(r.code, code, `${name} 退出码不对：${r.err}`);
    const lines = r.out.trim().split('\n');
    assert.match(lines.at(-1), new RegExp(`退出码 ${code}$`), `${name} 最后一行不是退出码`);
    assert.ok(r.out.includes(verdict), `${name} 屏幕上没有结论「${verdict}」`);
    assert.equal(r.err, '', `${name} 不该往 stderr 写东西`);
  }
});

test('check --json 输出可被解析，且 verdict/exitCode 与文本一致', () => {
  const r = cli(['check', spec('post-302-cross-origin.json'), '--json']);
  assert.equal(r.code, 1);
  const j = JSON.parse(r.out);
  assert.equal(j.tool, 'redirectproof');
  assert.equal(j.verdict, 'unsafe');
  assert.equal(j.exitCode, 1);
  assert.equal(j.findings.length, 3);
  assert.equal(j.steps[0].next.method, 'GET');
  assert.equal(j.verify, null);
});

test('show 打印归一化后的 spec，默认值都写出来', () => {
  const r = cli(['show', spec('patch-301.json')]);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.out);
  assert.equal(j.request.method, 'PATCH');
  assert.equal(j.request.credentials, 'same-origin');
  assert.equal(j.limits.maxRedirects, 20);
  assert.equal(j.request.body.kind, 'text');
});

test('rules 覆盖 11 条规则，退出 0', () => {
  const r = cli(['rules']);
  assert.equal(r.code, 0);
  for (const code of ['RDP001', 'RDP002', 'RDP003', 'RDP004', 'RDP005', 'RDP006', 'RDP007', 'RDP008', 'RDP009', 'RDP010', 'RDP011']) {
    assert.ok(r.out.includes(code), `规则表缺 ${code}`);
  }
  assert.match(r.out, /11 条规则 \/ 5 层/);
});

test('rules --json 与文本规则表条数一致', () => {
  const text = cli(['rules']);
  const json = JSON.parse(cli(['rules', '--json']).out);
  const rows = text.out.split('\n').filter((l) => /RDP\d{3}/.test(l) && /^[^ ]/.test(l));
  assert.equal(json.rules.length, rows.length);
});

test('verify 三种形态的退出码：一致 / 跳过 / 无法判定', () => {
  const ok = cli(['verify', spec('post-302-cross-origin.json')]);
  assert.equal(ok.code, 1, '链有问题时 verify 的退出码仍然是 1（实测一致不改变结论）');
  assert.match(ok.out, /状态    一致（2 次请求）/);

  const skipped = cli(['verify', spec('loop.json')]);
  assert.equal(skipped.code, 1);
  assert.match(skipped.out, /跳过    预测该链无法完成（RDP007）/);

  const abstain = cli(['verify', spec('unknown-status.json')]);
  assert.equal(abstain.code, 3);
  assert.match(abstain.out, /跳过    预测该链无法完成（RDP010）/);

  // 屏幕最后一行必须是退出码，且与真实退出码一致。
  // verify 的报告体有两段（推导 + 实测复核），退出码很容易被夹在中间 ——
  // 这里真发生过：它排在「实测复核」之前，最后一行成了「未实测 cookie-scope」。
  for (const [name, r] of [['一致', ok], ['跳过', skipped], ['弃权', abstain]]) {
    const last = r.out.trim().split('\n').at(-1);
    assert.match(last, new RegExp(`^退出码 ${r.code}$`), `verify ${name} 的最后一行不是退出码：${last}`);
  }
});

test('verify --json 带 verify 段落', () => {
  const r = cli(['verify', spec('stream-307.json'), '--json']);
  const j = JSON.parse(r.out);
  assert.equal(j.verify.status, 'verified');
  assert.equal(j.verify.threw, true);
  assert.equal(j.verify.hops, 1);
  assert.equal(j.verify.unverified.length, 2);
});

test('管道下游提前关闭不产生未捕获异常堆栈', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const p = spawnSync('/bin/sh', ['-c', `"${process.execPath}" "${BIN}" check "${spec('budget-exact.json')}" | head -1`], {
    cwd: ROOT,
    encoding: 'utf8',
    env,
  });
  assert.equal(p.stdout.trim(), 'redirectproof  check  examples/specs/budget-exact.json');
  assert.equal(/at .*\.mjs:\d+/.test(p.stderr), false, `stderr 里有堆栈：${p.stderr}`);
});
