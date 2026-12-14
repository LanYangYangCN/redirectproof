# redirectproof

**一次重定向之后，你的请求还剩下什么？** 方法、请求体、凭证 —— 逐跳推导，再用本机 `fetch` 真跑一遍核对。

零依赖 · 纯 ESM · Node ≥ 20 · MIT

```bash
node bin/redirectproof.mjs check examples/specs/post-302-cross-origin.json
```
<!-- out: 结论  不安全（unsafe） -->
<!-- exit: 1 -->

---

## 它回答三个问题

1. **方法还是原来那个吗？** `301/302` 只把 `POST` 改成 `GET`，`PATCH`/`PUT`/`DELETE` 原样保留；`303` 把除 `GET`/`HEAD` 之外的全改成 `GET`；`307/308` 一个都不动。这三条规则**每一家 HTTP 客户端都实现得不一样**，写错一条就会在生产里静默丢写操作。
2. **请求体还在吗？** 方法被降级 → 体被丢弃；体是流式（`stream`）→ 第二跳前已被读完，`fetch` 直接失败。后者在本地测试里几乎永远不会出现，因为测试用的都是字符串体。
3. **凭证还在吗？** 跨源 → `Authorization` 被剥离，请求变成匿名；`https` 跳到 `http` → 凭证在明文链路上裸奔。

## 为什么需要它

重定向在代码里通常只表现为一行「允许跟随」，但它会**改写请求本身**。真实事故长这样：

- 网关把一个 `POST /orders` 302 到新域名 → 方法变 `GET`、体丢掉 → 订单没创建，**服务端日志里只有一个 200**，监控全绿。
- 内网服务 `https` 跳到 `http` 做灰度 → `Authorization` 跟着过去 → 凭证进了明文。
- 上传接口用流式体，第一跳 307 同源重定向 → 第二跳 `fetch` 抛 `TypeError: Request body is unusable`，而错误信息里一个字都没提重定向。

这三类问题的共同点：**没有任何一层会报错**。客户端按规范做事，服务端按收到的请求做事，两边都对，结果是错的。

现成的重定向工具（`curl -L -v`、各家 redirect-chain CLI、SEO 审计器）都在回答「链有多长、有没有环、终点是不是 200」。没有一个在回答「**跳完之后请求变成了什么样**」。

## 快速开始

```bash
git clone https://github.com/LanYangYangCN/redirectproof.git
cd redirectproof
node bin/redirectproof.mjs version
```
<!-- skip: clone 会写进被检查的工作区（检查脚本不能改变被检查对象）；本地等价命令见下一条 -->

零运行时依赖，不需要 `npm install`。

```bash
$ node bin/redirectproof.mjs version
0.1.0
```
<!-- exact -->

## 用法

| 命令 | 作用 | 退出码 |
|---|---|---|
| `check <spec.json>` | 纯推导：逐跳算出方法/体/凭证的状态 | 0/1/2/3 |
| `verify <spec.json>` | 在本机回环上真跑一遍，逐跳比对推导 | 0/1/2/3 |
| `show <spec.json>` | 打印归一化后的 spec（含默认值） | 0/2 |
| `rules` | 规则表（11 条 / 5 层） | 0 |
| `version` | 版本号 | 0 |

`check` 与 `verify` 都支持 `--json`。**spec 描述一条链，不联网**：每一跳只写状态码和 `Location`。

```json
{
  "request": {
    "method": "POST",
    "url": "https://api.example.com/orders",
    "headers": { "authorization": "Bearer t", "content-type": "application/json" },
    "body": { "kind": "text", "text": "{\"sku\":\"A1\"}" }
  },
  "chain": [
    { "status": 302, "location": "https://www.example.com/orders/9" },
    { "status": 200 }
  ]
}
```

## 示例一：跨源 302 —— 方法、体、凭证三条一起命中

```bash
$ node bin/redirectproof.mjs check examples/specs/post-302-cross-origin.json
redirectproof  check  examples/specs/post-302-cross-origin.json

起点  POST https://api.example.com/orders
链    2 跳 / 跟随 1 次重定向（上限 20）
终点  GET https://www.example.com/orders/9

#  状态  方法      体     凭证   跨源  目标
0  302   POST→GET  有→无  有→无  是    https://www.example.com/orders/9
1  200   GET       无     无     —     （终点）

发现  3 条
  error  RDP001  方法被降级                   302：POST -> GET
  error  RDP002  请求体被丢弃                 原本 14 字节
  error  RDP004  跨源后 Authorization 被剥离  https://api.example.com -> https://www.example.com

结论  不安全（unsafe）
退出码 1
```
<!-- exit: 1 -->
<!-- exact -->

「有→无」那一列是关键：它显示的不是**状态**，而是**变化**。只显示「终点没有凭证」会让人以为本来就没有。

## 示例二：同源 307 —— 一条发现都不该有

