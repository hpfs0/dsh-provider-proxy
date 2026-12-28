# dsh-provider-proxy [![DSH Market](https://raw.githubusercontent.com/2BingLing/dsh-market/master/assets/readme/badge-listed-zh.svg)](https://dsh.market/)

为 **DeepSeek Harness**（`0.2.0-rc.1` – `0.4.x`）提供**按 Provider 独立配置正向代理**的插件。在设置页中为每个已激活的 provider 单独决定是否走代理及目标出口；未启用的 provider 与 DSH 的其他流量保持直连。

支持 **DSH 桌面版** 与 **`dsh web`**（Node `^22.19.0 || >=24.0.0`）。版本变更记录见 [`release_notes/`](./release_notes/)。

## 核心功能

- **精细化独立路由**：每个 provider 持有独立的 undici `dispatcher` 与目标域名规则（`onlyHosts` / `bypassHosts` / `localDirect`），互不串用；默认 fail-closed。
- **多传输与安全认证**：支持 `HTTP`、`HTTPS`、`SOCKS5` 与 **SOCKS5 over TLS**（`socks5s://`，默认严格校验证书）；支持成对认证与密码显隐切换，诊断与日志仅输出无凭据 origin。
- **命名预设与一键导入**：内置默认代理与自定义命名预设；支持粘贴完整代理 URL、一键填充常见客户端（Clash/Mihomo、Clash Verge/Meta、V2Ray/Xray），或从宿主环境变量（`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`）导入地址。
- **主备容灾与智能重试**：支持最多 3 个备用预设按序自动切换（Failover）与主节点恢复切回（Failback）；提供 Full Jitter 指数退避重试（0–3 次），严格限定在连接建立失败及未输出数据的幂等 502/503/504。
- **时延感知调度与三态熔断**：支持 `priority`、`lowest-latency`（EWMA RTT，α = 0.2）、`round-robin`（平滑加权轮询）三种多节点策略；每个端点具备独立的 `Closed / Open / Half-Open` 熔断器，支持全局与单路由/预设/默认代理局部覆盖。
- **搜索 / 推理流量分离**：可为 `web_search` 单独指定 `inherit` / `dedicated` / `direct` / `custom` 策略，绑定失效时拒绝搜索而非静默直连。
- **可观测性与运维控制**：顶部常驻运行监控仪表盘（覆盖率、近 24 小时成功率与平均延迟、推理/搜索请求计数、节点健康与延迟天梯榜）、全局紧急旁路（Bypass All）、可选后台心跳监测、单卡与批量连接自检。
- **配置备份与恢复**：JSON 备份（Schema v5）支持默认脱敏导出与类型校验后整表恢复，兼容历史版本备份导入。

## 安装

### 桌面版

必须**先完整打开一次桌面版**以初始化 profile，然后**完全退出**再执行：

```sh
dsh plugin --profile desktop add dsh-provider-proxy
```

### Web 版

```sh
dsh plugin --profile web add dsh-provider-proxy
```

### 从本地源码安装

直接添加本地克隆目录前需先构建产物（`lib/index.js`、`lib/client.js`）：

```sh
npm install
npm run build
dsh plugin --profile desktop add .
```

安装后重启对应应用。所有配置写入 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`，修改后对新请求即时生效，正在进行中的流不受影响。

## 快速开始

打开 **设置 → Provider 代理**（英文界面为 *Provider Proxy*），界面分为四个页签：

| 页签 | 用途 |
| --- | --- |
| **Provider 列表** | 按卡片或紧凑视图为每个 provider 开关代理、绑定端点、配置域名规则与局部熔断覆盖、执行连接自检；支持状态筛选与一键批量测试 |
| **代理预设** | 管理共享的「默认代理」与命名预设，支持重命名、引用检查与预设级熔断覆盖 |
| **全局设置** | 配置 `localDirect`、`testUrl`、`enableFallbackDirect`、后台心跳、搜索流量分流、重试、调度策略与全局熔断参数 |
| **备份与恢复** | 导出（默认脱敏密码）与导入校验后的完整配置 |

### 常用技巧

- **粘贴完整 URL**：将 `socks5://user:pass@host:1080` 粘贴进任意「IP / 主机」框即可一次性拆解填充并保存。
- **官方上游模板**：对 `openai` / `anthropic` / `google` / `deepseek` 等已知 provider，可在「高级：目标域名规则」中一键追加官方上游域名到 `onlyHosts`。
- **先测试再启用**：关闭的卡片也可填写端点并点击「测试」，验证通过后再打开开关。
- **卡片路由状态**：`走代理`（配置有效，不代表代理可达）、`直连`（未启用）、`配置被拒`（端点或凭据非法，不会走本插件代理，原因见卡片与底部「连接诊断」）。

