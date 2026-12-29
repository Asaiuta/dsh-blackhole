# OM 实现对照：dsh-blackhole 0.6.0-dev.3

后续实现说明：本报告保留 dev.3 的历史对照。dev.4 已修具体子句保护、增加会话记忆状态/浏览与有界 run-now，并升级完整前缀读回；当前功能以 [OM 说明](observational-memory.md) 为准。

核对日期：2026-12-27。本地对象为当前候选源码与已构建模块；外部项目使用固定 commit 只读核对。没有安装或运行外部项目，没有调用真实模型。静态机制、离线回归和真实提炼质量不是同一种证据。

## 当前实现的确定行为

- 账本是 DSH session 日志中的 ignorable 插件记录，来源、覆盖水位和观察同批提交。原始日志不改写；fork 只继承 cut 以前的记录。
- 模型调用前确认来源已存储，追加 OM 后执行 flush 和同一提供方精确读回。pending 只重试确认，不重复调用模型。
- Observer / Reflector / Dropper 是独立的一次性工具调用，不执行返回工具。候选顺序为阶段模型、共享模型、显式备用；不借主会话模型。
- Observer / Reflector 默认门槛为 4096 / 8192 个估算来源 tokens；每次流水线最多两个观察批次，输入块默认 8192，后续处理依赖会话生命周期触发。
- 显式 complete:true 的空观察批次可以提交持久覆盖水位。它证明完整确定性来源投影被送入且模型声明处理完成，不证明每个语义事实已被正确提取。
- 原压缩模式先生成正常摘要，再追加一份已确认、来源匹配、受总预算约束的 OM 投影。native 摘要仍可能调用模型；三个本地编译器的压缩本身不调用模型。后台 worker 另计调用。
- 观察、反思和原始 seq 双向回读；淘汰和替代后仍可寻址。相同内容在失活后重新出现时使用来源版本 ID；不是与外部 pi 兼容的 ID 协议。
- 设置页已经支持模型与调度，但没有独立记忆浏览/工作状态页面、手动 prepare / reflect / drop、持久的 visible/full/drift 视图，也没有异步缓冲激活和显式 prompt-cache 边界策略。
- 39 组离线回归使用 fake adapter；真实模型提炼、长程遗忘率、费用、延迟及大日志性能仍未做同条件比较。

源码入口：[账本](../src/om/ledger.ts)、[后台运行时](../src/om-runtime.ts)、[来源与保护](../src/om/sources.ts)、[模型工作器](../src/om/workers.ts)、[压缩联动](../src/hybrid.ts)、[投影](../src/om/projection.ts)、[设置页](../src/client/index.tsx)。

## 已复现的本地设计问题：保护粒度过粗

在当前构建上使用真实 createUserMessage、collectMemorySources、canSupersedeProtected 与 foldMemoryLedger，无模型调用：

1. 用户来源 #0：`不要改公共 API。服务端口是 3000。`
2. 观察 O1 只提取普通事实：`服务端口是 3000。`，引用 #0。
3. 因 #0 含约束，整条来源被标记 protected，O1 也继承保护。
4. 后来用户来源 #2：`服务端口是 3001。`，新观察 O2 引用 #2 并 supersede O1。
5. 新来源没有对旧约束的显式撤销证明，纠正许可返回 false；fold 拒绝整批，O1 仍活跃。

实测输出：

```json
{
  "sourceProtection": true,
  "permitsPortCorrection": false,
  "replay": {
    "invalidRecords": 1,
    "activeContents": ["服务端口是 3000。"]
  }
}
```

同样，critical 的非用户事实在没有原始用户约束的情况下不能通过这套撤销证明。已有来源测试明确固定了这个行为。实现符合当前严格规则，但规则的语义粒度不足：重要度与用户约束绑定混在一起，会降低纠正能力；坏提案又会使整个原子批次被拒绝。

