# dsh-provider-proxy 版本与排期计划（缺陷修复轮）

- **基线**：v1.1.0（2026-11-05 发布）
- **编制日期**：2026-11-09
- **依据**：2026-11-09 全量缺陷排查（P0×1 / P1×3 / P2×7 / P3×16，共 27 项）+ 1 项包元数据小瑕疵
- **覆盖**：v1.1.1 → v1.4.0，以及其间的条件补丁
- **配套**：每版发布说明按 `RELEASE_NOTES_<版本号>.md` 编写，结构与 [RELEASE_NOTES_110.md](RELEASE_NOTES_110.md) 一致

---

## 0. 排期假设

| 项 | 取值 |
| --- | --- |
| 人力 | 维护者 1 人，每天 5–6 小时有效工时 |
| 评审 | 无并行评审人，靠本地门禁 + 桌面版/`dsh web` 双环境手工冒烟 |
| CI | 当前无（仓库无 `.github/`），1.2.0 期间补上 |
| 支点 | 数据丢失类缺陷不等特性；**P0 必须最先出车**，其余按版本分组不拆散 |
| 顺延规则 | 兼职维护则整体按周顺延，版本内的分组与验收标准不变 |

---

## 1. 版本路线图

| 版本 | 主题 | 范围 | 语义级别 | 冻结 | 发布 |
| --- | --- | --- | --- | --- | --- |
| **v1.1.1** | Data Integrity Hotfix | P0-1、P1-2、P2-8、P2-9、P3-d、P3-n、P3-p（部分） | patch：不动 `Config` / `BackupDocument`，不改任何既有配置的解析结果 | 2026-11-11 中午 | **2026-11-12（四）** |
| **v1.1.2** | 条件补丁 | 1.1.1 未赶上车的项，或现场回归 | patch | 2026-11-17 | 2026-11-18（三，仅按需） |
| **v1.2.0** | Routing Hardening | P1-3、P1-4、P2-5、P2-6、P2-7、P2-10、P2-11、P3-a、P3-b、P3-j、P3-k + CI | minor：**域名规则归一化与降级重试策略变化** | 2026-11-25 | **2026-11-27（五）** |
| **v1.3.0** | Backup & Observability | P3-c、P3-e、P3-f、P3-g、P3-h、P3-i、P3-l、P3-m、P3-o、P3-p（余下） | minor：备份文档 `version` 2 → 3 | 2026-12-09 | **2026-12-11（五）** |
| v1.3.1 | 观察期补丁 | 前三版现场反馈 | patch | 2026-12-16 | 2026-12-18（五，备用） |
| **v1.4.0** | High Availability & Failover | N26、N29、Schema v4、Failover 继承与 UI 修复 | minor：备份 v4 + HA 行为变化 | 见发布说明 | 见发布说明 |
| **v1.4.1** | Audit & Security Fixes | #1、审查 7 项、#2 peer 范围 | patch：5xx 重试仅限幂等 | 见发布说明 | 2026-11-27（已发布） |
| **v1.4.2** | Stability Fixes & Maintainability Refactor | 跨 realm Request、重试/流/心跳/搜索/UI 缺陷修复与模块化重构 | patch：Schema v4 不变 | 见发布说明 | 2026-11-30（已发布） |
| **v1.5.0** | HA Part 2: Latency-Aware Routing & Circuit Breaker | N27、N28、N30（Schema v5、ARIA 治理与测试封顶） | minor：备份 v5 + 调度与熔断行为 | 见发布说明 | 2026-12-14（已发布） |
| **v1.5.1** | Reliability, DSH 0.3.x Compat & Perf Fixes | 单路由熔断覆盖、5xx/407 切换、直连搜索隔离、备用指纹失效、DSH 0.3.x 兼容、前端预计算与自检性能 | patch：Schema v5 不变 | 见发布说明 | 2026-12-18（已发布） |
| **v1.5.2** | Proxy Tunnel Errors, Breaker Concurrency & Performance | 407/隧道错误即时切换与禁止直连降级、熔断在途/半开竞态与重试复检、局部熔断覆盖继承与 UI、轮询自停修复、rebuild 连接池复用与前端惰性渲染 | patch：Schema v5 不变 | 见发布说明 | 见 RELEASE_NOTES_152.md |
| **v1.5.3** | Post-Release Hardening & Security | reset-hits 仅 POST、备份保留键拒绝、407 熔断冷却期禁止直连降级与熔断前即切换、仪表盘延迟口径、异步流 next(value) 透传、自检畸形路由容错、promoteToDefault 重置 proxyTls、retryBackoffBaseMs 取整一致 | patch：Schema v5 不变 | 见发布说明 | 见 RELEASE_NOTES_153.md |
| **v1.5.4** | DeepSeek Harness 0.4.x Compatibility | 扩展 engines.dsh 至 `<0.5.0-0` 覆盖 0.4.x GA、对齐 schemastery `~3.21.0`、补充 0.4.x 辅助模型路由说明、CI 增加 Node 24 矩阵 | patch：Schema v5 不变 | 见发布说明 | 见 RELEASE_NOTES_154.md |

