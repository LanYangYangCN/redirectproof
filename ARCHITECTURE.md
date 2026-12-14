# 架构

`redirectproof` 只有一件事要做：**给定一条重定向链，算出请求在每一跳之后还剩什么，并证明这个算法和本机 `fetch` 的实际行为一致。**

前者是纯函数，后者是实验。两者必须分开写、分开测，否则「推导」和「实测」会一起错。

## 数据流

```
spec.json
  │  spec.mjs      严格归一化：拒未知字段、头名小写去重、体与 credentials 补默认值
  ▼
normalized spec
  │  model.mjs     逐跳推导 → steps[] / findings[] / summary
  ▼
analysis
  │  verify.mjs    可选：把抽象 origin 映射到本机回环端口，真实 fetch 走一遍，逐跳比对
  ▼
analysis'          不一致 → 追加 RDP011 并降级 unknown
  │  verdict.mjs   汇总 findings 的 severity → 五结论 + 退出码
  │  report.mjs    渲染表格 / JSON
  ▼
stdout + exitCode
```

`cli.mjs` 只做参数解析与串接，不含任何判据。**判据全部在叶子层**，这样变异测试能精确指向一个函数。

## 分层（依赖只从上层指向下层）

`npm run sync` 会把这张表当成**断言**跑：新模块没登记层级 → 失败；表里有已删除的模块 → 失败；`from './x.mjs'` 指向同层或上层 → 失败。

| 层 | 模块 | 职责 | 为什么必须在下面 |
|---|---|---|---|
| L0 | `text.mjs` | `displayWidth` / `padEnd` / `row` / `columnWidths` | CJK 宽度算错，所有表格都会错位 |
| L0 | `urls.mjs` | `parseAbsolute` / `resolveLocation` / `originOf` / `isPlaintext` | 只做 URL 事实，不判任何规则 |
| L0 | `methods.mjs` | `transformMethod` / `REDIRECT_STATUSES` / `DEFAULT_MAX_REDIRECTS` | 唯一的「方法变换」事实来源 |
| L0 | `rules.mjs` | 11 条规则元数据 + `ruleOf` | 唯一的事实来源，谁都不能另抄一份 |
| L0 | `verdict.mjs` | 五结论 / 四退出码 / 码集合 / `mergeVerdict` | 渲染层与推导层都要用，放最低层 |
| L1 | `spec.mjs` | 归一化与校验 | 依赖 L0 的 `BODY_KINDS`、弃权码集合 |
| L1 | `model.mjs` | **核心判据**：逐跳推导 | 依赖 L0 的 `transformMethod`、`resolveLocation`、规则编号 |
| L2 | `verify.mjs` | 本机回环实测 + 逐跳比对 | 要拿到 L1 的 analysis 才能比对 |
| L3 | `report.mjs` | 表格与 JSON 渲染 | 只读 analysis，不重算任何状态 |
| L4 | `cli.mjs` | 参数解析、子命令分发 | 串接一切 |
| L5 | `index.mjs` | 公共导出 | 最上层，谁都 import 不到它 |

两条硬约束来自这张表：

- **`report.mjs` 不能自己算状态**。如果渲染层把「方法变了没有」再判一遍，那它和 `model.mjs` 就是两个实现，改一处漏一处。所以 `stepRows` 只读 `step.transforms` 和 `step.method/nextMethod`。
- **`rules.mjs` 是唯一的事实来源**。`model.mjs` 只能通过 `ruleOf('RDP004')` 取规则，不能内联标题文案 —— 否则规则表改一个字，屏幕上就出现两套说法。

## 判据顺序就是因果顺序

`model.mjs` 里逐跳的判定顺序不是编号顺序，是**因果顺序**：

1. 状态码可判定吗？不可判定 → 弃权（`RDP010`），**后面的都不判**，因为「下一跳用什么方法」这件事本身还不成立。
2. `Location` 可用吗？不可用 → 断链（`RDP009`），同样不再往下。
3. `Location` 带 userinfo 吗？带了 → `RDP006`，链在 cors 模式下直接断。
4. 体可重放吗？流式 → `RDP003`，第二跳前就死。
5. 目标 URL 访问过吗？→ 循环（`RDP007`）。**循环排在预算之前**，因为「转不完」比「转太多」更根本。
6. 预算够吗？→ `RDP008`。
7. 变换方法 → `RDP001`/`RDP002`。
8. 跨源且带凭证 → `RDP004`。
9. 明文降级且带凭证 → `RDP005`。

第 1 步排第一是有代价的：它让 `unknown-status.json` 只报一条而不是四条。这是有意的 —— **一个前提不成立时，由它推出的所有结论都不该出现**，否则用户会看到一堆互相依赖的「发现」，分不清哪个是根因。

