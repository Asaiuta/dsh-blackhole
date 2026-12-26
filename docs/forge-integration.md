# 压缩后继续 Forge 施工

同时更新并构建 dsh-forge 与 dsh-blackhole，重新加载两个插件后，在 Blackhole 设置中选择任一本地模式。`native` 继续直接调用官方摘要。

## 回读请求与结果

`recall #101` 保留工程、任务、操作和票据身份；`recall #101:src/parser.ts:full` 返回该调用的完整 JSON 请求，包含 `steps`、`find/replaceWith`、行编辑、符号编辑或文件操作参数。移动的源与目标均可定位，空替换、空文件和字符串中的原始换行保留。

文件回读保存的是请求。失败、歧义或尚未执行的请求不代表文件已经修改；`touched` 同样是请求路径索引。用对应结果序号、`ff_history` 的批次或操作查询确认实际结果。长回读遵守 50 KiB 上限；单条 JSON 字符串超过单行预算时会明确报告不能用行分页继续，完整落地内容应读取 Forge 快照。

## 持久施工证据

Forge 在宿主 `tool/result.data.meta.forgeEvidence` 中附带版本 1 元数据，与 GUI diff 同存，不把源码正文加入模型工具值。它记录工作区、请求身份、结果批次、完整回执地址、任务修订、操作状态，以及历史验证判定和适用性。`committed` 仅表示该次写操作返回了批次；查询、验证、预览和歧义票据不会被标为提交。

三种本地格式从所压缩区间的持久结果收集元数据，追加 `[Forge Evidence v1]` 区块。跨轮和切换本地格式时，回到原事件核对完整记录后携带，不从助手文本推断成功状态。`recall #结果序号` 优先返回证据，再返回结果正文，避免长日志挤掉身份字段。

证据最多使用 checkpoint 预算的 40%，正文使用剩余预算。最新观察、每个任务的最新观察，以及结果未知或仍运行的操作优先保留；必需记录放不下时明确报错，不截短 ID 或哈希。可选历史被淘汰时给出省略提示。

所有状态都是该事件发生时的观察。重新施工前读取当前工程修订、所有权和验证适用性；历史 `passed` 不等于当前通过，`unknown` 操作不授权换一个操作 ID 自动重试。分页游标有有效期，因此证据保存稳定查询身份和完整性信息，继续查询时重新获取游标。

## 支持边界

- 新版 Forge 的持久外层工具结果可以携带证据；旧会话不补造批次或状态，仍可回读原调用和结果。
- PTC 子工具元数据是否写入外层日志由宿主决定；只存在内存中的子回执不视为持久证据。外层程序没有暴露子结果时，通过 Forge 历史查询取得状态。
- Forge 的 `retrieval` 模式没有施工历史工具；压缩不会扩大工具权限。
- HarnessMM 在 checkpoint 改变时丢弃旧图并交回主模型。主模型核对后可提交新图；存在压缩上下文时，多候选模型选择继续弃权。摘要不恢复旧图，也不提供额外授权。
- 尚未验证线上模型续做质量、实际费用收益或运行中 GUI 的热加载。

## 离线复核

在 Blackhole 根目录执行：

```powershell
node build.mjs
node scripts/test.mjs
node scripts/check-preset-baseline.mjs
```

在相邻 Forge 根目录执行联合验证：

```powershell
$env:DSH_BLACKHOLE_ENTRY = (Resolve-Path ../dsh-blackhole/lib/index.js).Path
node --experimental-transform-types tests/run-compaction-evidence.mjs
node --experimental-transform-types --test tests/run-harnessmm.mjs
```

`forge-recall` 复核请求内容、移动目标、身份字段和非写入操作；`forge-compaction` 复核三种模式、跨轮携带、来源范围和预算失败。Forge 联合测试在隔离临时目录实际编辑、创建、移动文件，经 SDK 结果投影再压缩与回读。全部使用本地数据，不调用上游模型。