## 配置参考

### 单 Provider 路由（`providers.<id>`）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `false` | 是否启用代理 |
| `profileId` | `''` | 绑定的命名预设名；非空时优先于 `useDefault` |
| `useDefault` | `false` | 继承顶层 `defaultProxy` 的传输字段 |
| `protocol` | `'http'` | `http` / `https` / `socks5` |
| `host` | `''` | IPv4、IPv6 或 ASCII 域名（不含协议、端口、路径、凭据） |
| `port` | `0` | 1–65535 的整数；`0` 表示未配置 |
| `username` / `password` | `''` | 代理认证凭据，需成对填写 |
| `proxyTls` | `false` | SOCKS5 是否启用 TLS 加密隧道（`socks5s://`） |
| `proxyTlsRejectUnauthorized` | `true` | 是否严格校验 SOCKS5 TLS 证书 |
| `onlyHosts` / `bypassHosts` | `''` | 逗号或空格分隔的目标域名规则，后缀匹配（`bypassHosts` 优先） |
| `testTarget` | `''` | 仅用于本卡片自检的目标 URL |
| `enableProxyFailover` | `false` | 是否启用主备自动切换 |
| `backupProfileIds` | `[]` | 备用预设列表，按序尝试，最多 3 个 |
| `breaker` | 继承 | 可选局部熔断参数覆盖（`threshold` / `cooldownMs` / `sampleSize` / `errorRatePct` 任意子集） |

绑定预设或默认代理时，传输字段与 Failover 配置从该端点继承，`onlyHosts` / `bypassHosts` / `testTarget` 始终保留在卡片自身。

### 顶层全局设置

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `defaultProxy` | 未配置 | 共享默认代理端点（结构同命名预设，含 `breaker` 覆盖） |
| `proxyProfiles` | `{}` | 命名预设字典 |
| `localDirect` | `true` | 本机/内网目标（`localhost`、`127.0.0.0/8`、`::1`、私网段及 IPv4-mapped IPv6）是否直连 |
| `bypassAll` | `false` | 全局紧急旁路：开启后全部直连，不改动任何卡片配置 |
| `enableFallbackDirect` | `false` | 代理连接建立失败时是否自动降级直连（默认关闭，防暴露真实 IP） |
| `testUrl` | `https://api.ipify.org?format=json` | 自检兜底 URL，支持逗号/空格分隔最多 5 个候选 |
| `heartbeatEnabled` | `false` | 是否开启后台定时心跳探测（默认关闭，零额外流量） |
| `heartbeatInterval` | `300` | 心跳间隔（秒），界面提供 60 / 300 / 900 / 1800 |
| `heartbeatConsecutiveFails` | `2` | 连续失败达到该次数标记为「失联」 |
| `searchProxyStrategy` | `'inherit'` | `web_search` 分流策略：`inherit` / `dedicated` / `direct` / `custom` |
| `searchProxyProfileId` | `''` | `dedicated` 策略绑定的预设名；留空则使用 `web-search` 卡片自身端点 |
| `retryAttempts` | `0` | 智能重试上限（0–3，默认关闭） |
| `retryBackoffBaseMs` | `200` | Full Jitter 指数退避基数（ms） |
| `poolRoutingPolicy` | `'priority'` | 多节点调度：`priority` / `lowest-latency` / `round-robin` |
| `breaker` | `{ threshold: 5, cooldownMs: 30000, sampleSize: 6, errorRatePct: 50 }` | 全局熔断器默认参数 |

### 关键机制说明