```bash
$ node bin/redirectproof.mjs check examples/specs/post-307-same-origin.json
redirectproof  check  examples/specs/post-307-same-origin.json

起点  POST https://api.example.com/orders
链    2 跳 / 跟随 1 次重定向（上限 20）
终点  POST https://api.example.com/orders/9

#  状态  方法  体  凭证  跨源  目标
0  307   POST  有  有    —     https://api.example.com/orders/9
1  201   POST  有  有    —     （终点）

发现  0 条 —— 方法、体、凭证在终点与起点等价

结论  保真（faithful）
退出码 0
```
<!-- exact -->

这一条比上一条重要。**误报比漏报更致命**：如果一个工具对「跨源」这个动作本身报警，那它在每个正常的多域名部署里都会响，用户三天内就会把它关掉。所以 `RDP004` 的触发条件是「跨源 **且** 当前请求带 `Authorization`」—— 没带凭证的跨源跳转是正常业务。

## 示例三：算不出来就说算不出来

```bash
node bin/redirectproof.mjs check examples/specs/unknown-status.json
```
<!-- out: 结论  无法判定（unknown） -->
<!-- exit: 3 -->

链是 `302 → 200 → 还有一跳`。200 后面不该有请求，但 spec 里写了。工具不猜「也许作者想表达 303」，也不假装这一跳没发生 —— 它报 `RDP010` 并**弃权**，退出码 3。

「算不出来」和「没问题」必须是两个不同的答案。折叠成一个，`unknown` 就会静默变成绿灯。

## verify：两个基准互相印证

`check` 的判据来自 Fetch 标准；`verify` 的判据来自**本机真实 `fetch`**。两者不共享任何判据代码 —— 前者是纯函数推导，后者起一个回环 HTTP 服务按链顺序播放响应，记录服务端**实际收到的** method、体字节数、`Authorization`、`Content-Type`。

```bash
$ node bin/redirectproof.mjs verify examples/specs/post-302-cross-origin.json
redirectproof  verify  examples/specs/post-302-cross-origin.json

起点  POST https://api.example.com/orders
链    2 跳 / 跟随 1 次重定向（上限 20）
终点  GET https://www.example.com/orders/9

#  状态  方法      体     凭证   跨源  目标
0  302   POST→GET  有→无  有→无  是    https://www.example.com/orders/9
1  200   GET       无     无     —     （终点）

发现  3 条
  error  RDP001  方法被降级                   302：POST -> GET
  error  RDP002  请求体被丢弃                 原本 14 字节
  error  RDP004  跨源后 Authorization 被剥离  https://api.example.com -> https://www.example.com

结论  不安全（unsafe）

实测复核
  状态    一致（2 次请求）
  未实测  scheme-downgrade（本机无 TLS 证书，https->http 不实测）
          cookie-scope（cookie 作用域判定不在本项目范围）
退出码 1
```
<!-- exit: 1 -->
<!-- exact -->

两个基准不一致时，结论降成 `unknown`（退出码 3）并追加 `RDP011`，**不挑一边信**。因为不一致本身就是最有价值的信息：它说明「你的客户端会怎么做」取决于实现，而不是取决于标准。

「未实测」那两行是主动声明：`https -> http` 降级只有推导、没有实测（本机没有可信证书），`cookie` 作用域完全不在范围内。**没验过的维度必须写在屏幕上**，否则「一致」会被读成「全都验过了」。

## 规则表

11 条规则 / 5 层。`npm run sync` 会逐条核对：编号唯一、`src/` 里有发射点、见证夹具真能让它触发。

| 层 | 编号 | 级别 | 触发条件 | 后果 |
|---|---|---|---|---|
| 方法 | RDP001 | error | 301/302 且方法是 POST，或 303 且方法不是 GET/HEAD | 写操作静默变成读 |
| 方法 | RDP002 | error | 方法被降级且原请求带体 | 服务端收到空体，报的是解析错误 |
| 请求体 | RDP003 | error | 体是流式且链上还有下一跳 | 第二跳 `fetch` 直接失败 |
| 凭证 | RDP004 | error | 跨源且当前请求带 Authorization | 下一跳变匿名请求，回 401 |
| 凭证 | RDP005 | error | https 跳到 http 且带凭证或 `credentials=include` | 凭证在明文链路上传输 |
| 凭证 | RDP006 | error | Location 解析出的 URL 含 userinfo | cors 模式下 `fetch` 拒绝整条链 |
| 链路结构 | RDP007 | error | 目标 URL（忽略片段）此前访问过 | 转到预算耗尽 |
| 链路结构 | RDP008 | error | 跟随次数超过 `limits.maxRedirects`（默认 20） | `redirect count exceeded` |
| 链路结构 | RDP009 | error | 无 Location，或 scheme 不是 http/https | 链在这里断掉 |
| 证据 | RDP010 | unknown | 还有下一跳但状态码不可判定 | 弃权，而不是判没问题 |
| 证据 | RDP011 | unknown | verify 模式下预测与实测不一致 | 两个基准打架，不挑一边信 |