## 双基准：推导 vs 实测

| | `check` | `verify` |
|---|---|---|
| 判据来源 | Fetch 标准 §4.4 | 本机 `fetch`（undici） |
| 共享代码 | 无 | 无 |
| 输入 | spec | spec + 真起的 HTTP 服务 |
| 输出 | `steps[]` | 同上，外加逐跳 `observed` |

`verify` 的做法：把 spec 里每个抽象 origin（`https://api.example.com`）映射到一个本机回环端口（`http://127.0.0.1:<随机>`），起一个按链顺序播放响应的服务，服务端**记录它实际收到的** method / 体字节数 / `Authorization` / `Content-Type`，再用真实 `fetch` 走一遍。

**注意 `http` vs `https`**：回环上只有明文，所以 `verify` 里所有 URL 都成了 `http`。这带来一个必须显式处理的后果 —— 明文降级（`RDP005`）在实测里无从触发，因为起点就已经是明文。这不是 bug，是**维度不可实测**，必须写在屏幕上（`未实测  scheme-downgrade`），而不是假装验过。

比对不一致时：

```js
// verify.mjs
if (result.status !== 'diverged') return analysis;
// 两个基准打架 → 降级 unknown + RDP011，不挑一边信
```

为什么不是「以实测为准」？因为实测只覆盖本机这一个实现。用户可能在 Node 18、Deno、浏览器里跑。实测说「不一致」只能证明**标准推导不足以保证跨实现一致**，不能证明标准推导错了。这种情况下唯一诚实的答案是 `unknown`。

## 五结论与优先级

```
unknown > broken > unsafe > degraded > faithful
```

优先级按「信息量」排，不按严重度：`unknown` 排最高，因为它表示**有一条判据失效了**，此时把结论压成 `unsafe` 会让人以为「已经查清了，只是不安全」。

`broken`（链断开）排在 `unsafe` 前面：链断了，后面的凭证问题都不再发生，报它没有意义。

## 为什么不用自己写的 URL 解析器

`urls.mjs` 用 `new URL(ref, base)`，不实现 RFC 3986。理由：**相对路径解析是外部事实**。自己写一份，就等于用「我的理解」当基准 —— 一旦我理解错了，测试也跟着错，两个实现一起错（家族里踩过）。`new URL` 是平台提供的，它错了不是我的问题；我只需要在它失败时给出结构化的失败原因：

```js
resolveLocation() → { ok: false, reason: 'empty' | 'invalid' | 'scheme' }
```

**不抛异常**。因为「Location 不可用」是一条正常的业务结论（`RDP009`），不是程序错误。抛异常会让调用方用 `try/catch` 把一条规则当成故障处理。

## 测试策略

四层，一层比一层难造假：

1. **单元**（`test/*.test.mjs`，92 用例）：`transformMethod` 的每个状态码分支、`resolveLocation` 的每种失败、`spec` 的每个拒绝路径。
2. **夹具矩阵**（12 份 spec）：每份都断言到**具体规则编号的集合**，不是「有发现」。`assert.deepEqual(codes(a), ['RDP001','RDP002','RDP004'])` 和 `assert.ok(codes(a).length > 0)` 是两种测试强度。
3. **变异**（15 条）：每条都必须红在**预期的那一条用例**上。「有测试失败」不算抓住 —— 变异可能红在完全无关的地方，那时它验证的不是目标行为。
4. **对账**（`npm run sync`，17 项）：规则表 ↔ `src/` 发射点 ↔ 见证夹具三者一致；`index.mjs` 与各模块双向覆盖；分层表可执行；**用例数三向一致**（文档里手写的 = 源码静态 `test(` 数 = 实跑 `# tests`）。

```bash
node bin/redirectproof.mjs show examples/specs/unknown-status.json
```
<!-- out: "maxRedirects": 20 -->
<!-- exit: 0 -->

`show` 打印的是**归一化之后**的 spec：缺省的 `credentials` 补成 `same-origin`、缺省的 `limits.maxRedirects` 补成 20、`body` 补成 `{kind:'none'}`。这样「默认值是多少」不需要靠读代码回答。

## 已知边界

| 边界 | 后果 |
|---|---|
| 不判 cookie 作用域 | 凭证只看 `Authorization` 与 `credentials`；`Set-Cookie` 的域/路径/SameSite 不在范围内 |
| 不实测 `https -> http` | 回环上没有 TLS，该维度只有推导 |
| 不判 TLS 证书 | 不是这个工具的对象 |
| 不支持 `CONNECT`/`UPGRADE` | 只处理 5 个重定向状态码 |
| 单链，不支持分支 | spec 里一条链；真实抓取可能因内容协商分叉 |