版本号理由：

1. **1.1.1 只能是 patch**：修的是「写坏 / 测错」，不新增字段、不改变既有配置的含义，升级后行为只会变得更符合文档。
2. **1.2.0 必须是 minor**：`.*`、尾点、全角标点的归一化会改变既有规则的匹配结果；降级直连触发面收窄也是可感知的行为变化。两条都必须进发布说明的「行为变化」。
3. **1.3.0 是 minor**：备份加 `enableFallbackDirect` 需把 `BACKUP_VERSION` 从 2 提到 3；旧版本会按既有规则拒绝 v3 文件（设计如此），需在「升级与迁移」里写明降级前先导出 v2。

---

## 2. v1.1.1 — Data Integrity Hotfix（2026-11-12）

### 2.1 范围与验收

| ID | 缺陷 | 改动落点 | 验收（新增回归用例） | 工时 |
| --- | --- | --- | --- | --- |
| **P0-1** | 整字典回写把「局部草稿」当整条记录：备份导出 / 预设增改删 / 幽灵清理三处静默清空端点与密码 | `src/client.ts`（`exportBackup`、`writeProfiles` 的调用方、`maybePruneOrphans`） | ① 改字段→导出→断言备份含原始 host/凭据/规则；② 编辑预设 A → 添加/重命名/删除 B → 断言 A 完好；③ 带草稿 + 幽灵路由 → 轮询 → 断言回写对象完整 | 1.5d |
| **P1-2** | 自检 / 搜索在「设置写入 → `loader/volatile-update`」窗口内仍用旧配置 | `src/index.ts`（`runSelfCheck` 的过期判定、`searchSplitState` 的 `presetReady`） | 改密码 / 改 `testTarget` / 改 `onlyHosts` / 改搜索绑定，四种改法各一条：编辑后立即测试或搜索，断言用的是新值 | 1.0d |
| **P2-8** | 「测试」不冲刷预设的待写草稿（只 flush 卡片/default/global 三类键） | `src/client.ts`（`runTest` 的 flush 白名单） | 编辑预设字段后立即点测试，断言先有 `proxyProfiles` 写、后有 `/test` | 0.3d |
| **P2-9** | 恢复备份后旧自检结果不失效 | `src/client.ts`（`importBackupFile` 成功分支） | 测一次 → 导入指向其他端点的备份 → 断言卡片无结果 | 0.3d |
| **P3-d** | `t.backupExported` 缺键 → 显示「undefined已导出备份…」 | `src/client.ts` 的 EN/ZH 字典 | 补键 + 新增 **EN/ZH 键集合一致性** 用例（防同类再犯） | 0.2d |
| **P3-n** | 幽灵清理阈值只有 1 次成功读取，一次不完整目录就删数据 | `src/client.ts`（`ORPHAN_PRUNE_STREAK` 及对应用例） | 连续两次缺失才清理；一次缺失不动数据 | 0.2d |
| **P3-p**（部分） | README 用例数 410 → 实际 472；根目录残留调试脚本 `asar.mjs` | `README.md`、仓库根 | `npm run verify` 全绿、`npm pack --dry-run` 仍为 9 个文件 | 0.2d |

小计 **3.7 人日**；加回归矩阵、双环境冒烟与发版约 **1.5 人日**，合计约 **5.2 人日**（5 个工作日）。

### 2.2 日级安排