```bash
node bin/redirectproof.mjs rules
```
<!-- out: 11 条规则 / 5 层 / 每条都有可执行见证（npm run sync 会逐条实跑） -->
<!-- exit: 0 -->

## 边界：它不做什么

| 不做 | 为什么 |
|---|---|
| 不联网、不发请求 | spec 是纯文本，链是给定的。要发请求是 `verify`，只打本机回环 |
| 不判 cookie 作用域 | 那是 `cookiejarproof` 的事；这里只判「凭证还在不在」 |
| 不实测 `https -> http` | 本机没有可信证书链，`verify` 里显式标 `未实测` |
| 不判 TLS 证书 | 不是这个工具的对象 |
| 不猜未知状态码 | 弃权（退出码 3），不落进「没问题」 |

## 退出码

| 码 | 含义 | 什么时候 |
|---|---|---|
| 0 | 保真（faithful） | 终点与起点在方法/体/凭证上等价 |
| 1 | 已降级 / 不安全 / 链断开 | 至少一条 error 级规则触发 |
| 2 | 用法错误 / spec 不合法 | 参数不对、字段不认识、JSON 坏 |
| 3 | 无法判定（unknown） | 状态码不可判定，或预测与实测不一致 |

`2` 与 `3` 分开是有意的：**用错了**和**算不出来**都不是「没问题」，但修法完全不同。

## 竞品与差异化

检索 17 组（原始响应存 `research/2026-12-13-day40.raw-search-1.json`，计数可复现）：`redirect chain in:name` 49 · `redirect audit in:name` 19 · `authorization header redirect cross-origin` 0 · `redirect method downgrade` 2（无关）· `samesite in:name` 147（全是示例与中间件）。

读了正文的 6 份：

| 项目 | 是什么 | 判不判「跳完之后请求还剩什么」 |
|---|---|---|
| `peterbe/redirect-chain` | CLI，打印 URL 的重定向历史 | 否，只打印链 |
| `hood/redirect-chain` | 同上，更简陋 | 否 |
| `Govind-Singh999/HTTP-Redirect-Chain-Auditor` | 离线审「重复目标 / 断裂跳转 / 跳数过多」，README 明写 *without fetching URLs*、*no browser security guarantees* | 否 |
| `KayJss/RedirectAudit` | 逐跳发请求，检测环、5+ 跳、终点状态，CI 退出码 | 否，结构层 |
| `mytestapp20261001-collab/redirect-chain-audit` | 离线审「相对 Location / 重复目标 / **跨源跳转** / **HTTPS 降级** / 跳数预算」 | **最近的一个**，但仍否 |
| `AngeArsene/redirect-audit` | Laravel Zero，把实测重定向行为与 CSV 里的用例比对 | 否，是「期望 vs 实际」测试器 |

差异点只有一处，但很硬：**第 5 个工具把「跨源跳转」和「HTTPS 降级」当成发现本身**。它不区分「跨源且带了凭证」（真事故）和「跨源但请求本来就是匿名的」（正常业务）。`redirectproof` 判的是**后果**：`RDP004` 要求「跨源 **且** 当前请求带 `Authorization`」，`RDP005` 要求「降级 **且** 带凭证或 `credentials=include`」。

这个区别在输出上看得见：`examples/specs/post-307-same-origin.json` 里没有任何发现，而一个「按动作报警」的审计器会因为它跨过一次源就报一条。测试里有一条专门钉这个：把 `crossOrigin && current.auth` 改成 `current.auth`，夹具 2 立刻红 —— 变异 M04。

第二个差异：**双基准**。前面 6 个工具都只有一个判据来源（要么纯静态读链，要么纯实测）。这里两个都有，且不共享代码；不一致就弃权。`RDP011` 的存在本身就是这个设计的产物。

## 开发

```bash
npm test             # 92 个用例 / 8 个文件
npm run sync         # 17 项对账：规则表 ↔ 发射点 ↔ 见证，外加用例数三向核对
npm run mutate       # 15 条变异，每条都必须红在预期用例上
npm run stress       # 4 并发 × 3 轮 + 12 份 spec × 3 轮 SHA-256 一致
npm run demo         # 7 个场景 / 30 条断言
npm run check:readme # 本文件与 ARCHITECTURE.md 里每条命令真跑，输出逐字节比对
```
<!-- skip: check:readme 不能在自己的门禁里再跑一遍自己（会无限递归） -->

五道门全部要在发布前跑绿。`mutate` 的判据不是「有测试失败」，而是「**失败的是预期那一条**」—— 变异红在别处等于没验证到目标行为。

## 参考

- Fetch 标准 §4.4 HTTP-redirect fetch（方法变换规则）
- undici 实测：重定向上限 20（第 21 次请求后报 `redirect count exceeded`）、跨源剥离 `Authorization`、流式体不可重放、`Location` 带 userinfo 在 `cors` 模式下整条链被拒
- 调研与竞品原始检索：`research/2026-12-13-day40.raw-search-1.json`

## 许可

MIT