应区分“重要、优先保留”和“用户明确禁止修改”，并把约束保护关联到具体观察的约束证据，而不是把同条消息中的所有事实一起锁死。原子提交仍应保留；不能为使批次通过而静默跳过被拒绝的纠正。

此外，protected 只是账本保护和投影优先级，不代表物理预算不足时仍能进入模型；被省略的记录会保留账本并报告回读地址。

## pi-blackhole 与独立 pi OM

本次 pi-blackhole 固定为 [0.6.1 / 8f2ac8d](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/package.json)，独立 pi-observational-memory 固定为 [3.1.4 / a94a98d](https://github.com/elpapi42/pi-observational-memory/blob/a94a98df103b6d8d297b5676152678fc56b76e25/package.json)。旧报告中的 v0.4.6 / 37986 不是本次基准。

| 维度 | dsh-blackhole 当前候选 | pi-blackhole 0.6.1 |
|---|---|---|
| 核心架构 | 单会话/分支追加账本，三阶段后台 worker，正常摘要 + OM 投影 | 同类架构，VCC + previous summary 后追加 OM；不是非空记忆替代全部历史 |
| 持久化 | DSH ignorable 插件记录；来源先确认，写后 flush + 同提供方精确 readback | Pi custom entries + getBranch；另有 pending/cursor 文件。插件层未见同类 readback，不能据此推断 Pi 宿主不持久 |
| 模型候选 | 阶段 → 共享 → 全局显式备用；从不隐式借主模型 | 阶段 → 该阶段备用 → 共享 → 可选会话模型；默认 session fallback 关闭 |
| 默认触发 | 观察 4096，反思 8192 来源 tokens；池压力 8192；每次最多两观察批 | 观察 15k、反思 25k；Dropper 另有 raw cadence、池压力与空池签名抑制，不能只按默认数字推算成本 |
| 来源 | 排除旧替换、扩展、recall 回流与 reasoning；文件写入正文变为引用/长度 | 排除 system/custom_message，但保留 branch_summary、thinking、全部工具结果及工具参数；图片 read 调用归因更丰富 |
| 空批 | complete:true 空观察/反思均成为持久记录，确认后推进 | 空观察有独立 coverage 记录；空反思只推进并保存 pending cursor，不是反思账本记录 |
| 纠正/淘汰 | 用户约束与 critical 程序硬保护；纠正需要原始用户撤销证据 | critical 是最高保留阻力，不是硬 pin；supersedes 主要校验目标 ID，未见同类用户撤销证明 |
| ID | kind 隔离；失活内容重现加来源版本；碰撞拒绝整批并报 ambiguous | 内容 hash；first-valid wins + ID tombstone；recall 有多匹配/collision 诊断，但没有相同的恢复版本机制 |
| 投影 | 一个完整渲染总 cap，含标题、ID、支持、来源与省略提示 | 分别限制 observation / reflection 池；有 full、visible、drift 和 priority overflow 提示 |
| 可操作性 | 设置与 recall 已有；无独立记忆页面、run-now 或 visible/full 视图 | memory status/view/full、pending 与 token gauges；手动压缩前可提交 pending |
| 模型恢复 | one-shot，工具/finish/全部引用严格通过才提交；超长单源不截断前进 | 多轮工具纠正、部分结果救援与更细的模型诊断更完整；具体 worker-attempt timeout 未完整获取，不作数值比较 |

关键源码证据：
- [pi VCC 与 OM 合并](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/hooks/before-compact.ts#L983-L1152)。
- [默认配置](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/core/unified-config.ts#L311-L374)与[模型候选顺序](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/om/runtime.ts#L715-L749)。
- [来源种类](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/om/ledger/progress.ts#L23-L64)与[消息序列化](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/om/serialize.ts#L126-L211)。
- [critical 也可提议淘汰](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/om/agents/dropper/agent.ts#L262-L286)、[排序与删除 cap](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/om/agents/dropper/selection.ts#L42-L109)、[纠正目标校验](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/om/agents/observer/agent.ts#L277-L302)。
- [账本 fold](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/om/ledger/fold.ts#L72-L144)、[full/visible 与预算](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/om/ledger/projection.ts#L280-L443)、[记忆命令](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/commands/memory.ts#L127-L205)。
- [空观察 durable coverage](https://github.com/k0valik/pi-blackhole/blob/8f2ac8db6e325e6d86582d673c56d136a5d4f875/src/om/consolidation.ts#L1833-L1863)；同文件 2227–2242 行的空反思只推进 cursor。

独立 pi OM 3.1.4 的差异：

- 默认观察/反思为 10k / 20k；未指定或未找到独立模型时可先借会话模型，再尝试 fallbackModel。与我们和 pi-blackhole 默认不隐式借主模型的政策不同。[配置](https://github.com/elpapi42/pi-observational-memory/blob/a94a98df103b6d8d297b5676152678fc56b76e25/src/config.ts#L120-L135)、[模型选择](https://github.com/elpapi42/pi-observational-memory/blob/a94a98df103b6d8d297b5676152678fc56b76e25/src/runtime.ts#L156-L226)。
- 成功时可以输出 memory-only compaction，但会检查 observer gap，同步 catch-up 默认最多两块，保留未观察尾部，容量不够时回 Pi native。不能把它归为“非空记忆无条件替代原文”。[压缩钩子](https://github.com/elpapi42/pi-observational-memory/blob/a94a98df103b6d8d297b5676152678fc56b76e25/src/hooks/compaction-hook.ts#L159-L288)。
- 空观察只内存 backoff，不持久推进；空反思不写记录；Dropper 要求同轮 Reflector 产出非空且池状态 ready。[调度](https://github.com/elpapi42/pi-observational-memory/blob/a94a98df103b6d8d297b5676152678fc56b76e25/src/hooks/consolidation-trigger.ts#L550-L669)。
- 有 full/visible 视图，但 recall 工具本身只接受具体 ID，不是 pi-blackhole 的 transcript/file/反向相关记忆统一检索。[视图](https://github.com/elpapi42/pi-observational-memory/blob/a94a98df103b6d8d297b5676152678fc56b76e25/src/commands/view.ts#L41-L74)、[recall 参数](https://github.com/elpapi42/pi-observational-memory/blob/a94a98df103b6d8d297b5676152678fc56b76e25/src/tools/recall-observation.ts#L446-L478)。


## 其他 DSH OM

| 项目 / 固定版本 | 与我方的主要差异 | 可借鉴与限制 |
|---|---|---|
| EPCN-fla，0.6.3 / 5187a47 | 每 session JSONL sidecar；模型默认跟会话；完整 Memory tab、visible/full、debug logs、run-now、fork/rollback RPC；准备好记忆后直接生成 OM-only 摘要 | UI 与人工运维更完整；普通 append 失败仍发布缓存，非空投影不证明覆盖全部待压历史；超长同 seq 分 part 的恢复水位存在静态风险 |
| littleblacklb，两个 scoped 0.1.5-rc.2 / 1964752 | 每 session JSON 状态；host-only；单一 override 或会话 route；OM-only compaction 有覆盖与 shrink 守卫 | 覆盖、未知快照与 framed shrink 的 native fallback 值得借鉴；来源先截断、recall 无续页、忙时触发缺 trailing merge；不是相同的持久确认和全渲染预算合同 |
| AntonyLang，0.1.0 / 385cac1 | DSH storage-domain session KV；Observer/Reflector + 确定性归档，无独立模型 Dropper；Settings 有运行状态；来源/recall 截断 | 更轻，Settings 运行计数/错误反馈比我们完整；无效 JSON 可变为空观察仍推进范围，fast compaction 的数量/长度门槛不证明来源覆盖 |

### EPCN-fla

固定版本见 [package](https://github.com/EPCN-fla/dsh-observational-memory/blob/5187a47f97648658a56c2905490d8a920f25cd41/package.json#L1-L25)。

- [Memory UI](https://github.com/EPCN-fla/dsh-observational-memory/blob/5187a47f97648658a56c2905490d8a920f25cd41/src/client/memory.tsx#L110-L175)已经展示 visible/full、状态、正文和日志。run-now 强制整条流水线，绕过 passive/token 门槛，不是三个独立阶段按钮；[强制入口与批次提交](https://github.com/EPCN-fla/dsh-observational-memory/blob/5187a47f97648658a56c2905490d8a920f25cd41/src/hooks/consolidation.ts#L165-L365)。
- [存储](https://github.com/EPCN-fla/dsh-observational-memory/blob/5187a47f97648658a56c2905490d8a920f25cd41/src/ledger/store.ts#L188-L233)普通 append 的磁盘失败不阻止内存缓存 publish；flush 主要等待队列。strict fork-copy 路径更严格，不能把这两条路径混为一谈。[继承与默认模型回退](https://github.com/EPCN-fla/dsh-observational-memory/blob/5187a47f97648658a56c2905490d8a920f25cd41/src/runtime.ts#L265-L484)是 sidecar/RPC 合同，不是 DSH native 插件记录自动继承。
- [同 seq 分 part](https://github.com/EPCN-fla/dsh-observational-memory/blob/5187a47f97648658a56c2905490d8a920f25cd41/src/serialize.ts#L245-L261)避免直接放弃超长源，但每 part 提交推进 seq。静态推演：第一 part 成功、后续失败/中断，再按 coverageSeq 恢复可能跳过同 seq 剩余 part。此风险未执行复现。
- [压缩钩子](https://github.com/EPCN-fla/dsh-observational-memory/blob/5187a47f97648658a56c2905490d8a920f25cd41/src/hooks/compaction.ts#L95-L124)用非空 OM 投影生成替换摘要，未见完整来源覆盖或自身 shrink 证明；宿主可能另有检查，未运行整体实验。
- [recall](https://github.com/EPCN-fla/dsh-observational-memory/blob/5187a47f97648658a56c2905490d8a920f25cd41/src/tools/recall.ts#L13-L102)有正向来源、dropped/缺证诊断和 offset 续页，但没有我方原文命中反查相关 OM 的统一机制。

### littleblacklb

两个 scoped 包均为 [0.1.5-rc.2](https://github.com/littleblacklb/dsh-observational-memory/blob/1964752180e1a0529003a7fabda1cc087ec03f37/packages/observational-memory/package.json#L1-L5)，不能和 EPCN 的 bare 包混同。

- [compaction engine](https://github.com/littleblacklb/dsh-observational-memory/blob/1964752180e1a0529003a7fabda1cc087ec03f37/packages/observational-memory/src/compaction-engine.ts#L105-L331)确认观察水位、拒绝未知/不可解释旧快照，并检查 framed replacement 比原范围更小；失败回原生。这是比“非空记忆即替换”更严谨的 OM-only 路径。
- [状态文件](https://github.com/littleblacklb/dsh-observational-memory/blob/1964752180e1a0529003a7fabda1cc087ec03f37/packages/observational-memory/src/store.ts#L270-L331)是 tmp/rename，缓存先更新，写失败 warn；子 session 没有同样的 sidecar 继承，重新观察继承源。
- [生产调度](https://github.com/littleblacklb/dsh-observational-memory/blob/1964752180e1a0529003a7fabda1cc087ec03f37/packages/observational-memory/src/index.ts#L300-L443)空 O/R 不推进，主要 turn/end 触发，忙时丢掉通知，没有我方 dirty trailing merge；插件代码未见 await 后同类 generation/live Session 复验。
- [来源 clamp](https://github.com/littleblacklb/dsh-observational-memory/blob/1964752180e1a0529003a7fabda1cc087ec03f37/packages/observational-memory/src/text.ts#L16-L17)每条 20k 字符；[recall](https://github.com/littleblacklb/dsh-observational-memory/blob/1964752180e1a0529003a7fabda1cc087ec03f37/packages/tool-observational-memory/src/index.ts#L35-L137)最多 12 来源 × 2000 字符，没有 page/offset 继续入口。覆盖其折叠来源不等于覆盖无限原始正文。

### AntonyLang

固定版本见 [0.1.0 package](https://github.com/AntonyLang/dsh-memory-observer/blob/385cac189f3e18d8495dbd353cb009e04ff7d2a0/package.json#L1-L12)。关键机制都在 [index.js](https://github.com/AntonyLang/dsh-memory-observer/blob/385cac189f3e18d8495dbd353cb009e04ff7d2a0/index.js)。

- 267–293 行的 Settings 有 sessions/运行/错误/存储状态；我方配置区没有接出同类 worker 状态。
- 613–715 行防抖、退避与 Observer 路径：无效 JSON normalize 可成为空集合并推进整个来源范围；这不同于我方必须显式 complete 且整个结构合法才提交。
- 743–791、1340–1366 行：新反思集合替换，确定性 FIFO 淘汰/归档，历史最多 400 条元数据；无独立模型 Dropper，不等价于我方完整历史观察与支持图。
- 1501–1534 行：每事件正文先截 user/assistant/tool 1200/1600/400 字符，整个 transcript 只留最新 36k。fast compaction 的数量/渲染长度门槛不足以证明整段源都被观察。

共同边界：社区项目未见我方同类 scope/live Session/generation 复验，不等于已经运行证明它们跨 preset 越权。独立模型、硬保护、完整来源和精确存储确认都会增加调用失败率、兼容条件或 I/O 成本；本次没有实测这些代价。


## Mastra OM

本次 main 固定为 `e6a699d373f680dbc07f0c46c717f721b1517555`（2026-12-26）。它是另一种 OM 设计，不能用“是否有第三个 Dropper”判断是否完整。

| 维度 | Mastra 已确认机制 | 与我方的区别 |
|---|---|---|
| 消息保留 | 观察先缓冲，激活后按 message IDs 去掉已观察消息；尚未激活的来源留在主 context | 我方不以 OM-only 激活替代基础摘要，而在 DSH 原压缩路径追加投影 |
| 反思 | Observer + Reflector；同步可重写 active observations 文本，异步只反思 oldest group-aligned prefix，保留尾部 | 我方逐条 observation/reflection、显式 supports/supersedes 和独立 Dropper |
| 缓冲与缓存 | 提前 observation/reflection buffering，单独 activation，观察 chunk 前后有 adapter cache-boundary hints | 我方只有后台准备与压缩时投影，未实现缓冲激活和稳定主 prompt 缓存边界 |
| 默认阈值 | message 30k / observation 40k；bufferTokens=0.2，observation activation=0.8，reflection activation=0.5 | 40k 是观察池，不是我方 8192 的已观察原始来源 tokens，不能横比倍数 |
| 模型 | auto 可以选择 Google、主 provider 低价模型，最后退回主模型；另有 input-token tiers | 我方仅显式独立候选，不自动借主模型或跨 provider 路由 |
| 多模态 | 可向 Observer 转发图片/PDF等 attachment；有能力注册表预检 | 我方 worker 是 text JSON，image/file 只引用，不直接观察视觉内容 |
| 证据 | observation groups、source-message ranges、generation lineage/CAS，clear 后迟到任务不写新记录 | 我方每条 O→event seq、R→supporting O 的硬引用图；不能说 Mastra 无 provenance |
| 范围与操作 | thread 为默认 OM scope；可选 retrieval 可跨 thread；有 status 与手动 observe/reflect/activate、history/clear API | 我方 session/branch，配置页与 recall；未有对应状态/激活/管理或跨会话 OM 检索 |

关键源码证据：
- [未观察消息过滤](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/observational-memory.ts#L1898-L1985)、[activation step](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/observation-turn/step.ts#L70-L109)。
- [Reflector 同步与异步前缀路径](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/reflector-runner.ts#L903-L1707)；异步不是无条件整日志改写。
- [buffer/defaults 与 retrieval 指导](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/constants.ts#L4-L220)、[buffer coordinator](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/buffering-coordinator.ts)、[cache boundary](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/cache-boundary.ts)。hint 不证明实际 provider cache 命中率，`.chat` 路径不加这些 hint。
- [auto model](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/auto-model.ts)、[token-tier model](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/model-by-input-tokens.ts)。它们是路由策略，不证明提炼质量更好。
- [Observer attachment 输入](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/observer-agent.ts#L1311-L1387)、[能力判断](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/observer-runner.ts#L244-L286)。未验证真实模型。
- [group parser](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/observation-groups.ts#L224-L242)、[record lineage](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/record-lineage.ts)。
- [状态与管理 API](https://github.com/mastra-ai/mastra/blob/e6a699d373f680dbc07f0c46c717f721b1517555/packages/memory/src/processors/observational-memory/observational-memory.ts#L3661-L4994)。

跨 thread 检索的 mode/storage/vector 执行分支未完整追完，只采用官方文档、接口和指导源码确认的能力，不声称已跑通。OM scope 与 retrieval scope 不同，resource OM scope 已 deprecated，不应把跨线程检索写成所有观察自动混到全局池。

## 优先改进与结论

1. **先修保护粒度**：区分 importance 与用户约束 pin，把保护关联到具体约束证据；定义旧记录兼容行为。端口案例已复现，不能用现有 39 组绿灯代替这个语义缺口的处理。
2. **补记忆状态和人工控制**：同一会话展示 committed / confirmed / visible、未观察尾部、pending/error/实际模型、预算省略；增加有界 run-now。当前 `om:status` 只折叠日志水位和计数，不是 runtime 的存储确认/正在运行状态，更不是模型已看见的快照。
3. **补模型与输入恢复能力**：保留明确完整覆盖合同，设计超长单源的分片/完整性游标和有界工具纠错；不要像 seq-only 分 part 那样在第一片就跳过后续片。
4. **做同条件效果与费用实验**：同一来源、模型、预算和多轮压缩，比较纠正命中、事实保留、来源精确回读、失败成本、调用/缓存/延迟。完成前不宣称本实现比 pi 或 Mastra 更准确、更便宜或更快。
5. 缓冲激活、稳定 cache boundary、多模态和可选跨线程检索是后续能力选择，可以与当前证据账本并存；不必为了“与别人一样”一次性改写压缩架构。

本实现与 pi-blackhole 的核心机制同类，但不是逐行移植或功能完全等价。当前优势是完整来源/存储确认、保留基础摘要、有界投影与精确回读；代价和缺口是过粗保护、模型救援/输入分块、可见状态与手动管理，以及真实效果尚未验证。Mastra 的组级文本/缓冲激活与我们的逐事实证据图是不同取舍，不应粗暴宣布有无 provenance。

## 验证与限制

- 本地端口保护案例使用当前构建真实纯模块，无付费模型；其他本地工程证据来自既有 39 组离线 suites。
- 外部只读固定 SHA 源码与文档，不执行/安装项目、不运行其测试、不调用真实模型；表中静态风险明确没有执行复现。
- GitHub REST 达到共享 60/h 配额，raw 有连接重置/超时。主要结论基于完整取得的相关源码；未完整取得的 pi worker-attempt timeout 与 Mastra 检索执行分支不作确定结论。
- 本地候选包 SHA-256：`b4049e767b9ddf07c8899862e04aa1be39c91cfc57ac92bb7b52b388d277828c`；本报告只新增文档，没有修改运行源码或已有测试期望。