| 日期 | 内容 |
| --- | --- |
| 11-09（一） | 切 `fix/1.1.1-draft-merge`；先写三出口的失败用例 |
| 11-10（二） | P0-1 修复（抽 `mergeDraft(stored, draft)` 纯函数，三处共用）；当日产出可验证分支 |
| 11-11（三） | P1-2 收尾、P2-8/P2-9/P3-d/P3-n；**中午冻结**；桌面版手工回环（编辑→导出→清空→导入） |
| 11-12（四） | `npm run verify` → `npm pack --dry-run` → `npm version patch` → 发布 + 盯 24 小时 |
| 11-13（五） | 处理反馈；决定是否开 1.1.2 |

### 2.3 出车规则

- P0-1 的三条用例**必须先红后绿**，缺一条不发布。
- **P1-2 若在 11-11 未绿，1.1.1 只带 P0 + 小项发布**，P1-2 顺延到 1.1.2（数据丢失不能等特性）。
- 手工冒烟双环境各一遍：桌面版 + `dsh web`。

---

## 3. v1.2.0 — Routing Hardening（2026-11-27）

| ID | 缺陷 | 验收 | 工时 |
| --- | --- | --- | --- |
| **P1-3** | 域名规则死条目：全角逗号、尾点、双点、`.*`/`*.*`（当前「提示为死条目」却匹配一切） | 一张解析矩阵用例表：四类输入的 `parseHostList` / `deadRuleEntries` / `decide` 三方一致；`.*` 保持「匹配一切」且不再报死条目 | 1.5d |
| **P1-4** | 降级直连会把可能已送达上游的请求再发一次（ECONNRESET / 调用方超时） | 注入 ECONNRESET 与 `AbortSignal.timeout`：断言不重发、不吞原始错误；仅连接建立阶段失败才降级 | 1.5d |
| **P2-5** | 批量「所有 provider 使用默认代理」不清 `profileId` | 绑定预设的卡片批量后 `profileId=''`、`useDefault=true` | 0.3d |
| **P2-6** | 预设改名/删除不更新 `searchProxyProfileId` | 改名后搜索仍可用；删除确认框列出搜索分流依赖 | 0.5d |
| **P2-7** | 「设为默认代理」可提升半填凭据，连累所有继承默认的卡片 | 半填端点不出现该按钮（`complete` 与 `why` 同源） | 0.4d |
| **P2-10** | 全局旁路下探针与卡片状态和真实路由相反 | 旁路 + 表内/表外路由自检结论一致；卡片出现 README 承诺的旁路警示条 | 1.0d |
| **P2-11** | 设置写入关闭「尚未发请求的流」持有的 dispatcher | 流创建 → 触发 rebuild → 消费，断言请求仍成功 | 1.0d |
| **P3-a** | 尾点 IPv6（`::1.`）：页面判合法、Host 拼出 `Invalid URL` | `proxyHostProblem` 与 `proxyUrl`/`new URL` 结果一致 | 0.3d |
| **P3-b** | 环境变量代理不校验主机、不认 `socks5h://` | `my_proxy`/`a..b` 不发布；`socks5h` 正确识别 | 0.4d |
| **P3-j** | `isLocalHost` 漏 IPv4-mapped IPv6 与 `localhost.` | 两条 `decide()` 断言为 `direct` | 0.2d |
| **P3-k** | 粘贴纯 `socks5://…` 不清残留 `proxyTls` | 粘贴后 `proxyTls=false` | 0.2d |
| 并行 | GitHub Actions：push/PR 跑 `npm run verify` | 首次 PR 绿灯 | 0.4d |

小计 **7.7 人日**；加发布与回归约 **0.9 人日**，合计约 **8.6 人日**（10 个工作日含缓冲）。发布说明必含「行为变化」：规则归一化、降级边界收窄。

---

## 4. v1.3.0 — Backup & Observability（2026-12-11）

