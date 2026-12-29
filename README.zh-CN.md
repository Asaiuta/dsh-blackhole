# dsh-blackhole

[English](README.md) | **简体中文**

默认使用 DSH 官方压缩；需要时，在设置页手动选择三种本地编译器。`recall` 在本地模式或启用 OM 时注册。

> `0.6.0-dev.5` 是适配 DSH 0.4.0-rc.1 的预发布版，包含 0.6 的观察记忆（OM）候选功能（默认关闭）。

## 开始使用

需要 DSH `>=0.4.0-rc.1 <0.5.0` 和 Node `^22.19 || >=24`。

```bash
# 桌面端
dsh plugin --profile desktop add https://github.com/Asaiuta/dsh-blackhole/releases/download/v0.6.0-dev.5/dsh-blackhole-0.6.0-dev.5.tgz
# Web 端
dsh plugin --profile web add https://github.com/Asaiuta/dsh-blackhole/releases/download/v0.6.0-dev.5/dsh-blackhole-0.6.0-dev.5.tgz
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

## 按轮次压缩与摘要模型

**压缩设置** 默认跟随各预设。保存后，所有预设从下次压缩起使用这组设置，原 YAML 文件保持不变。点击「恢复预设值」可清除自定义设置，保留当前压缩方式。

`roundInterval` 默认 `0`，禁用按轮触发。设为 N 后，累计 N 个有真实 step 且以 `completed` / `max-tokens` 结束的 DSH 执行轮，在下一轮首个已接受的非空请求前压缩。工具 step、空转、拒绝、错误、取消及 fork 合成闭合不单独计轮。`retainRounds` 默认 `1`，仅轮次触发时保留最近 R 个完整已结束轮及当前轮；无安全区间时跳过。官方压力、模型切换及 overflow 保留自己的规则，`auto: false` 禁止新增自动触发，手动 `/compact` 不变。

周期从持久日志重建；实际落地的检查点替换重置周期，失败摘要不推进水位。恢复同一 session 保留周期；fork 从子会话自身边界计新轮，仍可压缩继承的旧历史。

摘要模型为空时继承各预设的官方摘要目标及 `modelPolicies`；自定义 provider/model/输出上限只影响官方模式，并覆盖静态摘要目标。三种本地模式不调用模型。目录仅作建议，允许输入提供方支持但未列出的模型 ID。已开始的摘要使用原快照。

自定义路径按需加载打包的官方 helper，复用原提示词及工具历史；默认路径仍直接调用已安装 DSH 的实现。窗口信息已知时做消息、工具、提示词预留及输出预算估算；未知时继续原调用，不表示通过了容量检查。没有隐式备用模型或分批摘要，估算也不保证提供方接受。

覆盖配置写入 `stateDir/compaction-settings.json`。无覆盖时，`roundInterval` / `retainRounds` 可配置在实际引擎行；Desktop/web 的引擎在 preset 内，不能只改 host。

### 按轮压缩如何复用前缀

仅在本地模式已开启按轮压缩、且 OM 关闭时，引擎会保留连续的旧检查点，只替换它们之后已完成的区间。一个基础检查点最多接三段增量；下一次触发、旧段超过 `frozenPrefixTokens`、命中用户撤销或目标变化时合并。`frozenPrefixTokens` 默认等于本地基础预算（通常为 8192），设 `0` 每次全量合并。它约束**保留下来的旧段**，新段单独受检查点预算限制。手动、压力和 overflow 压缩仍由 DSH 选择原有范围。

Native 向摘要模型重放完整选区。若旧检查点含 OM，只在末尾追加纠正与撤销指令；清理模型复制的记忆区后，按持久化已确认的账本重新投影，不改写原始模型输出。`compaction metrics` 调试日志记录区间压缩前后估算量、未变消息前缀、检查点、保留尾部、耗时和提供方返回的用量。前缀估算不含工具定义，不能当作实际缓存命中数。

## 对话记忆（OM）

对话记忆默认关闭。启用后，插件会在后台提取和整理每个会话的记忆，并在压缩时把相关记忆附在摘要后。长消息会分批处理，全部成功后才会保存该条消息的记忆。后台调用模型可能产生费用。

在 **设置 → 上下文压缩 → 对话记忆** 中打开「指定记忆模型」，填写模型信息，再打开「启用对话记忆」，点击「保存记忆设置」。需要分阶段指定模型、添加备用模型或调整处理频率时，再展开高级设置。

保存后立即生效，配置写入 `stateDir/memory-settings.json`。对话记忆和摘要模型分别设置。点击「恢复预设值」后，各预设会重新使用自己的 YAML 配置，部分预设可能仍会启用记忆。

启用后，官方压缩模式也支持通过 `recall` 查询 `om:status`、`om:list`、12 位记忆 ID、`om:ID` 或原始消息 `#N`。详见 [对话记忆说明](docs/observational-memory.md)。

