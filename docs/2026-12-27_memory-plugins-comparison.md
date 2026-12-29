# DSH 社区记忆路线与 Observational Memory 对照

调研日期：2026-12-27。结论来自公开市场目录、README、manifest 与相关源码的静态读取；没有安装或运行这些社区插件。源码版本、目录版本和实际 npm 发布版本不视为同一个事实。

实现更新：第二期本地候选已接入 OM，详见 [OM 说明](observational-memory.md)。本报告保留调研时第一期的边界，社区插件部分仍是静态调研结果。

## 结论

社区已有完整或接近完整的 OM 实现。后续设计应同时参考 EPCN-fla 的记忆与回读功能、littleblacklb 的压缩守卫，以及 pi-blackhole 的分支账本和有界投影。第一期 dsh-blackhole 的轮次压缩、整轮保留和独立摘要模型仍是压缩功能，没有实现 Observer / Reflector / Dropper。

跨会话文件记忆、向量检索、可逆分层摘要和会话 OM 各自解决不同问题。选择时首先看数据从哪里来、是否有来源证据、何时进入模型，以及压缩是否覆盖未被观察的原文。

## 社区范围

[dsh-market](https://github.com/dsh-market/dsh-market/blob/main/README.md) 消费 [awesome-dsh-plugin 目录](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/README.md)。完整市场目录与 DSH Discover 的 format-1 索引覆盖范围不同，未发布 npm 的 GitHub 项目可能不出现在 Discover。以下是已核实的路线代表，不是全社区清单。

| 路线与代表 | 持久数据及触发 | 如何进入模型与回读 | 与 OM 的关系 |
|---|---|---|---|
| 跨会话文件记忆：[NattoCB/dsh-plugin-memory](https://github.com/NattoCB/dsh-plugin-memory/blob/main/README.md) | 全局/项目 Markdown，包含 index、topic、profile、daily log；配置模型后可在 idle 提取近期事件 | pre-step 注入索引和相关 topic，memory_* 工具读取记忆文件 | 适合项目事实和用户规则；没有 OM 的 observation → source session/seq 证据链 |
| Markdown + 向量 RAG：[MemSearch 的 DSH 插件](https://github.com/zilliztech/memsearch/blob/main/plugins/dsh/README.md) | turn/end 后将摘要写入项目 Markdown 日记，刷新 Milvus 混合索引；Markdown 是真源，索引可重建 | 首步添加回读提示，通过 search → expand → transcript 渐进取回细节 | 适合跨会话知识检索；需要额外索引基础设施，不能代替会话 OM 的覆盖水位 |
| 可逆分层摘要：[billion-context](https://github.com/ranxianglei/billion-context/blob/master/README.md) | compress 将消息范围折成增量分层摘要；本地原始会话保留 | decompress 恢复范围，search_context 检索摘要及可见消息；DSH 接入接管模型传输并关闭原生自动压缩 | 主要管理单会话上下文容量；需独立评估与 blackhole 压缩服务的组合 |
| 会话 OM：[EPCN-fla/dsh-observational-memory](https://github.com/EPCN-fla/dsh-observational-memory/blob/main/README.en.md) | main/目录为 0.6.3；每 session 追加 JSONL sidecar；turn/end、agent/created 合并触发 Observer → Reflector → Dropper | Memory 页面、有界分页 recall、反思 → 支持观察 → source seq；在 compaction 请求中渲染已有记忆 | 功能最完整的 DSH 对照之一；sidecar 的 fork/rollback 与投影预算需单独验证 |
| 会话 OM：[littleblacklb/dsh-observational-memory](https://github.com/littleblacklb/dsh-observational-memory/blob/main/README.md) | 两个 scoped 包均为 0.1.5-rc.2；README 声明尚未发布 npm；host-only，每 session 独立 JSON 状态文件，观察/反思和墓碑保留 | BasicCompactionEngine 子类、原文来源关联、可选 memory_recall；来源可显示 observer 当时读取的折叠文本 | 对压缩覆盖与收缩守卫的实现更明确；回读不等于无限长原始日志 |
| 轻量观察层：[AntonyLang/dsh-memory-observer](https://github.com/AntonyLang/dsh-memory-observer/blob/main/package.json) | manifest 为 0.1.0；DSH storage domain 的 session KV；turn/end 防抖后观察/反思 | system-prompt section 注入、memory_recall 和可选 fast compaction；归档最多 400 条摘要元数据 | 没有独立模型 Dropper；反思集合替换、确定性淘汰和截断回读，比完整 OM 更轻 |

## OM 的基准机制

本次 pi 对照为 [pi-blackhole 0.6.1 的 main](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/README.md)，README 标注发布日期 2026-12-21。其核心是当前分支的追加式账本，后台三个 worker 生产 observation、reflection 和 drop 记录，压缩时确定性折叠并渲染有界投影。记忆保留来源关系，recall 可以从记忆回到原文，也可以从原文命中反查相关记忆。

后台检查由 agent_start、turn_end 触发，但是否工作取决于累计来源 tokens，不是固定 N 轮。Observer 默认 15k、Reflector 默认 25k；worker 有独立模型和 fallback，默认不借用会话模型。worker 调用另计费，压缩本身不调用 OM 模型。作者正在开发可能替代 OM 的 checkpointed-compaction 分支，这不是 main 已实现的功能。

Ledger 是事实记录的持久来源，模型可见 projection 是可重建、可裁剪的快照。Dropper 从活跃投影中移除观察，不删除历史来源。来源 ID 校验保证引用结构有效，不能保证模型对事实的解释正确；pi 实现对 critical / 用户约束的保护也不能全部视为程序级硬保证。

## 必须区分的工程边界

### 覆盖与收缩

[EPCN-fla 的压缩钩子](https://github.com/EPCN-fla/dsh-observational-memory/blob/main/src/hooks/compaction.ts) 在投影非空时接管 compaction 输出，投影为空或失败时回到原生路径。该钩子自身没有显式证明 Observer 已覆盖整个待压缩区间，也没有自己的替换收缩检查；宿主可能另有事务检查，本次没有运行证明整体安全性。非空记忆不能替代完整观察覆盖。

[littleblacklb 的压缩引擎](https://github.com/littleblacklb/dsh-observational-memory/blob/main/packages/observational-memory/src/compaction-engine.ts) 明确检查已提交观察水位、来源及旧快照的可解释性，以及 replacement 加 framing 比 shadowed 区间更小；不满足时回到原生摘要。它同时复用原事务和工具配对边界。这组守卫更适合作为后续 DSH OM 的实现参考。

Antony 的 fast compaction 入口只做记忆数量和渲染长度门槛；其来源文本截断、最近内容选择和整个 seq 范围水位推进，不能作为“未丢观察”的证明。

### 预算与回读

EPCN 的 20k 观察阈值触发 full-fold，不等于已证明全部注入内容有严格总上限。littleblacklb 的观察池预算也不能自动推导反思与全部注入的总预算。Antony 有数量、渲染和归档限制，部分最低保留逻辑允许超过名义预算。DSH 后续应对完整渲染结果定价一次，硬限制投影总预算，并给被省略的内容留下回读地址。

EPCN 的 recall 支持分页、缺证诊断和 dropped 观察；littleblacklb 能回到观察时读取的来源折叠文本；Antony 回读有每来源及总长度截断，没有完整续页。它们都不能仅凭“有 recall”推导与 pi-blackhole 的双向、分支感知回读等价。

### Fork、模型与费用

三个 DSH 项目对 fork 的处理不同：验证前缀后继承 sidecar、为子 session 新建账本后重观察、或只按新 session ID 建 KV。后续设计应只继承 fork cut 以前的记忆及其来源，不能用父会话后来生成的记录填补子会话。

三个项目的默认 worker 模型主要跟随会话模型，而 pi-blackhole 默认要求独立配置候选模型；独立 worker 配置应与本期的摘要模型设置分开。后台 worker 都产生实际费用，压缩零调用不表示总成本为零；费用和模型归属应从 worker 第一版就记录。

EPCN 0.6.3 的 manifest 声明 Node >=24.22.3 <25、DSH prerelease 范围；littleblacklb 的 scoped 名称与 bare npm dsh-observational-memory 不是同一个项目。包 scope 或项目自称 official 不证明它由 DeepSeek 官方维护。

## 对 dsh-blackhole 的取舍

第一期保持压缩引擎范围：按真实完成轮次触发、整轮保留、独立摘要模型、共享设置及失败/取消验证。不要在这一期添加向量库、跨会话同步或第二个传输接管层。

后续 OM 先实现来源证据、每 session 单 worker、触发合并、超时取消和分块提交；失败不推进覆盖水位，异步结果不能跨 session/generation 写入。再加入 Reflector / Dropper，约束和受保护记录用代码硬保护。

当前 DSH 0.3 已有实验性的 appendPluginRecord / pluginRecordOf，可写 ignorable、随日志恢复与 fork 保留的插件记录。应优先验证此接口作为 ledger 持久源，明确版本和迁移契约，再决定是否需要 sidecar。Ledger、压缩投影、原文回读是三个独立责任；投影须硬有界，来源缺失须显式报告。