| ID | 缺陷 | 验收 | 工时 |
| --- | --- | --- | --- |
| **P3-c** | 备份不含 `enableFallbackDirect`（Schema v3） | v3 往返 + v2/v1/0.8.0 文件导入 + v4 拒绝 | 0.8d |
| **P3-f** | 仪表盘成功率/平均延迟口径与 README 不符 | 24h 窗口 + 纳入心跳时延；文档与实现二选一并对齐 | 0.5d |
| **P3-e** | 英文界面残留中文（「已保存 …」、侧栏项） | EN/ZH 一致性用例 + 导航项走 locale | 0.5d |
| **P3-i** | 页签缺 roving tabindex / 方向键 / Home-End | 键盘导航用例 | 0.3d |
| **P3-g** | 「测试已启用 (N)」计数取过滤后 proxied，执行却在全部 enabled 上 | 计数与执行同源 | 0.3d |
| **P3-h** | 旁路 + 搜索绑定失效时红字 `role="alert"`，正文却说「一律直连」 | 旁路下 `searchSplitProblem` 不计问题 | 0.2d |
| **P3-l** | 空 `testUrl`（合法状态）被渲染成红色错误 | 仅非法候选标红 | 0.2d |
| **P3-m** | 目录轮询连续失败约 30 秒后永久停摆 | 连续 3 次失败 → 恢复 → 断言继续刷新 | 0.5d |
| **P3-o** | README 说「页面不会隐藏」目录里缺失的已保存 provider，实际不渲染 | 按 README 渲染只读「缺失」卡片（可关闭/删除） | 0.8d |
| **P3-p**（余下） | `validateEnabledRoutes` 无调用方、`routeFingerprint` 的 `bypassAll` 死参数、`directoryCache` 死变量、`peerDependenciesMeta` 冗余 | `tsc --noEmit` 通过、包清单不变 | 0.3d |

小计 **4.4 人日**；加发布与回归约 **0.6 人日**，合计约 **5.0 人日**（10 个工作日，留出观察期与 1.3.1 备用）。

## 4.1 v1.4.0 — High Availability & Failover（补充版本）

基于 `v1.3.0` 基线，新增主备代理多节点故障切换（N26）、请求级智能重试（N29）与备份 Schema v4。范围、行为变化、已知限制和验收结果见 [RELEASE_NOTES_140.md](RELEASE_NOTES_140.md)。

- **冻结门禁**：`npm run verify` 550 用例全绿；`npm audit --omit=dev --audit-level=high` 无漏洞；`npm pack --dry-run` 仍为 9 个文件。
- **发布门禁**：推送分支让远端 CI 通过；完成桌面版与 `dsh web` 双环境手工冒烟。
- **迁移提示**：v4 备份会被 1.3.x 及更早版本拒绝；降级前先导出旧版兼容备份。

## 4.2 v1.4.1 — Audit & Security Fixes（已发布）

基于 `v1.4.0` 与 #1 / #5 修复，范围、行为变化与验证结果见 [RELEASE_NOTES_141.md](RELEASE_NOTES_141.md)。

- **范围**：#1 访问器 `fetch` 兼容；审查 7 项（备用链引用、5xx 幂等重试、搜索 claim 泄漏、Request body 可重放判断、备用 ID 去重、退避 abort、不可重放主节点记录）；#2 Cordis peer 范围。
- **冻结门禁**：`npm run verify` 562 用例全绿；`npm audit --omit=dev --audit-level=high` 无漏洞；`npm pack --dry-run` 9 个文件。
- **发布提示**：npm 1.4.0 未发布，1.4.1 是 1.3.0 之后第一个 npm 版本；从 `main` 发布。
- **行为变化**：502/503/504 重试仅限幂等请求。

## 4.3 v1.4.2 — Stability Fixes & Maintainability Refactor（补丁，已发布）

基于 `v1.4.1` 的稳定性缺陷修复与代码结构优化，详细范围与验收结果见 [RELEASE_NOTES_142.md](RELEASE_NOTES_142.md)。

- **范围**：跨 realm `Request` 转发/重试、5xx 退避中断/流租约释放/非 Error 状态码、心跳与自检隔离/TLS 缓存键/关闭临时备用 dispatcher、搜索预设切换清冷却/直连结算、UI 草稿墓碑/并发回滚/零值与重置状态/预设密码显隐，以及 `schema-defaults.ts` / `client-helpers.ts` / 公共 UI 辅助抽离。
- **冻结门禁**：`npm run verify` 582 用例全绿；`npm audit --omit=dev --audit-level=high` 0 漏洞；`npm pack --dry-run` 9 个文件。
- **发布提示**：沿用 Schema v4，兼容 v1.4.0 / v1.4.1 平滑升级；从 `main` 发布。