展开 **查看会话记忆** 后选择会话。每条记录显示保存状态和上下文状态，模型用量和错误原文在「诊断信息」里。折叠后停止轮询。查看和刷新不会调用模型。

点击「立即运行」可跳过触发门槛和重试间隔。若任务提交后显示「待确认」，点击「重试读取」即可刷新进度，无需重复提交。

OM 采用新 v2 记录，不迁移旧 OM 账本。约束按具体用户子句由 host 记录，普通事实不继承整条来源的保护；`critical` 仅是优先级。中文/英文明确撤销必须匹配真实规则，支持同消息/同批次的顺序处理。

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
| `#A-B` | 按持久序号列出闭区间内的工具结果，含已压缩的历史。`page` 从 1 开始，`limit` 默认 5、最多 100；`offset` 优先。再用 `#N` 读正文 |
| `#N:path`、`#N:path:full` | 读取文件操作内容 |
| `#N:path:offset:limit` | 文件操作内容按行分页 |
| `mode: "touched"` | 列出发生 Write/Edit 的路径 |

每次响应最多 50 KiB。`#A-B` 默认遵循当前分支，`scope: "all"` 也只读取当前会话可访问的日志。预算紧张时，VCC 优先保留诊断、写入、验证及关键结果地址，将其余指针归并为至多 6 个范围；范围可能包含已列出的结果。升级时 `recall` 的固定参数说明增加了范围语法，可能使工具前缀首次失配。切换本地格式不会重复注册工具；切回官方模式且 OM 关闭时注销。

## 配置预算

与新版 dsh-forge 配合时，本地模式会保留持久回执中的批次、任务、操作与回读地址。Forge 编辑程序可通过 `#N:path:full` 回读；请求记录不等于写入成功。跨轮预算、验证状态及 HarnessMM 接续边界见 [Forge 适配说明](docs/forge-integration.md)。

本地检查点正文预算为 `min(checkpointCap, max(compileMaxTokens, floor(来源估算量 × checkpointScale)))`，包含 Forge 证据及 OM 投影。默认 `checkpointScale` 从 0.1 调整为 0，正文固定在 8192 以内；显式配置仍生效，`checkpointCap` 默认 65536。必要用户约束无法完整容纳时拒绝提交，不截断规则。以下为限制上限的配置示例：

```yaml
dsh-blackhole:
  auto: true
  compileMaxTokens: 8192
  checkpointScale: 0
  checkpointCap: 8192
  frozenPrefixTokens: 8192
  textTokens: 512
  userTextTokens: 1024
  toolCallTokens: 128
```

Desktop/web 的压缩后端位于 preset 的 compaction 组，headless/SDK 使用宿主层。Bundle 保留官方预设的其余工具和策略，只替换压缩引擎并添加条件 recall、设置接口。完整 preset 配置会整体替换，因此 DSH 升级后应运行基线检查。

设置接口包括 `GET /blackhole-mode/state`、`GET /blackhole-mode/preview`、`GET /blackhole-mode/models?provider=...`、`POST /blackhole-mode/mode` 和 `POST /blackhole-mode/settings`。模式 POST 仍只接受 `{"mode":"native"}` 或其他三种模式。设置 POST 接受完整对象，例如 `{"roundInterval":4,"retainRounds":1,"summaryModel":{"provider":"summary","model":"small","maxTokens":4096}}`；`summaryModel: null` 继承各预设摘要策略，`{"inherit":true}` 恢复全部预设设置。OM 使用独立 `POST /blackhole-mode/memory`，接受完整 OM 配置或 `{"inherit":true}`。状态返回 `mode`、`settings`、`settingsInherited`、`memory` 和 `memoryInherited`。模型查询及预览不调用 completion。

## 开发与验证

```bash
pnpm install
pnpm run check
# Windows 自定义安装路径：
node scripts/check-preset-baseline.mjs --asar "<DSH 安装目录>/resources/app.asar"
```

`check` 包含类型检查、构建、42 组离线回归与 preset 基线检查。回归覆盖官方请求等价性、旧状态迁移、模式持久化、多工具注册表联动、失败回滚、HTTP 接口、压缩预算、跨轮保留、recall 和 Forge 适配。未发现本机 DSH 安装时，preset 检查会明确报告跳过。

本地算法的历史差分、质量实验与适用边界见 [tests/equivalence](tests/equivalence) 和 [experiments](experiments)。可回读不代表所有细节都会保留在 checkpoint 中。

## 许可

MIT。许可及第三方署名见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。
