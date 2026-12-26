# dsh-blackhole

[English](README.md) | **简体中文**

默认使用 DSH 官方压缩；需要时，在设置页手动选择三种本地编译器。`recall` 只在本地模式注册。

## 开始使用

需要 DSH `>=0.2.2-rc.1 <0.3.0` 和 Node `^22.19 || >=24`。

```bash
# 桌面端
dsh plugin --profile desktop add https://github.com/Asaiuta/dsh-blackhole/releases/download/v0.5.1/dsh-blackhole-0.5.1.tgz
# Web 端
dsh plugin --profile web add https://github.com/Asaiuta/dsh-blackhole/releases/download/v0.5.1/dsh-blackhole-0.5.1.tgz
```

加载插件后，打开 **设置 → 上下文压缩**。无需修改 YAML，初始选择就是官方压缩。

| 模式 | 摘要来源 | recall 工具 |
|---|---|---|
| 官方压缩（默认） | 直接调用已安装 DSH 的官方摘要实现 | 不注册 |
| VCC 摘要 | 本地保留目标、约束、进展和原文地址 | 注册 |
| 逐字台账 | 本地保留事实、要求和写入时间线 | 注册 |
| 结果索引 | 本地保留工具结果地址与诊断 | 注册 |

三种本地模式不调用模型。官方模式按 DSH 策略调用摘要模型，使用原有提示词、`modelPolicies`、工具历史、保留区间及溢出恢复机制。

切换从下一次压缩生效，正在进行的摘要使用它开始时选定的模式。手动选择会保存并跨重启保留；选择“恢复官方压缩”即可返回默认方式。相同状态目录的宿主与各预设引擎在同一进程内共享选择。

本包不注册 `/blackhole-mode` 或 `/blackhole-recall` 命令。DSH 自带的 `/compact` 仍由官方插件提供。所有模式切换都在设置页完成。

## 从旧版本升级

- 原配置中的 `format`、`fallbackMode`、`fallbackToLlm`、`endpoints` 等旧路由字段仍可加载，但不再决定压缩模式。
- 旧 `runtime-mode.json`（含会话格式覆盖）不会启用本地压缩。首次升级默认回到官方机制，需要本地模式时在设置页重新选择。
- 新选择写入 `stateDir/compaction-mode.json`；未指定 `stateDir` 时使用 `$DSH_HOME/plugins/dsh-blackhole/state`，`DSH_HOME` 默认 `~/.dsh`。不会改写宿主 YAML。
- 旧自定义 preset 中的 `dsh-blackhole/commands` 行可以保留，它现在为空插件，不注册任何命令。
- 默认引擎不再发起远端 Responses 压缩，也不发布 `responsesCompactionReplay` 服务。历史远端状态文件不会被自动删除或重放。协议工具与离线差分测试仍保留供研究使用。

升级不会重新生成既有 checkpoint。原始会话事件仍由 DSH 保存；切换模式只影响后续压缩与工具可用性。

## 本地模式下回读原文

启用任一本地模式后，模型可以调用 `recall`：

```json
{"query":"parser","mode":"hybrid","scope":"lineage","limit":5}
```

| 查询 | 用途 |
|---|---|
| 普通文本或 `/pattern/flags` | 关键词或显式正则搜索 |
| `#N` | 展开持久事件序号 N |
| `#N:path`、`#N:path:full` | 读取文件操作内容 |
| `#N:path:offset:limit` | 文件操作内容按行分页 |
| `mode: "touched"` | 列出发生 Write/Edit 的路径 |

每次响应最多 50 KB；搜索预览有界，省略的内容通过序号或文件分页回读。切换本地格式不会重复注册工具；切回官方模式立即注销。回读只访问当前 DSH session 的持久事件。

## 配置预算

与新版 dsh-forge 配合时，本地模式会保留持久回执中的批次、任务、操作与回读地址。Forge 编辑程序可通过 `#N:path:full` 回读；请求记录不等于写入成功。跨轮预算、验证状态及 HarnessMM 接续边界见 [Forge 适配说明](docs/forge-integration.md)。

模式由设置页决定。原有官方策略字段直接复用已安装 DSH 的配置 schema，本地预算仅在选择本地模式后生效，例如：

```yaml
dsh-blackhole:
  auto: true
  compileMaxTokens: 8192
  checkpointScale: 0.1
  checkpointCap: 65536
  textTokens: 512
  userTextTokens: 1024
  toolCallTokens: 128
```

Desktop/web 的压缩后端位于 preset 的 compaction 组，headless/SDK 使用宿主层。Bundle 保留官方预设的其余工具和策略，只替换压缩引擎并添加条件 recall、设置接口。完整 preset 配置会整体替换，因此 DSH 升级后应运行基线检查。

设置接口为 `GET /blackhole-mode/state`、`GET /blackhole-mode/preview` 和 `POST /blackhole-mode/mode`。POST 请求体只接受 `{"mode":"native"}`，或将值换为 `blackhole`、`ledger`、`index`。预览由真实本地编译器生成，不调用模型。

## 开发与验证

```bash
pnpm install
pnpm run check
# Windows 自定义安装路径：
node scripts/check-preset-baseline.mjs --asar "F:/DSH-NEXT/DSH NEXT/resources/app.asar"
```

`check` 包含类型检查、构建、23 组离线回归与 preset 基线检查。回归覆盖官方请求等价性、旧状态迁移、模式持久化、多工具注册表联动、失败回滚、HTTP 接口、压缩预算、跨轮保留、recall 和 Forge 适配。未发现本机 DSH 安装时，preset 检查会明确报告跳过。

本地算法的历史差分、质量实验与适用边界见 [tests/equivalence](tests/equivalence) 和 [experiments](experiments)。可回读不代表所有细节都会保留在 checkpoint 中。

## 许可

MIT。许可及第三方署名见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。