## 4.4 v1.5.0 — HA Part 2: Latency-Aware Routing & Circuit Breaker（已发布）

基于 `v1.4.2` 的高可用下半版本，新增 N27 动态时延感知调度、N28 三态网络熔断器与 N30 备份 Schema v5，详细范围、行为变化与迁移说明见 [RELEASE_NOTES_150.md](RELEASE_NOTES_150.md)。

- **范围**：EWMA RTT（α = 0.2）节点健康分、`priority` / `lowest-latency` / `round-robin` 调度策略、节点健康与延迟天梯榜、`Closed / Open / Half-Open` 熔断器与快速失败链、备份 `version: 5`（`poolRoutingPolicy` / `breaker`）及 ARIA/EN-ZH 治理。
- **冻结门禁**：`npm run verify` 605 用例全绿；`npm audit --omit=dev --audit-level=high` 0 漏洞；`npm pack --dry-run` 9 个文件。
- **发布提示**：Schema v5 备份不被 v1.4.x 及更早版本接受，降级前先导出 v4 兼容备份；从 `main` 发布。

---

## 5. 时间线

```
11-09(一) 11-10(二) 11-11(三) 11-12(四) 11-13(五)
  ├─ P0 修复 ─┤├─ P1-2/小项 ─┤├ 冻结/评审 ┤├ v1.1.1 ┤├ 观察 ─┤
11-16(一) ────────────── 11-27(五)   v1.2.0（11-25 冻结）
11-30(一) ────────────── 12-11(五)   v1.3.0（12-09 冻结）
12-14 ~ 12-18                        观察期 / v1.3.1 备用
```

## 6. 发布检查单（每版照抄）

1. 从 `main` 切 `fix/1.1.1-*` / `feat/1.2.0-*` / `feat/1.3.0-*`；一个缺陷一个 commit（`fix(client): …` / `fix(host): …`）。
2. **先写失败用例再修**——这 27 条目前一条测试都没有，是整个缺陷清单的成因。
3. `npm run verify` 全绿（1.4.0 当前为 **550** 个用例）。
4. `npm pack --dry-run` 仍为 **9 个文件**；`package.json` 与 `README.md` 版本同步。
5. 写 `release_notes/RELEASE_NOTES_<版本号>.md`（1.2.0 必含「行为变化」，1.3.0 必含备份 v3、1.4.0 必含备份 v4 的迁移说明）。
6. `npm version patch|minor` → `git push --follow-tags`。
7. 双环境冒烟：编辑 → 导出 → 导入回环；改密码后立刻测试；改 `onlyHosts`；旁路开关；心跳开关。

## 7. 风险与回滚

| 风险 | 影响 | 处置 |
| --- | --- | --- |
| P0-1 改的是所有设置写入的公共路径 | 可能引入新的写入回归 | 抽 `mergeDraft(stored, draft)` 纯函数，三处调用点共用；先补用例再改 |
| 1.2.0 改变既有规则的匹配结果 | 少数配置的走向会变 | 发布说明单列「行为变化」；诊断面板列出「含义已改变」的条目 |
| 1.2.0 收窄降级触发面 | 依赖 ECONNRESET 自愈的用户会觉得「不再自愈」 | README「故障容灾」写明新边界 |
| 备份 v3 被旧版拒绝 | 降级后无法导入新文件 | 「升级与迁移」明确：降级前先导出 v2 |
| 1.1.1 出现现场回归 | 数据面再次受损 | 48 小时内出 `1.1.2` 单点修复，**不整体 revert** P0 修复 |

## 8. 待确认事项

1. **备份 Schema v3 是否现在做**：加 `enableFallbackDirect` 会让 1.2.x 拒绝导入 1.3.0 的文件。建议做（否则「恢复＝整体替换」原则持续有缺口），放 1.3.0。
2. **P3-o 以谁为准**：建议按 README 渲染只读「目录中缺失」卡片（可关闭、可删除），而不是改文档迁就代码——否则用户没有任何入口处理那条仍在配置里、且可能带密码的路由。

## 附录 A — 缺陷 ID 索引

