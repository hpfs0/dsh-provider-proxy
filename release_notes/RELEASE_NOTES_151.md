## v1.5.1 (Reliability, DeepSeek Harness 0.3.x Compatibility & Performance Fixes)

v1.5.0 之后的可靠性修复、DeepSeek Harness 0.3.x 兼容性适配与性能/生命周期优化补丁版本：围绕单路由熔断覆盖与备用链指纹、5xx/407 熔断切换、直连搜索监控隔离、DSH 0.3.0-rc.2 写入拒绝契约，以及前端渲染与自检连接池开销进行了全面修补与回归加固（仍沿用 Schema v5）。

### 修复与兼容

- **单路由熔断覆盖、局部继承与 v5 备份持久化**：
  - 允许 `providers.<id>.breaker` 独立覆盖全局或预设熔断参数，并在 `ProviderProxyRoute` / `schema-defaults` 中支持部分字段继承（不再以默认值覆盖未填写项）。
  - `backup` v5 导入与导出完整持久化并校验单路由局部/全部 `breaker` 覆盖。
- **熔断切换、结算一致性与故障节点排序**：
  - 修复 5xx（含 502/503/504）或代理认证失败（HTTP 407）触发熔断进入 `Open` 后无法正确切换到健康备用节点以及 `onSettle` 遗漏 407 的问题。
  - `lowest-latency` 策略为连续失败节点增加迟滞惩罚权重，并在节点不再被配置引用后从 `latencyTracker` 中清理陈旧统计，防止幽灵统计残留。
- **直连 `web.search`、备用预设指纹与观测窗口修正**：
  - 区分直连搜索结算（`direct: true`），阻止直连结果误清除 `web-search` 代理心跳的不可达告警，并避免直连统计混入仪表盘代理成功率/延迟。
  - 将已解析的备用预设端点与 TLS 配置纳入 `routeFingerprint` 与 `routeCheckIdentity`，修改备用预设时同步失效旧路由令牌并清空残留 `lastUse` 与退役节点状态。
  - `buildNodesSnapshot` 在多个路由共享同一 `proxyOrigin` 时优先应用路由级 `breaker` 覆盖，并跳过对已注册节点的冗余快照查询。
  - `inObservabilityWindow` 容忍跨机器时钟偏差，防止浏览器端时钟略慢于宿主时丢弃 24 小时内的 `lastUse` 与 `heartbeat` 样本。
- **UI 边界与 DeepSeek Harness 0.3.x 兼容性**：
  - 支持将熔断错误率阈值 `errorRatePct` 设为 `0`，修复清空/聚焦编辑 `cooldownSec` 时的输入校验与亚秒级冷却精度丢失问题，并在备份恢复时取消待执行的防抖写入。
  - 对齐 DSH `0.3.0-rc.2` 客户端 `ConfigForm.mutate` 返回 `false` 的写入拒绝契约（触发错误横幅并回滚草稿）。
  - 将 `engines.dsh` 与 `dsh.engines.dsh` 兼容范围放宽至 `>=0.2.0-rc.1 <0.4.0`，同步更新 `undici`（`^8.12.4`）与 `@deepseek-ai/schemastery`（`~3.20.0`）依赖范围。

### 性能优化

- **前端渲染与轮询生命周期优化**：[src/client.ts](src/client.ts) 每次渲染顶部统一预计算 `mergedConfigured`、`rowRouteState`、`effectiveConfigured` 与 `effectiveProblems`，将多趟列表过滤合并为单次遍历；通过 `React.useEffect` 卸载清理函数立即清除 `catalogPoll` 定时器并释放 `catalogueSetter` 闭包引用。
- **自检临时路由精简**：[src/index.ts](src/index.ts) 的 `runSelfCheck` 临时构造试测路由时传入 `includeStandbyDispatchers: false`，跳过初始化无用的备用节点连接池。

### 行为变化

- **直连搜索不再重置代理心跳**：当 `searchProxyStrategy === 'direct'` 或开启全局旁路走直连时，直连搜索成功仍更新搜索卡片最近一次记录，但不再重置代理通道的 `heartbeatStates`。
- **修改备用预设立即刷新故障切换状态**：编辑任一备用预设的地址、端口或认证信息后会立即失效依赖它的路由令牌与历史切换记录。
- 本版本沿用 **Schema v5** 配置与备份格式，v1.5.0 与 v1.5.1 可平滑双向升级与回退。

### 已知限制

- 熔断器与 EWMA 时延状态保存在宿主进程内存，插件重载或 DSH 重启后重新累积。
- 本版本基于 DSH `0.2.0-rc.1` ~ `0.3.x` 协议合约与测试替身验证（详见适配说明与包清单）。

### 验证与质量

- `npm run verify`：完整 `typecheck`、`build` 与 **619 个用例全绿**（0 失败，相比 v1.5.0 新增 14 条回归与性能测试）。
- `npm audit --omit=dev --audit-level=high --registry=https://registry.npmjs.org/`：0 漏洞（`undici`）。
- `npm pack --dry-run`：**9 个文件**，包版本为 `1.5.1`，无多余产物入包。

### 安装

桌面版（先完整打开一次桌面版以初始化 profile，再完全退出）：

```sh
dsh plugin --profile desktop add dsh-provider-proxy
```

Web 版：

```sh
dsh plugin --profile web add dsh-provider-proxy
```
