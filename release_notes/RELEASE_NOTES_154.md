## v1.5.4 (DeepSeek Harness 0.4.x Compatibility)

v1.5.3 之后的兼容性与维护补丁版本：针对 DeepSeek Harness `v0.4.0-rc.1`（及即将发布的 `0.4.0` 正式版 / `0.4.x`）完成源码级差异评审与 `cordis@4.3.0` 挂载验证，扩展兼容性版本范围并同步文档、开发依赖与 CI 测试矩阵（**Schema v5 不变**，无需迁移配置或备份格式）。

### 兼容性评估与变更

- **扩展 `engines.dsh` 与 `dsh.engines.dsh` 范围**：由 `>=0.2.0-rc.1 <0.4.0` 调整为 `>=0.2.0-rc.1 <0.5.0-0`。
  - 在 `dsh-app-boot` 使用的 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` 规则下，旧范围虽放行 `0.4.0-rc.1`，但会拦截 `0.4.0` 正式版及后续 `0.4.x`。
  - 新范围覆盖 `0.2.x`、`0.3.x`、`0.4.0-alpha.*`、`0.4.0-rc.*`、`0.4.0` GA 及全部 `0.4.x`，并准确排除 `0.5.0` 预发布与正式版（与 `peerDependencies` 的 `-0` 约定一致）。
- **评审结论（`0.3.0-rc.5` → `0.4.0-rc.1`）**：核心接缝 `llm/stream` waterfall、`ctx.llm.listProviders()` / `listConfigurableProviders()`、`ctx.web.search`、`webServer.register`、`settings.section` 插槽、`ConfigForm.mutate` 拒绝契约、`window.__ModuleLoader__.load` 与 `dsh.client` 清单格式均保持向后兼容；`@deepseek-ai/cordis` `~4.3.0` 已被现有 `peerDependencies` 覆盖；`dsh-http-proxy` 仍为进程级环境代理库且锁定 `undici@8.12.4`。
- **同步 `tests/packaging.test.ts`**：对齐 `engines.dsh` 与 `dsh.engines.dsh` 断言正则。

### 维护与文档

- **对齐开发依赖**：`devDependencies["@deepseek-ai/schemastery"]` 由 `~3.20.0` 升级至 `~3.21.0`（与 DSH `0.4.0-rc.1` 对齐；源码对比无代码变更，运行时仍优先复用宿主副本）。
- **更新 README**：兼容版本描述更新为 `0.2.0-rc.1` – `0.4.x`，并补充 DSH `0.4.x` 辅助模型（标题生成、思维链翻译、Auto-review 等）按各自选定 `provider` 独立匹配代理规则的说明。
- **扩展 CI 矩阵**：[.github/workflows/verify.yml](../.github/workflows/verify.yml) 增加 Node `24` 测试矩阵（与 `22.20.0` 并行，同时覆盖 `engines.node` 下限与 DSH `0.3.x`/`0.4.x` 的 Node 24 运行时）。

### 已知限制

- DSH `0.4.x` 的辅助模型任务若与主模型分属不同 `provider`（例如默认回落至 `deepseek-account`），需分别为对应 `provider` 配置代理。
- 本版本已完成基于 `cordis@4.3.0` 与 `0.4.0-rc.1` 源码包契约的校验，尚未在完整 DSH `0.4.0-rc.1` 桌面版 / `dsh web` 进程中执行端到端 UI 冒烟。

### 验证与质量

- `engines.dsh` semver 边界校验：按 `{ includePrerelease: true }` 验证 11 个版本边界全部符合预期（`0.1.7-rc.2` 与 `0.5.0-alpha.1` / `0.5.0-rc.1` / `0.5.0` 被拒绝，`0.2.0-rc.1` 至 `0.4.99` 全部通过）。
- `cordis@4.3.0` 冒烟：验证插件挂载（含 `heartbeatEnabled: true` 且未注入 `timer` 守卫）、`ctx.web.search` 包裹与卸载还原、`llm/stream` 拦截与可选 `ctx.get('configForms')`。
- `npm run verify`：`typecheck`、`build` 与 **646 个用例全绿**（0 失败）。
- `npm pack --dry-run`：**9 个文件**，包版本为 `1.5.4`。
- 本版本沿用 **Schema v5** 配置与备份格式，v1.5.3 与 v1.5.4 可平滑双向升级与回退。

### 安装

桌面版（先完整打开一次桌面版以初始化 profile，再完全退出）：

```sh
dsh plugin --profile desktop add dsh-provider-proxy
```

Web 版：

```sh
dsh plugin --profile web add dsh-provider-proxy
```
