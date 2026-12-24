## v1.5.2 (Proxy Tunnel Errors, Breaker Concurrency & Performance)

v1.5.1 之后的可靠性、熔断并发安全与性能优化补丁版本：集中修复评审发现的代理隧道错误误判、熔断器并发竞态、前端轮询与统计隔离漏洞，并优化连接池复用与前端渲染开销（**Schema v5 不变**，无需迁移配置或备份格式）。

### 修复

- **代理 407 与 CONNECT 隧道故障切换、重试与分类**：
  - 识别 undici `ProxyAgent` 的真实抛错形态（HTTP 目标的 `InvalidArgumentError("Proxy Authentication Required (407)")`、HTTPS CONNECT 拒绝的 `RequestAbortedError("Proxy response (<code>) !== 200 when HTTP Tunneling")` 以及 `ProxyConnectionError`/`SecureProxyConnectionError`），此前它们被当作普通不可重放错误直接抛出，需连续失败打满阈值熔断后才能切换。
  - 代理认证失败（HTTP 407）不再对同一代理做 N29 重试，而是在可重放时立即切换健康备用节点；同时明确禁止 407 触发 `enableFallbackDirect` 直连降级（主节点返回 407 后即使备用节点不可达也不再降级直连，防止绕过需要认证的代理泄露流量）。
  - HTTPS 目标的代理 CONNECT 502/503/504 与隧道连接失败按代理侧故障立即进入候选切换（幂等请求仅对 5xx/429 按策略重试，400/403/404 等直接切换备用），`lastUse`、自检与心跳诊断统一记录 `HTTP_<code>`（如 `HTTP_407`）。
  - 自检分类新增 `ConnectTimeoutError`（超时）、`ProxyConnectionError`/`UND_ERR_PRX_CONN`（`proxy-unreachable`）、CONNECT 非 200（5xx 判 `proxy-unreachable`），代理侧连接失败与 407 一样提前终止候选目标遍历，不再对多个目标重复打坏节点或重复累计延迟失败。
- **熔断器并发安全、重试复检与覆盖继承**：
  - 非探测的在途请求在熔断器已 `Open` 或处于 `Half-Open` 时的迟到结果（成功或失败）不再误关闭熔断器、重置冷却或清空窗口；引入探测代际令牌（permitToken），过期探测的结果与 `releaseProbe` 不影响当前探测或已恢复的 `Closed` 状态，保证 Half-Open 严格单试点且不误伤手工自检恢复。
  - N29 重试退避结束后重新检查目标节点熔断状态：若退避期间该节点因并发请求进入 `Open`，立即放弃外呼并按熔断快速失败链切换/降级，保证 `Open` 期间零 TCP 外呼。
  - 单路由 `breaker` 覆盖现在通过 `routeBreakerOverride` 继承到无自定义 `breaker` 的备用节点（备用节点自己的预设 `breaker` 仍优先），并在 `hasHealthyStandby` 计算与健康天梯榜中同步生效；天梯榜对共享 `proxyOrigin` 的节点按优先级（路由覆盖 > 端点预设 > 备用预设）合并，不再被后注册的预设/备用参数覆盖。
- **直连搜索隔离、目录轮询与错误展示**：
  - `fetchCatalog` 保留 `lastUse.direct`：直连 `web.search` 结果不再被前端计入代理成功率指标，卡片最近一次记录明确标注 `[直连]`。
  - 移除目录轮询基于渲染时间戳的「21s 未渲染即自停」逻辑（连续失败的轮询不触发 setState 重渲染，此前会导致 Host 短暂故障约 30s 后轮询永久停摆），保留 `useEffect` 卸载立即清理定时器与闭包，并兼容 React StrictMode 重复挂载时重新绑定 `catalogueSetter`。
  - 降级直连后若仍然失败，卡片「最近一次」显示真实的失败错误码，而不是被「已降级直连」提示掩盖。
  - `secretsFromOps` 递归收集字典写入中嵌套的 `password` 字段，防止预设重命名/整字典写入失败时宿主回显内容泄露密码。
  - 专用搜索路由的 `presetReady` 同时校验预设 `profileId` 与完整 `routeCheckIdentity`：在 `loader/volatile-update` 重建落地前修改了预设的地址/凭据时，搜索会被短暂拒绝（提示「正在生效」）而绝不走旧端点。