| ID | 摘要 | 版本 |
| --- | --- | --- |
| P0-1 | 整字典回写把局部草稿当整条记录（导出 / 预设增改删 / 幽灵清理） | 1.1.1 |
| P1-2 | 自检与搜索在「写入 → rebuild」窗口内用旧配置 | 1.1.1 |
| P1-3 | 域名规则死条目（全角逗号 / 尾点 / 双点 / `.*`） | 1.2.0 |
| P1-4 | 降级直连重发非幂等请求 | 1.2.0 |
| P2-5 | 批量「使用默认代理」不清 `profileId` | 1.2.0 |
| P2-6 | 预设改名/删除不更新搜索分流绑定 | 1.2.0 |
| P2-7 | 「设为默认代理」可提升半填凭据 | 1.2.0 |
| P2-8 | 「测试」不冲刷预设的待写草稿 | 1.1.1 |
| P2-9 | 恢复备份后旧自检结果不失效 | 1.1.1 |
| P2-10 | 旁路下探针/卡片状态与真实路由相反 | 1.2.0 |
| P2-11 | 设置写入关闭未发请求的流持有的 dispatcher | 1.2.0 |
| P3-a | 尾点 IPv6 页面判合法、Host 必拒 | 1.2.0 |
| P3-b | 环境变量代理不校验主机 / 不认 `socks5h` | 1.2.0 |
| P3-c | 备份不含 `enableFallbackDirect`（Schema v3） | 1.3.0 |
| P3-d | `backupExported` 缺键 | 1.1.1 |
| P3-e | 英文界面残留中文 | 1.3.0 |
| P3-f | 仪表盘成功率/延迟口径与 README 不符 | 1.3.0 |
| P3-g | 「测试已启用 (N)」计数与执行范围不一致 | 1.3.0 |
| P3-h | 旁路下搜索分流预览误报警 | 1.3.0 |
| P3-i | 页签缺 roving tabindex / 方向键 | 1.3.0 |
| P3-j | `isLocalHost` 漏 IPv4-mapped IPv6 / `localhost.` | 1.2.0 |
| P3-k | 粘贴纯 `socks5://` 不清残留 `proxyTls` | 1.2.0 |
| P3-l | 空 `testUrl` 被标红 | 1.3.0 |
| P3-m | 目录轮询连续失败后永久停摆 | 1.3.0 |
| P3-n | 幽灵清理阈值仅 1 次读取 | 1.1.1 |
| P3-o | 目录缺失的已保存 provider 被隐藏（与 README 相反） | 1.3.0 |
| P3-p | 代码卫生（死代码/死参数/`asar.mjs`/README 计数/包元数据） | 1.1.1 + 1.3.0 |

## 附录 B — 本轮不做

- PAC / 系统代理读取（README 已列为不支持）。
- `web_fetch` 的代理覆盖（无可注入点，需环境变量）。
- 把设置写入全链路重构成统一事务层（超出缺陷修复范围，留待后续大版本评估）。
- 为 `.*` 增加「严格模式」（保持现语义，仅修正提示文案，避免破坏既有配置）。

## 变更记录

| 日期 | 变更 |
| --- | --- |
| 2026-11-09 | 初稿：27 项缺陷分入 v1.1.1 / v1.2.0 / v1.3.0，含条件补丁 v1.1.2 与 v1.3.1 窗口 |
| 2026-12-14 | 标记 v1.4.2 / v1.5.0 已发布，补充 v1.5.0 发布范围与门禁记录 |
| 2026-12-18 | 标记 v1.5.1 已发布，补充 v1.5.1 修复、DSH 0.3.x 兼容与性能优化门禁记录 |
| 2026-12-24 | 在 v1.5.2 分支提交评审修复与性能优化补丁（v1.5.2，Schema v5 不变） |
| 2026-12-25 | 新建 release/v1.5.3 分支，提交发布后复评修复与安全加固补丁（v1.5.3，Schema v5 不变，646/646 通过） |
| 2026-12-28 | 新建 v1.5.4 分支，完成 DSH 0.4.0-rc.1 兼容性评审、范围扩展（`<0.5.0-0`）、schemastery `~3.21.0` 对齐、README 补充与 Node 24 CI 矩阵（v1.5.4，Schema v5 不变，646/646 通过） |
