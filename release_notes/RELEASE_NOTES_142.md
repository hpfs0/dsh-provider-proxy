## v1.4.2 (Stability Fixes & Maintainability Refactor)

v1.4.1 之后的稳定性与代码结构优化补丁版本，全面排查并修复跨 realm `Request` 兼容、N29 重试边界、心跳与自检状态隔离、搜索分流直连结算、设置页草稿/并发回滚与表单零值问题，并完成共享默认值与前端视图模块化重构。

### 修复

- **跨 realm `Request` 对象代理与重试兼容**：`fetch-router` 新增 `normalizeUndiciCall`，对来自 Node 另一 realm（如独立 VM 或宿主环境）的 `globalThis.Request` 拆解为 `(url, init)` 后交给 `undici` 执行，避免携带 `Request` 实例发请求或 5xx 重试时因 `Failed to parse URL from [object Request]` 失败。
- **N29 重试异常隔离、状态码识别与流租约释放**：
  - 5xx 退避等待移出主 `try/catch` 块，避免 `AbortError` 被误判并计入网络故障切换；
  - `failureCodeOf` 支持提取非 `Error` 响应对象上的 HTTP 状态码；
  - 流迭代器在 `ensureIterator()` 同步抛错时同步释放 dispatcher claim，防止路由重建后旧 agent 无法关闭。
- **心跳探测与自检状态一致性**：
  - `runSelfCheck` 与 `runHeartbeatCycle` 校验路由 `token`、`closed` 与 `enabled` 状态，禁止已关闭、禁用或直连路由探测写回 `heartbeatStates`；
  - `rebuild()` 在 `clearLastUse` 时同步清理失效代理的旧失联告警；
  - 临时自检结束时同步关闭 `standbyDispatchers`；自检缓存键与失效判定补充覆盖 `proxyTls`、`proxyTlsRejectUnauthorized` 与全局 `bypassAll`。
- **搜索分流冷却清理与直连结算修复**：
  - 切换独立搜索预设或搜索策略时清空 `primaryFailures` 冷却；
  - `web.search` 在 `bypassAll`、直连或未发生实际 `fetch` 调用结算时写入本次 `searchLast`（`ok`/`code`）并累计失败计数，避免新时间戳搭配旧错误码展示。
- **设置页状态、表单零值与并发回滚修复**：
  - 修复 `retryBackoffBaseMs` 无法设置为 `0`（下限放开至 `0` 并修正 `||` 逻辑假值覆盖），同步修复 `retryAttempts` 与 `heartbeatConsecutiveFails` 对 `0` 值的处理；
  - 「重置计数」保留 `search` 分流策略、计划、原因、端点与告警状态，仅清零统计计数与最近状态；
  - 为预设草稿引入墓碑标记、逐项合并、防抖隔离及并发重命名/删除关联卡片回滚（`restoreLinkedProfileBackups`），防止回滚覆盖同期对其他字段的编辑；
  - 为预设卡片补充密码明文切换开关（`profilePasswordVisible`）；
  - `deleteMissingProvider` 改为基于 `overlayDrafts` 合并草稿写入；`bypassAll` 优先尊重已持久化的布尔快照；
  - 移除 [src/client.css](src/client.css) 中孤立的语法残余声明；`routeFingerprint` 统一复用 `uniqueBackupProfileIds` 去重。

### 结构优化与重构

- **共享浏览器安全 Schema 默认值**：新增 [src/schema-defaults.ts](src/schema-defaults.ts)，统一导出 `PROTOCOLS`、`DEFAULT_TEST_URL`、路由/预设类型与心跳/重试归一化函数，`config`、`backup`、`index` 与 `client` 共享单一真源。
- **前端纯函数抽离与重复视图合并**：新增 [src/client-helpers.ts](src/client-helpers.ts) 承载目录读写、草稿合并、延迟配色、自检结果归一化、凭据脱敏与视图偏好持久化；在 [src/client.ts](src/client.ts) 内抽离 `renderEndpointFields`、`renderProfileBindingOptions`、`renderTestOutcomeParts` 与 `alertTriangleIcon`，消除默认代理、预设卡片、供应商卡片、紧凑行与顶部横幅间的重复代码。
- **宿主与路由错误链复用**：宿主侧复用 `fetch-router` 导出的 `causesOf`，并在 [src/index.ts](src/index.ts) 中提取 `fiberValue`、dispatcher 租约管理与探测目标构造辅助函数。

### 行为变化

- **`retryBackoffBaseMs` 支持设为 `0`**：允许配置 `0 ms` 基准退避以实现无等待立即重试，不再被前端表单还原为默认值 `200`。
- **重置统计保留搜索策略上下文**：重置计数后搜索告警横幅与当前策略说明保持可见，不再短暂丢失。
- **禁用/直连自检不污染心跳**：未启用或直连通道的自检结果不再修改该 provider 的后台心跳健康记录。
- 本版本仍沿用 **Schema v4** 配置与备份格式，v1.4.0 / v1.4.1 升级与回滚完全兼容。

### 已知限制

- 宿主把 `fetch` 定义为 `configurable: false` 的访问器时仍无法安装 shim（平台限制）；`configurable: true` 的访问器已支持。
- 备用节点可达性仍不做主动探测；主节点返回 502/503/504 仍不触发备用切换（由 N29 处理，且仅限幂等方法）。
- v4 备份仍会被 1.3.x 及更早版本拒绝；降级前请先保留旧版备份。

### 验证与质量

- `npm run verify`：**582 个用例全绿**，`typecheck` 0 错误，构建通过（`lib/index.js`、`lib/client.js`）。
- `npm audit --omit=dev --audit-level=high --registry=https://registry.npmjs.org/`：0 漏洞（`undici`）。
- `npm pack --dry-run`：**9 个文件**，包版本为 `1.4.2`。
- 新增 20 条回归用例：覆盖跨 realm `Request` 转发与 5xx 重试、5xx 退避中断/非 Error 状态码/流同步抛错、预设墓碑标记与关联回滚、自检关闭备用 dispatcher/TLS 缓存键/直连不写心跳、搜索预设切换清冷却/直连结算、表单零值/重置计数/密码显隐等关键路径。

### 升级与迁移

1. 升级前建议在桌面版或 `dsh web` 的备份页导出一份现有备份。
2. 配置与 Schema v4 备份无需手工迁移，可直接从 1.4.0 / 1.4.1（或 1.3.0 / 1.2.x）平滑升级。

### 安装

桌面版（先完整打开一次桌面版以初始化 profile，再完全退出）：

```sh
dsh plugin --profile desktop add dsh-provider-proxy
```

Web 版：

```sh
dsh plugin --profile web add dsh-provider-proxy
```