- **域名规则与归一化**：支持 `*`、`*.example.com` 与后缀匹配（`example.com` 覆盖子域），忽略大小写；自动归一化全角逗号、尾点、连续点与 `.*`。带协议、路径、端口或非法通配符的条目会被标出为死条目。
- **故障切换与降级边界**：仅对可证明未到达上游的连接失败（如 `ECONNREFUSED`、`ETIMEDOUT`、`ConnectTimeoutError`、CONNECT 隧道拒绝）以及可重放请求执行切换或降级。`ECONNRESET`、调用方超时与不可重放流不会重发；**HTTP 407（含 CONNECT 407）优先切换健康备用，绝不触发直连降级**。
- **熔断器继承顺序**：主节点为 `全局 → 端点预设 → 路由覆盖`；备用节点为 `全局 → 路由级覆盖 → 备用预设自身覆盖`。`Open` 冷却期内零外呼快速失败；`Half-Open` 严格单试点探测；手工自检成功仍可立即复位 `Open` 状态。
- **自检目标优先级**：卡片 `testTarget` → 适配器发布的上游 `baseURL` → 顶层 `testUrl`。`2xx`/`4xx`（非 407）均视为已达上游，`407` 与 `5xx` 归类为代理或上游异常。自检遵循与真实流量一致的代理/直连判定，相同配置 3 秒内返回缓存。
- **搜索分流**：`inherit` 沿用 `web-search` 卡片；`dedicated` 强制走指定预设（预设缺失或异常时拒绝搜索）；`direct` 强制直连；`custom` 完全交给 `web-search` 卡片及其域名规则。

## 工作原理

DeepSeek Harness 未提供按单个 provider 注入 HTTP transport 的官方 API，因此插件通过以下机制实现隔离路由：

1. 拦截 `llm/stream` waterfall 读取 `options.provider`（搜索流量通过包裹 `ctx.web.search` 进入保留路由 `web-search`）。
2. 为每个启用路由维护独立的 undici `ProxyAgent` / `Socks5ProxyAgent`，并通过 `AsyncLocalStorage` 将选中作用域绑定到请求的惰性流迭代过程（`next` / `return` / `throw`）。
3. 通过一层极薄的 `globalThis.fetch` 包装把对应 `dispatcher` 传入请求；作用域之外及调用方已自带 `dispatcher` 的请求保持原生行为。
4. 配置变更执行 `rebuild` 时，未变化的路由直接复用原 `RouteEntry` 与 keep-alive 连接池，仅退役被替换或移除的旧连接。

## 安全与已知限制

- **凭据明文存储**：代理密码随配置以明文写入 `cordis.patch.yml`；日志与诊断响应仅暴露不含凭据的 origin。
- **认证成对填写**：用户名与密码需同时填写或同时留空（纯空白视为未填），暂不支持空密码认证代理。
- **SOCKS5 实验性 API**：底层依赖 `undici` 内置的 `Socks5ProxyAgent`（含 `proxyTls`），目前为 *Experimental* 状态。
- **搜索与抓取边界**：`web_search` 支持代理路由；`web_fetch` 使用 `undici` 进程级 env `dispatcher`，需通过 `HTTP_PROXY` / `HTTPS_PROXY` 等环境变量控制。
- **辅助模型路由（DSH `0.4.x`）**：DSH `0.4.x` 的辅助模型任务（如标题生成、思维链翻译、Auto-review 等）按各自选定的 `provider` 独立匹配本插件的代理规则。若主模型与辅助模型使用不同 `provider`（例如辅助任务默认回落至 `deepseek-account`），需分别为对应 `provider` 配置代理。
- **DNS 与分流**：命中 `bypassHosts` 或 `localDirect` 的目标由本机解析直连，SOCKS5 下会经过本机 DNS。
- **不支持项**：不支持 PAC、不读取系统代理、不改写 provider `baseURL`；绕过 `globalThis.fetch` 自行建连的上游不受控。
- **管理端点鉴权**：`/dsh-provider-proxy/*` 依赖 DSH `webServer` 自身的访问边界，建议仅绑定 loopback。
- **CLI `dsh web` 只读差异**：在提供 `settingsScope` 而非 `configForms.get(ns).mutate` 的组合下，设置页仅作只读展示与诊断，请使用桌面版修改配置。

## 验证与开发

### 验证代理生效

最可靠的方式是在代理端查看请求日志，或临时将端口改为未监听端口——若报错为 `ECONNREFUSED 127.0.0.1:<端口>`，即证明流量经由代理发起。

### 开发命令

```sh
npm run typecheck  # TypeScript 类型检查（src/）
npm run build      # 构建 lib/index.js 与 lib/client.js（lazy-CJS factory）
npm test           # 运行 tests/*.test.ts
npm run verify     # 依次执行 typecheck、build、test
```

`lib/` 为构建产物，不纳入版本库。CI（`.github/workflows/verify.yml`）在每次 push 与 PR 上执行 `npm run verify`。

## 发布

```sh
npm run verify
npm pack --dry-run
npm version patch   # 或 minor / major
git push --follow-tags
```

发布说明位于 [`release_notes/`](./release_notes/)，以 `RELEASE_NOTES_<version>.md` 命名。

## License

[MIT](./LICENSE)
