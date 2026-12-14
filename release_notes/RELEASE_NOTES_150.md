## v1.5.0 (HA Part 2: Latency-Aware Routing & Circuit Breaker)

高可用下半版本：在 v1.4.x 主备故障切换与请求级重试的安全边界之上，引入基于 EWMA 的动态时延感知调度、平滑加权轮询与三态网络熔断器，同步升级备份 Schema 至 `version: 5` 并补齐无障碍提示与跨版本回归矩阵。

基于 `v1.4.2` 基线，备份文档从 `version: 4` 升级到 `version: 5`，minor 级发布。

### 新特性

- **动态时延感知与多节点负载均衡（N27）。**
  - 为每个代理端点维护 EWMA RTT（$\alpha = 0.2$，$RTT_{\text{new}} = 0.2 \times RTT_{\text{measured}} + 0.8 \times RTT_{\text{prev}}$），综合真实转发请求、连接自检与后台心跳探测延迟计算节点健康分与推荐度。
  - 新增全局调度策略 `poolRoutingPolicy`：`priority`（默认，严格主备顺序）、`lowest-latency`（优先探索未测节点一次后按最低 EWMA 时延择优并平滑应对延迟突增）、`round-robin`（在健康节点间执行 Nginx 风格平滑加权轮询）。
  - 仪表盘扩展 **「节点健康与延迟天梯榜」**（节点名称、端点、EWMA 延迟、连通状态、健康分/推荐度与流量占比）；启用主备故障切换的卡片提供一键切换调度策略按钮，重置计数时同步清零节点流量占比统计。
- **网络熔断器与雪崩防护（N28）。**
  - 为每个代理端点绑定独立的 `Closed / Open / Half-Open` 三态熔断器（`breaker` 默认：`threshold: 5`、`cooldownMs: 30000`、`sampleSize: 6`、`errorRatePct: 50`）。
  - 窗口内连续失败 $\ge 5$ 次，或样本 $\ge 6$ 次且错误率 $> 50\%$ 时进入 `Open`；冷却期内不发起任何真实 TCP/TLS 外呼，按「跳过到健康备用节点 $\rightarrow$ 开启 `enableFallbackDirect` 且可重放时直连降级 $\rightarrow$ 抛出 `CIRCUIT_OPEN`」链条快速失败。
  - 冷却到期后进入 `Half-Open` 仅放行 1 个试点请求（并发请求继续快速失败）；试点成功复位 `Closed`，失败则重置冷却退回 `Open`。
  - Host 在状态流转时发布 `dsh-provider-proxy/circuit-breaker` 事件；仪表盘顶部警示灯与横幅、卡片徽章同步显示 `[已熔断（冷却中 Ns）]` / `[半开探测中]`，严格隔离于心跳监测的 `心跳失联` 术语。
- **高可用治理、备份 v5 与无障碍完善（N30）。**
  - `BACKUP_VERSION` 由 4 升至 **5**，新增 `poolRoutingPolicy` 与 `breaker` 序列化及严格校验（`version > 5`、非法策略枚举或越界熔断参数一律明确拒绝，不静默降级）。
  - 100% 向后兼容 0.8.0（无 `version`）/ v1 / v2 / v3 / v4 历史文件导入并按安全默认值补齐。
  - 补全天梯榜 `region` / `<th scope="col">`、策略按钮 `aria-pressed`、熔断参数 `aria-describedby` 与 EN/ZH 词典键一致性和术语隔离。

### 维护

- **移除陈旧的 `dsh-client-runtime` client inject 声明**：`@deepseek-ai/dsh-client-runtime` 自 `0.1.1-rc.2` 后已无发布版本，DSH `0.2.3` 的客户端模块图会安全跳过未知 inject。保留 `dsh-client-connection` 与 `dsh-client-ui-settings` 两个实际载体，插件 client 加载顺序与设置页注册不受影响。

### 行为变化（调度策略与熔断语义）

- **调度策略影响主备选择顺序。** 当 `poolRoutingPolicy` 设为 `lowest-latency` 或 `round-robin` 且 `enableProxyFailover: true` 时，健康备用节点可直接参与正常流量分发（不会触发「故障切换接管」告警横幅）；仅在主节点连接失败或处于冷却/熔断期间切往备用节点时才计入接管告警。默认仍为 `priority`，既有配置行为完全不变。
- **熔断开启期间跳过对坏节点的重试与建连。** 节点处于 `Open` 状态时，N29 重试与正常建连均不会触达该节点，直接快速失败并计为 `CIRCUIT_OPEN`（或在允许时转移至健康备用节点或直连降级）；手工连接自检成功可立即恢复健康记录。
- **备份文件变为 `version: 5`。** 1.4.x 及更早版本会明确拒绝 v5 文件；如需降级回 1.4.x，请提前导出一份 v4 兼容备份。

### 已知限制

- **熔断与 EWMA 状态保存在宿主内存**：插件重载或 DSH 重启后，熔断器与节点时延统计会按未测量状态重新累积，不做跨进程持久化。
- **备用节点仍不做主动可达性探测**：节点健康度由真实请求、连接自检与后台心跳共同驱动；`priority` 策略下备用节点仅在主节点连接失败或熔断冷却期间接管。
- **v5 备份无法被 v1.4.x 及更早版本导入**：降级前请先导出一份 v4 兼容备份。

### 升级与迁移

1. 升级前建议在桌面版或 `dsh web` 的备份页导出一份现有 v4 备份。
2. 既有 v1.4.x 配置无需手工修改：`poolRoutingPolicy` 默认补齐为 `'priority'`，`breaker` 默认补齐为 `{ threshold: 5, cooldownMs: 30000, sampleSize: 6, errorRatePct: 50 }`。
3. **v5 降级注意**：`version: 5` 备份无法被 v1.4.x 及更早版本导入，降级前请先保留一份 v4 兼容备份。

### 验证与质量

- `npm run verify`：完整 `typecheck`、`build` 与 **605 个用例全绿**（0 失败），包含 `tests/latency-routing.test.ts`、`tests/circuit-breaker.test.ts`、`tests/backup.test.ts` 与 `tests/client.test.ts` 回归矩阵。
- `npm audit --omit=dev --audit-level=high --registry=https://registry.npmjs.org/`：0 漏洞（`undici`）。
- `npm pack --dry-run`：**9 个文件**，包版本为 `1.5.0`，无多余产物入包。

### 安装

桌面版（先完整打开一次桌面版以初始化 profile，再完全退出）：

```sh
dsh plugin --profile desktop add dsh-provider-proxy
```

Web 版：

```sh
dsh plugin --profile web add dsh-provider-proxy
```