- **畸形配置隔离与 UI 完整性**：
  - 手改配置文件若写入非法 `protocol`/`port` 类型，`buildRouteEntry`/`createProxyTable` 与 `routeFingerprint` 不再抛出 `ValidationError` 中断整张表：畸形预设仅拒绝绑定它的路由、畸形备用预设单独跳过、畸形顶层 `defaultProxy` 仅拒绝 `useDefault` 路由，其余正常路由继续转发。
  - 前端 `view()` 补齐 `breaker` 字段，保持与 `RouteValue` 类型一致。
  - 设置页在卡片「高级」、预设卡片和默认代理块新增「熔断参数覆盖（当前作用域）」编辑器：每个字段留空即继承上级（占位符实时显示继承值），支持一键恢复继承；并统一走对应作用域 `bind` / `bindDefault` / `bindProfile`，确保防抖期间不回弹、多字段合并保存、重置取消挂起写入且点击「测试」前自动 flush。

### 性能优化

- **rebuild 连接池复用**：`createProxyTable` 支持按 `routeEntryBuildKey`（传输端点、实际继承后的备用预设端点、域名规则、`localDirect`、`bypassAll`、自检目标与熔断覆盖，且仅对 `useDefault` 路由计入 `defaultProxy`）对比上一代构建键；未变化的路由直接复用原 `RouteEntry` 与热连接池，rebuild 只退役被替换或移除的路由 dispatcher。修改单个卡片或全局无关参数不再打断其它 provider 的 keep-alive 连接。
- **状态容器有界清理**：SWRR 权重状态改按「逻辑路由池 + 策略」（`\u0000` 分隔）键控，并在 `deleteStats` 时同步清理关联池成员；路由在禁用状态下修改/删除端点时也会清理旧 origin 残留的熔断器与延迟统计，避免重新启用时带出陈旧状态。
- **前端渲染惰性子树**：`failover` 解析预计算并入 `rowRouteState`（每行每帧只计算一次），卡片树、紧凑行与端点表单按当前 `viewMode` 与展开状态惰性构造，不再为未显示的分支白建 React 元素与闭包。

### 行为变化

- **407 绝不直连降级**：此前部分形态（若返回 407 响应对象）会按通用故障进入直连降级；现在 HTTP 407 一律视为代理凭据错误，优先切换健康备用，无可用备用或备用不可达时均直接报错。
- **非探测结果不关闭熔断器**：手工自检仍可通过 `circuitBreaker.recordSuccess(nodeKey, cfg)`（不传 permit 参数）立即恢复已 `Open` 的熔断记录；真实转发中熔断打开前发出的在途请求不再具备关闭已熔断电路的权限。

### 验证与质量

- 新增代理 407/CONNECT 502-504/403 真隧道故障切换与直连阻断测试（`tests/proxy-error.test.ts`）、熔断并发代际与手工恢复测试、轮询连续失败推进时钟自愈测试、嵌套密码脱敏测试、畸形预设隔离测试、rebuild 连接池复用与继承备用键失效测试、局部熔断覆盖 UI 多字段合并与 flush 测试。
- `npm run verify`：`typecheck`、`build` 与 **636 个用例全绿**（0 失败，相比 v1.5.1 新增 17 条回归用例）。
- `npm pack --dry-run`：**9 个文件**，包版本为 `1.5.2`。
- 本版本沿用 **Schema v5** 配置与备份格式，v1.5.1 与 v1.5.2 可平滑双向升级与回退。

### 安装

桌面版（先完整打开一次桌面版以初始化 profile，再完全退出）：

```sh
dsh plugin --profile desktop add dsh-provider-proxy
```

Web 版：

```sh
dsh plugin --profile web add dsh-provider-proxy
```
