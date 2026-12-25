## v1.5.3 (Post-Release Hardening & Security)

v1.5.2 之后的评审后续修复与安全加固补丁版本：集中处理发布后复评发现的鉴权/原型污染面、407 熔断冷却期直连降级、仪表盘延迟口径、异步流参数透传与若干数据/UI 一致性问题（**Schema v5 不变**，无需迁移配置或备份格式）。

### 修复

- **安全加固**：
  - `/dsh-provider-proxy/reset-hits` 现仅接受 `POST`：此前任意方法（含可被跨站 `<img>` 触发的 `GET`）都能清空命中/延迟/搜索计数，构成状态重置面。非 `POST` 请求返回 `405`，载荷为 `{ ok: false, kind: 'method', error: '重置端点只接受 POST' }`，与 `/dsh-provider-proxy/test` 一致。
  - 备份导入/导出拒绝保留字典键：`parseBackup` 对 `providers` / `proxyProfiles` 下的 `__proto__`、`constructor`、`prototype` 键直接返回错误（`providers 包含非法键名 "…"` / `proxyProfiles 包含非法键名 "…"`）；`buildBackup` 导出时跳过这些键，避免原型污染与不可枚举键混入备份文档。
- **代理 407 切换与直连阻断**：
  - 首个 HTTP 407 在熔断器尚未 `Open` 时即标记主节点失败并立即切换健康备用（此前需连续失败打满阈值熔断后才切换），使鉴权失败尽快落到可用备用上。
  - 因 `HTTP_407` 已进入熔断冷却期的候选节点，在 `allowRequest` 被拒绝时同样归类为鉴权错误（`sawAuthError`），因此即使开启 `enableFallbackDirect` 也**绝不**在 407 场景降级直连，防止绕过需要认证的代理泄露流量。
- **仪表盘延迟口径**：`onSettle` 元数据新增 `ms`，`settle()` 与 `fetchCatalog()` 透传（取整后的）真实请求耗时到 `lastUse.ms`；仪表盘「近期平均延迟」改用 `latencyFormatted` 展示，修复此前误用 `formatted` 字段导致错误文本落入数值位的问题。
- **异步流参数透传**：`contextualIterable` 的 `next` / `return` / `throw` 按 `args.length` 转发实参（此前 `next(value)` 恒传 `[]`，需要回传值的异步生成器会读到 `undefined`），恢复正常流式协议的握手上行数据。
- **自检健壮性**：`runSelfCheck` 中 `buildRouteEntry` 抛出的畸形配置异常被捕获并归一为 `route-rejected`（返回 `200` 诊断结果），不再冒泡成 `500` 内部错误。
- **设为默认代理的 TLS 标志重置**：将 HTTP/HTTPS 卡片「设为默认代理」时显式写入 `proxyTls: false` 与 `proxyTlsRejectUnauthorized: true`，避免继承自 `socks5s` 默认代理的 TLS 标志残留到明文代理上。
- **备份重试退避一致性**：`buildBackup` / `parseBackup` 统一复用 `normalizeRetryBackoffBaseMs`（`Math.floor` 取整、非法值回退 `200`），与 schema 默认值口径一致，防止小数 `retryBackoffBaseMs` 进入配置。

### 行为变化

- **`reset-hits` 仅 POST**：`GET` 等非 `POST` 调用由原来的「静默重置」改为返回 `405`；依赖 `GET` 触发重置的脚本需改为 `POST`。
- **备份保留键拒绝**：含 `__proto__` / `constructor` / `prototype` 键的备份文件导入会被拒绝，导出时这些键被跳过。
- **设为默认代理重置 TLS**：`promoteToDefault` 现在总会写入 `proxyTls` / `proxyTlsRejectUnauthorized`，不再让目标默认代理沿用旧代理的 TLS 状态。

### 验证与质量

- 新增回归用例：`reset-hits` 非 `POST` 返回 405、备份保留键拒绝、`retryBackoffBaseMs` 取整一致、`lastUse.ms` 进入仪表盘平均延迟、首个 407 熔断前即 failover、407 熔断冷却期禁止直连降级、`onSettle` 上报耗时、`contextualIterable` 透传 `next(value)`、`promoteToDefault` 重置 `proxyTls`、畸形自检路由返回 `route-rejected`。
- `npm run verify`：`typecheck`、`build` 与 **646 个用例全绿**（0 失败，相比 v1.5.2 新增 10 条回归用例）。
- `npm pack --dry-run`：**9 个文件**，包版本为 `1.5.3`。
- 本版本沿用 **Schema v5** 配置与备份格式，v1.5.2 与 v1.5.3 可平滑双向升级与回退。

### 安装

桌面版（先完整打开一次桌面版以初始化 profile，再完全退出）：

```sh
dsh plugin --profile desktop add dsh-provider-proxy
```

Web 版：

```sh
dsh plugin --profile web add dsh-provider-proxy
```
