# dsh-blackhole

[English](README.md) | **简体中文**

[`k0valik/pi-blackhole`](https://github.com/k0valik/pi-blackhole) 的 **DeepSeek Harness(DSH)移植版** — 移植了 pi-blackhole 的 brief 编译器(VCC 会话压缩编译器),并封装进一个双管线压缩引擎。

是官方 `@deepseek-ai/dsh-compaction-basic` 后端的即插即用替代品,在唯一的 `summarize()` 钩子内部做路由:

- **OpenAI(或任何配置了 Responses endpoint 的 provider)** — 官方远程路径:通过 Responses API 的 `compaction_trigger` 把摘要委托给**模型服务器**(与 Codex 远程压缩同一协议),每次会话持久化不透明的替换历史;
- **远程失败**(无 endpoint、缺 key、超时、协议错误)— 默认由**确定性 VCC 风格本地编译器**编译该区域(零模型调用,`(seq N)` 指针近似无损地指回持久会话日志),也可通过 `fallbackMode: "llm"` 使用原生一次性 LLM 摘要器;
- **其他所有 provider** — 直接走本地编译器,零网络。

远程压缩分支移植自
[`algal/pi-openai-server-compaction`](https://github.com/algal/pi-openai-server-compaction)
(MIT)。本地编译器是 **pi-blackhole `brief.ts` 编译器的移植**(VCC 会话压缩编译器,MIT;规则谱系:lllyasviel/VCC → dsh-compaction-instant)——差分测试套件将内容级等价性钉死在真实 pi-blackhole 源码上(见下文 *Equivalence*)。

## 为什么

| | pi | DSH(本插件) |
|---|---|---|
| 远程压缩 v2 | 经 algal/kky42/lll9p 扩展 | 路由引擎的 **remote 分支** |
| 零成本本地压缩 | pi-vcc / pi-blackhole(算法式) | **本地编译器分支**(`fallbackMode: "instant"`) |
| 压缩接缝 | 扩展事件钩子 | `CompactionEngine.summarize()` — 官方唯一自定义钩子 |
| 回退链 | — | instant →(可选)原生 LLM → 失败 |
| 不透明窗口持久化 | pi 会话 JSONL `compaction.details.remoteCompaction` | `$DSH_HOME/plugins/dsh-blackhole/state` 下的逐会话 JSON 状态 |

## 工作原理

1. DSH 决定压缩(压力 / 溢出 / `/compact`)并以重放的会话区域调用引擎的 `summarize()` 钩子。
2. 解析路由的 provider/model(先持久请求头,再 agent options),与配置的 `endpoints` 匹配。
3. **远程分支**(endpoint 匹配):区域转换为 Responses 输入项(text、reasoning、tool calls/results),追加 `compaction_trigger`,压缩响应从 `{baseUrl}/responses` 流式返回。助手撰写的摘要成为可读 checkpoint;不透明的 `compaction` 项加上保留的 user 消息尾部(Codex 风格 20K token 预算)按会话持久化。同一 provider/model 的后续远程压缩会重放该不透明窗口,只追加新的尾部表面。
4. **回退**:任何远程失败都会记录警告,并把区域交给本地编译器(`instant`,默认)或原生 LLM 摘要器(`llm`)。`instant-then-llm` 先试编译器,仅当编译器自身失败才用 LLM。
5. **本地编译器分支**(无 endpoint 匹配,或回退):对区域做确定性零模型遍历,**只保留原始 token**——每个工具调用变成一行 `* bash "ls" (seq 2 -> result 3)`,工具结果从不占用条目(通过指针一次 recall 即得),推理被省略,长文本以 `...(truncated from seq N)` 截断,噪声 XML 被剥离,token 上限优先丢弃最老行并给出显式 `[N entries elided: seqs a-b]` 说明。`(seq N)` 指针解析到**真实持久会话日志**(每条压平消息按 id 匹配存储事件),因此挂在本引擎旁的 recall 工具能还原精确原始内容。

引擎继承官方 `BasicCompactionEngine`,所有压力 / 保留 / 策略旋钮、token 计费定价、上下文溢出恢复都与上游完全一致。

## Recall 与文件恢复

bundle 在宿主层与 standard preset 层分别挂载独立 tools 单元，等待 `tools`
服务后通过官方 `defineTool()` 注册 `recall`；压缩引擎不再自行注册工具。
`@deepseek-ai/dsh-tools` 是由 DSH 提供的必需 peer 依赖；`/blackhole-recall`
人工命令仍使用可选的 `dsh-commands` 服务。它们读取 DSH 的无损
内存事件日志和原始工具调用参数，因此本地或远程压缩后仍能工作，不依赖
pi 的 JSONL 会话文件。

典型的工具参数：

```json
{
  "query": "SecretNeedle",
  "mode": "hybrid",
  "scope": "lineage",
  "page": 1,
  "limit": 5
}
```

交互式命令写法相同：

```text
/blackhole-recall SecretNeedle mode:hybrid scope:lineage page:1 limit:5
```

支持的召回形式：

| 形式 | 结果 |
|---|---|
| 文本（`parser`）或显式正则（`/parser/i`、`/hook\|inject/`） | 排序后的会话搜索；hybrid 模式还会搜索有界的 Write/Edit 内容 |
| `#N` | 精确展开持久事件 `N`；在 50 KB 响应上限内完整恢复正文和工具结果，文件正文仍以路径引用 |
| `#N:path` 或 `#N:file` | 预览一个文件操作；条目只有一个文件时可自动选择 |
| `#N:path:full` | 返回完整操作内容，单次显示上限 50 KB |
| `#N:path:offset` / `#N:path:offset:limit` | 从 0 开始的行分页（`limit` 默认 30） |
| `mode:file` | 只搜索包含文件内容操作的条目 |
| `mode:touched` | 列出含正文的 Write/Edit 类操作路径及其持久序号（默认每页 5 个路径） |
| `scope:all` | 包含活动 lineage 之外的事件（默认只查活动 lineage） |
| `expand: [N, ...]` | 即使查询不匹配，也强制把最多 50 个指定条目加入结果页 |

Write/Edit 提取支持 `content`、`edits`、`oldText`、`newText` 以及常见路径
字段。普通排序结果会把正文块裁到约 300 字符、工具结果裁到约 200 字符、调用
参数裁到 300 字符。查询默认走关键词搜索，仅 `/pattern/flags` 启用正则；
模型名和路径中的标点不会自动启用正则。已有裸正则需补上分隔符，例如
`hook|inject` 改为 `/hook|inject/`。正文命中落在开头预览之外时，会附上最多
三段有界、逐字的命中上下文；它们只是片段，需用 `#N` 或 `expand: [N]`
确认完整消息。文件正文的命中提示单独列出，完整 Write/Edit 正文仍需文件下钻。
Write/Edit 的会话参数仅保留字符串路径及标量元数据；标准正文键和未知的
字符串、对象载荷统一隐藏，包括两类键混用的情况。可识别的文件正文单独索引。
`#N` 恢复完整正文与工具结果,调用参数恢复 2,000 字符 ——
preview 那个 300 字符上限曾把 1,004 行命令里的 222 行截断,而下钻到地址本来
就是为了看清它。文件正文只通过 `#N:path` 获取。索引阶段每个文件操作最多取
10 KB;包括精确展开和 offset 分页在内的每次 recall 响应均限制为 50 KB。搜索/
文件列表的 `limit` 最多 100 项,显式展开最多 50 项。危险、过长或容易产生回溯
阻塞的正则会降级为普通 token 搜索。路径有歧义时会列出候选路径,不会静默猜选。
精确的 12 位小写十六进制查询保留给 OM ID,并返回明确的联动提示。

这与 pi-blackhole 的会话/文件 recall 已较为接近，但还不是完整 OM 实现：
OM observation/reflection ledger、OM ID 查找，以及从 OM 记录自动反向召回
仍列为 TODO。VCC 风格摘要与 recall 当前通过 DSH 持久序号关联，而不是通过
OM memory ID 关联。`scope:all` 始终只作用于当前 DSH session，不会加载兄弟
fork/session 的日志。Stock DSH session 当前不提供可选的 `lineageSeqs`
投影，因此只有宿主提供该投影时，`lineage` 与 `all` 才会产生区别。

## 安装

需要 DSH `0.1.0-rc.6`(web 或 headless profile)。

```bash
# 安装到服务你会话的 profile
dsh plugin --profile web add dsh-blackhole
# 或从本地 tarball:
npm pack dsh-blackhole && dsh plugin --profile web add ./dsh-blackhole-0.2.0.tgz
```

Bundle 补丁:

- 禁用官方 `compaction-basic` 行(web-app bundle 已禁用 — 幂等),
- 重新启用 `command-compact`(`/compact` 命令,web-app bundle 禁用了它;与后端无关),
- 在本引擎自己的行下插入。

最终只挂载一个 `compaction` 服务;双管线在引擎内部。

## 配置

在 profile 的设置中(或 `~/.dsh/settings.yaml` 的插件 key 下):

```yaml
dsh-blackhole:
  # 继承的 BasicCompactionEngine 旋钮(全部可选,默认值与
  # @deepseek-ai/dsh-compaction-basic 相同):
  thresholdRatio: 0.75
  retainRatio: 0.25
  auto: true

  # Responses 辅助旋钮:
  endpoints:
    # 直连 OpenAI Responses
    - provider: openai
      baseUrl: https://api.openai.com/v1
      apiKeyEnv: OPENAI_API_KEY
    # 任何转发 Responses API 的 OpenAI 兼容网关
    - provider: '*'
      baseUrl: https://my-gateway.example.com/v1
      apiKeyEnv: MY_GATEWAY_KEY
    # 官方 Codex 后端(需要 beta-feature 头)
    - provider: openai-codex
      baseUrl: https://chatgpt.com/backend-api
      apiKeyEnv: CODEX_TOKEN
      headers:
        OpenAI-Beta: responses=experimental
        x-codex-beta-features: remote_compaction_v2
  timeoutMs: 120000      # 2 分钟后中止远程尝试
  fallbackMode: instant  # instant | instant-then-llm | llm
  format: blackhole      # blackhole | ledger | index(见「检查点格式」)
  retainedMessageTokenBudget: 20000
  persistRemoteHistory: true
  stateDir: ~/.dsh/plugins/dsh-blackhole/state

  # 本地编译器旋钮(全部可选):
  compileMaxTokens: 8192     # 下限;在大区域按 checkpointScale 放大
  checkpointScale: 0.1       # 上限 = max(compileMaxTokens, 影子区域 x scale)
  checkpointCap: 65536       # 硬顶

  # ledger 格式旋钮(全部可选;默认值已按本插件分词器标定,约 cl100k x 1.094):
  ledgerBudget: 656          # 事实段(P/F/C),分区 F35 / P45 / C20
  ledgerTimelineBudget: 438  # 写入时间线(W 行)
  ledgerAtomChars: 150       # 单条原子字符上限
  textTokens: 512            # 每条 assistant text/reasoning block
  userTextTokens: 1024       # 每条 user text block
  toolCallTokens: 128        # 每条工具单行
  includeReasoning: false
  stripNoiseXml: true
  noisePatterns: []          # 空 = 内置 VCC 模式
  toolArgTools: []           # 空 = 内置白名单
  hideTools: []              # 例如 [TodoWrite, ToolSearch]
```

Endpoint 匹配:`provider` 匹配最近一次请求运行的 DSH provider 路由(精确,或 `*` 任意);`model` 匹配精确 id 或 `*` glob。鉴权使用 `apiKeyEnv`(环境变量名)或 `apiKey`(内联 — 切勿提交真实 key)。

`fallbackMode` 语义(仅适用于远程失败):

| 模式 | 远程成功 | 远程失败 |
|---|---|---|
| `instant`(默认) | 服务器摘要 | 本地编译器(零模型调用) |
| `instant-then-llm` | 服务器摘要 | 本地编译器;仅当编译器本身失败才用 LLM |
| `llm` | 服务器摘要 | 原生一次性 LLM 摘要器 |

遗留的 `fallbackToLlm` 布尔值仍映射:`false` 强制 `instant`;`true` 与默认行为一致。**无匹配 endpoint** 的目标总是走本地编译器(或 `llm` 模式下的原生 LLM)。

## 运行时切换:`/blackhole-mode`

bundle patch 在 preset 的 compaction 组内挂了三个独立插件单元(形状对齐官方的
`dsh-command-compact` / `dsh-tool-todo`):

- `dsh-blackhole/commands` — `inject = ['commands', 'compaction']` — 注册
  `/blackhole-mode` 与 `/blackhole-recall`;
- `dsh-blackhole/tools` — `inject = ['tools']` — 经官方 `defineTool()` 注册 `recall` 工具;
- `dsh-blackhole/http` — `inject = ['webServer', 'compaction']` — 给设置页挂五个 JSON 路由(见下)。

```
/blackhole-mode                 # 状态:回退链、远端闸门、检查点格式、端点
/blackhole-mode instant         # 切回退链(instant | instant-then-llm | llm)
/blackhole-mode remote off      # 关远端闸门,所有目标走本地链
/blackhole-mode format ledger   # 切检查点格式(见下)
/blackhole-mode reset           # 清掉所有运行时覆盖,回到配置默认
```

切换是**粘性**的:写进插件状态目录的 `runtime-mode.json`,每次 DSH 启动重新叠加在
配置默认之上(`reset` 或删文件即回默认)。插件从不改写宿主 profile 的 YAML。

### 检查点格式:`blackhole`、`ledger` 与 `index`

**格式**是第二条正交轴:它决定检查点**留下什么**,与「从哪来」无关。两种格式共用同一
引擎,而 ledger 和 index 分支完全不调模型，直接短路远端闸门与回退链。

| | `blackhole`(默认) | `ledger` | `index` |
|---|---|---|---|
| 正文 | VCC 风格条目:散文 + `(seq N)` 回读指针 | 逐字原子 `P` 路径 / `F` 失败行 / `C` 命令 / `U` 用户要求(原话),外加 `W seq tool path` 写入时间线 | 每条工具结果一行 `#seq tool@call arg`,外加 `F` 诊断段与 `U` 用户要求段 |
| 散文 | 保留(压缩) | **没有** | **没有** |
| 路径保真 | 32.4% | 95.8%(1200t)/ 91.3%(600t) | 不留路径 —— 由行的参数与 `F` 行承载 |
| 失败行保真 | 12.6% | 100% | 100% |
| 结果可寻址 | 全部,但只藏在散文里 | **15/152**(`W` 行指向调用,不是结果) | **152/152** |
| 压缩比 | ~2–5× | ~23–60× | ~62× |
| 能否回答「为什么否掉 X」 | 能 | **不能** —— 用 `recall` 工具 | **不能**,但被省略的结果都有地址 |

> **上面两个保真数字只对 1–3k token 的区域成立**(就是标定时用的探针集)。放大一个数量级
> 就不成立:在 5 个真实的 97k–175k token 区域上,默认 `ledgerBudget 656` 只留住 **44.8%
> 路径 / 42.1% 失败行**,要到 `ledgerBudget 1968` 才是 95.9% / 65.8%。完整体测数据见
> `artifacts/dsh-real-session-test.md`。
>
> 这组数字比此前的 49.0% / 53.4% 更低,不是退步,是**分母变诚实了**:旧版抽取器把
> `TypeError:` / `ReferenceError:` 一类带类型前缀的报错全部漏掉(正则的 `^` 只锚住了第一个
> 分支),还静默丢弃超过 200 字符的失败行 —— 真实区域里 58 条失败只数出 58,修好后是 **76
> 条**。报错变多会挤占共享的 `F/P/C` 预算,所以路径那一列也跟着降。

三处刻意的设计:

1. **预算分区**(`F 35% / P 45% / C 20%`,余量回填),不按优先级顺序填。顺序填会饿死
   失败行 —— 同一 600 token 预算下实测 81.8% vs 100%,因为路径永远抢占。
2. **台账会累积**:第二次压缩会把被取代的检查点解析回原子再合并去重,第一次记录的
   路径保留原始来源地址；旧检查点按状态解析，不再当作新证据重新抽取。
3. **用户要求逐字引用**(`U` 段):台账本身没有散文,所以实测「约束保留率」是 **0%** ——
   路径活下来了,「只允许调用 free 模型」没有。这一段引用用户原话(改写成摘要就等于丢掉
   禁令)。有效约束、偏好和撤销记录完整保留来源 seq 与类型；只有可选目标沿用最近 3 条、
   每条 160 字符的限制。规则位于 `F/P/C` 预算之外，但仍受检查点总上限约束；装不下必须
   保留的规则时明确失败，不静默截断。以下为本轮状态修复前的历史实测
   (2 个真实窗口,`deepseek-v4.1-flash-coding`,9 次调用):约束保留率
   **0/4 → 3/4**,时序状态准确率 **0/5 → 2/5**。
   ⚠️ 它保住的是「**答得出**约束」,不是「**会遵守**约束」:同一批里记录已含
   `U 用中文回答我`,模型面对英文提问仍然用英文作散文回答(散文探针 CJK 0%)。

#### `index` 格式:买地址,不买转述

`ledger` 证明了扔掉散文很便宜,也顺带暴露了它的天花板:台账只能指向产生结果的**调用**,
指不到结果本身 —— 真实会话里 152 条结果只有 15 条可寻址。`index` 把预算全花在这一个缺失
的属性上:

```
## 结果索引（`#seq` 可用 recall 取回原文）
R: src/
#92 bash@91 tsc --noEmit !
#93 read@92 R:hybrid.ts
#omitted: 12 行结果未入索引（seqs 120-131），可用 #seq 直接回查

## 诊断（逐字，`!` 为含硬失败的调用）
F #92 src/hybrid.ts(95,19): error TS2304: Cannot find name 'Foo'.
F #250 Command exited with code 127

## 用户要求（逐字）
U (seq 1) [constraint] 只允许调用 free 模型
```

- 每条工具结果一行,行首就是 `recall` 能解析的 seq(`#92`)。解析不出的结果**直接省略,
  绝不写成 `#-1`** —— 宿主会拒绝的地址比没有地址更糟。
- 行是 `#<结果> <工具>@<调用> <参数>`。`@call` 那一半才让检查点自足:`recall #92` 取回的是
  **输出**,而当初跑的是什么命令只写在 `#91` 那条助手消息里。少了它,模型能把每条结果都
  读回来,却还是不知道是哪条命令产生的 —— 回查扫描里 1,456 个地址有 225 个处于这个状态。
- `R: <前缀>` 声明共享根目录，只有显式 `R:文件` 引用才展开它。文件工具可以缩写路径，
  shell 命令和其他标签保持原样；不同根下的相对路径、含空格的 Windows 路径均可往返。
  解析器仍能读取旧版 `R <前缀>` 检查点。
- **池子按内容定**(`autoIndexOptions`)。固定的 2048/768/256 是在 152 结果的会话上标定的,
  换大的就不成立:314 结果的 TypeScript 会话会省略 91 行、54 条失败行只留 21 条 —— 这个
  格式唯一的承诺破了。预算只是**天花板不是分配**:区域本来就装得下时,更大的池子渲染出的
  正文**逐字节不变**,所以按内容定池在别处零成本,而装不下的区域会丢行。现在 6 个实测区域
  全部 0 省略。检查点总上限仍然生效，超出时可以省略可选记录并留下召回提示。
- 省略是**可见**的(`#omitted:`),不会静默:模型的下一个问题永远是「缺了多少」,而一个
  seq 区间即使读不到内容也能据以行动。
- `F` 行逐字保留,且每条都带产生它的结果 seq,所以「诊断没有地址」不可能发生。`isError`
  但不匹配正则的结果仍然贡献**首行** —— 真实会话 18 个失败调用里有 5 个是
  `Could not find the exact text in <path>`,它的全部诊断就是那一行。
- `U` 段保存来源 seq、类型和原话。有效约束、偏好及撤销记录不受条数或字符裁剪；
  可选目标默认随区域扩到最多 32 条，显式 `requirementCount` 可覆盖，0 表示不保留目标。
  `indexBudget`、`diagnosticsBudget`、`requirementBudget` 是自动池的下限，
  `requirementChars` 只裁剪可选目标；引擎总上限由 `compileMaxTokens`、`checkpointScale`
  和 `checkpointCap` 共同约束。装不下有效规则时返回明确的预算错误。
- 与台账一样会累积:第二次压缩会解析被取代的检查点并把行合并回来。

在 285 节点真实会话上实测(完整矩阵:`tests/eval-formats.mjs`,页面:
`artifacts/zero-llm-matrix.html`):**3,907 token**,比 `instant` 小 3.5 倍、比 `pi-brief`
小 3.6 倍,同时 152/152 结果可寻址、18/18 失败调用有诊断、14/14 硬失败行、6/6 用户要求逐字
保留。

#### 换个会话还成立吗

上面那个数字来自本项目自己的会话,而 `index` 正是照着这种形状设计的,所以它自己证明不了
什么。换成 5 段**独立**会话、横跨 4 类场景 —— TypeScript 类型崩、Rust 编译崩、
`cargo test` 测试排查、多文件重构、pip 安装失败 —— 结果是 `index` 在 **5/5** 段里都是唯一
同时满足「全可寻址 + 全诊断 + 全硬失败行」的格式(`tests/eval-sessions.mjs`,页面:
`artifacts/zero-llm-sessions.html`):

| 实现 | token(5 区域 / 1,304 结果) | 可寻址 | 用户轮 | 有诊断 | 硬失败行 |
|---|---|---|---|---|---|
| `dcp`(默认 10/200) | 4,337 | n/a | 23/37 | 20/73 | 7/134 |
| `dcp`(iso cap) | 4,337 | n/a | 23/37 | 20/73 | 7/134 |
| `ledger`(默认 656/438) | 5,144 | 0/1,304 | 6/37 | 46/73 | 43/134 |
| `dcp`(wide 60/2000) | 10,545 | n/a | **37/37** | 35/73 | 17/134 |
| `index`(固定池) | 13,470 | 677/1,304 | 17/37 | 60/73 | 76/134 |
| **`index`(按内容定池)** | **26,050** | **1,304/1,304** | 35/37 | **73/73** | **134/134** |
| `ledger`(iso cap) | 64,855 | 0/1,304 | 6/37 | 51/73 | 134/134 |
| `pi-brief`(上游) | 82,548 | 70/1,304 | **37/37** | 34/73 | 9/134 |
| `instant`(hybrid 默认) | 92,973 | 1,304/1,304 | 35/37 | 32/73 | 9/134 |
| `structured`(无 brief) | 95,603 | 1,196/1,304 | 36/37 | 10/73 | 3/134 |

这张表有三处必须读明白:

- **`n/a` 不是 `0`**。`dcp` 根本不产出 `#seq` 地址,它的地址空间是空的;`ledger` 有地址空间
  但填错了东西(`W` 行指向调用,所以 1,304 条结果里 0 条可达)。把两者都印成 `0/0` 和
  `0/1,304`,等于让两个不同的事实长成同一个数字。
- `ledger` 比 `index` 便宜 5 倍,却一条结果都指不到;固定池的 `index` 看着便宜 2 倍,代价是
  丢 627 个地址和 58 条失败行。**没有覆盖率的便宜不是更便宜的格式,是另一个更小的检查点。**
- **`index` 在用户轮这一列不是最好的,表里就照实写着。** 它做的是引用不是复制:装得下
  160 字符上限的消息整条保留,否则取目标句加规则句与数字编号项。整条消息照搬的格式
  (`dcp` wide、`pi-brief`)能留住每个开头;`index` 是 35/37,差的这两条都不是丢掉的约束:
  一条是用户消息尾部被粘上了 `⚠ Skill descriptions…` 注入通知(请求本身逐字保留,只是 40
  字符的标记窗口跨过了拼接点),另一条是同一条 `view-source:` URL 粘贴了两次。
  会造成严重损失的那种情况现在不会发生了 —— `这些都修复了吗？1. build_dsp_chain …
  2. 卷积注册表用 is_quiescent() 剪枝。` 两项都在,而 `别在整手机了好吗？直接电脑上操作`
  也不会再只剩问句。

#### 地址真能取回东西吗

能解析不等于取回的是对的东西,所以上面这些区域写出的**每一个**地址 —— **1,456 个,没有
抽样** —— 都重新过了一遍真实 `recallSession`(`tests/recall-verify.mjs`,页面:
`artifacts/zero-llm-recall.html`):

| 检查项 | 结果 |
|---|---|
| 可解析 | 1,456 / 1,456 |
| 是同一个消息对象,不是长得像的 | 1,456 / 1,456 |
| 结果自己的前 200 字符在回读里 | 1,456 / 1,456 |
| 它的 `F` 行逐字可恢复 | 288 / 288 |
| `@call` 地址可解析 | 1,456 / 1,456 |
| `@call` 与结果的 `toolCallId` 闭环 | 1,456 / 1,456 |
| 从 `@call` 读得回命令本身 | 1,456 / 1,456 |
| `#0`、`#999999`、`maxSeq+5` 被拒 | 6 个区域全部拒绝 |

为达到这个结果,回读侧修了两次,而且两次都是**产品缺陷**而不是测试问题:展开渲染按块顺序
吃一个字节预算,长 thinking 块耗尽后 `* bash <command>` 行根本不出现(225 个地址读回不含
调用);`#N` 下钻又复用了 preview 的 300 字符参数上限,截断了 1,004 行命令里的 222 行。
现在每一行都对着它自己写的调用 seq 校验,而三条负对照保证「1,456 全部解析」不是在夸一个
永不拒绝的解析器。

它做不到的事:从不解释**为什么**某个方案被否掉。所有零 LLM 格式都做不到(决策一致性
清一色 0/4),这是唯一还留给 LLM 路径的一根轴。

切换粒度:全局,或单会话:

```
/blackhole-mode format                  # 报告当前格式
/blackhole-mode format ledger           # 全局,下一次压缩生效
/blackhole-mode format index            # 地址 + 诊断,没有散文
/blackhole-mode format ledger session   # 只改本会话(需要 session id,即在一轮对话里)
/blackhole-mode format default          # 清全局覆盖
/blackhole-mode format default session  # 清本会话覆盖
```

### 设置页

bundle 还带浏览器半侧(`lib/client.js`),同时占两个席位:设置面板里的
「上下文压缩」一节,以及插件管理页的该 bundle 配置行。页面显示实时格式、回退链、
远端闸门,可切全局值,也可撤销会话级覆盖 —— **设置会话级覆盖只能在命令里做**:设置页
没有会话上下文,叫不出 session id。

两条文案决定是承重的,因为都曾经翻车:

- **页面不显示开关值。**压缩方式的选项写的是 `VCC 编译摘要` / `逐字原子台账`
  (算法产出什么),回退链写的是 `仅本地 / 本地优先 / 仅模型`(你的上下文会怎样)。
  一个标着 `blackhole | ledger` 的控件,是没人能选的控件。
- **每个控件配一行「这是什么」,不写论证。**不放实测数字、不写「为什么要有它」——
  那些属于这份 README。屏幕上的段落每翻一次开关就要重读一遍。

最后一张卡片是**引擎渲染的演示**,不是页面手写的:页面拉 `GET /blackhole-mode/preview`,
宿主用两个真渲染器(`compileInstantRegion` + `compileBlackholeSummary`,以及
`renderLedger`)跑同一段 14 条消息的排障记录,带上实时配置,返回两份检查点和各自的
实测 token 数。页面并排画出来并标出压缩比 —— 差异是看到的,不是描述的。这条路由只读、
纯函数,缺失时页面只降级成一行灰字。

页面调的是 `dsh-blackhole/http` 单元挂在宿主 webServer 上的五个路由:

| 路由 | 请求体 | 作用 |
|---|---|---|
| `GET /blackhole-mode/state` | — | 页面渲染、命令打印用的是同一份快照 |
| `GET /blackhole-mode/preview` | — | 内置样例的两份检查点,由实时引擎渲染 |
| `POST /blackhole-mode/format` | `{ format, session? }` | `format: null` 清覆盖 |
| `POST /blackhole-mode/chain` | `{ fallbackMode }` | `null` 回配置默认 |
| `POST /blackhole-mode/remote` | `{ enabled }` | 远端 Responses 闸门 |

DSH 没有给插件状态用的 client→host RPC,所以走的是 `dsh-market` 整个 UI 用的同一条
`webServer.register()` 通道。两半读同一个 `modeController`,页面与命令不会各说一套。

## 行为说明

- **图片**:DSH 把图片字节存在 attachment store 中,远程压缩调用无法解析;图片块以显式 "image content omitted" 文本访问代替静默丢弃。本地编译器将其渲染为 `[image] (seq N)` 标签。
- **Checkpoint 框架**:引擎返回纯文本;继承的后端用标准 `<compacted-summary>` checkpoint 框架包裹。
- **带 agent presets 的部署**:presets 挂载自己的压缩域。如果 preset 也压缩,要么在某一侧禁用 `auto`,要么删掉 preset 的压缩行 — 两个引擎不得压缩同一会话。
- **普通轮的 opaque 重放仍归 adapter 所有**:DSH 不可变的 `llm/stream` 请求没有消息重写钩子。因此本包提供可选的 `responsesCompactionReplay` 服务。Responses adapter 应在构建 HTTP payload **之前**调用 `prepareInput({ sessionId, provider, model, trailingMessages, endpoint })`;它返回 `[自有 opaque 替换历史, ...trailingMessages]`(含正在发送的请求的最后一个未完成 user/tool 轮),若没有自有 artifact 则返回所提供 DSH 消息的可移植转换。`replayHistory(...)` 仍可用于压缩侧变体,它刻意只保留已完成的尾部轮。外来 provider/model 状态、遗留 artifact、endpoint 不匹配与回退压缩都会被拒绝或移除,而不是重放。Responses 压缩路径在下一次压缩时自动使用已完成轮契约。

### Adapter 接线契约(`responsesCompactionReplay`)

接缝是 adapter 内序列化普通 Responses 请求时的一次方法调用。`tests/protocol-smoke.mjs` 把整个矩阵钉为可执行断言;adapter 需要实现的形状如下:

```ts
// 在 Responses adapter 内部:
const replay = ctx.get('responsesCompactionReplay') as
  import('dsh-blackhole').ResponsesCompactionReplay | undefined

// 在为 NON-compaction 轮构建 HTTP payload 之前立即调用:
const input = replay === undefined
  ? dshMessagesToResponseItems(trailing)
  : await replay.prepareInput({
      sessionId,            // agent/session id(opaque 窗口以它为 key)
      provider,             // 持久路由:例如 'openai'
      model,                // 持久模型:例如 'gpt-5'
      trailingMessages: trailing, // 本轮要发送的 DSH Messages
      endpoint,             // 可选;已知时传入 base URL
    })
// builder.send({ model, input, stream: true, store: false, ... })
```

契约语义(全部由 `RemoteCompactionStateStore` 强制):

- **自有 artifact**(同一 provider/model/endpoint,带版本 `details`):返回 `[opaque 替换项, ...`trailingMessages` 的输入项]`,保留最后一个未完成 user/tool 轮(`includePending`),以免丢失正在发送的请求。
- **无状态 / 外来路由 / 遗留 artifact / endpoint 不匹配**:返回普通 DSH→Responses 转换(故障关闭 — 绝不返回陈旧 opaque 窗口)。`replayHistory()` 在恰好这些情况下返回 `undefined`。
- **压缩轮**:不要以压缩意图调用 `prepareInput()` — `RoutingCompactionEngine` 在摘要时已在内部重放已完成轮窗口。该服务只服务于普通对话轮。
- **回退压缩**会使存储窗口失效(`state.remove`),因此后续同路由轮从 DSH 消息开始,不会跳过新的本地 checkpoint。
- **纯文本区域**的压缩率低于工具密集区域(工具结果在编译视图中零 token);编译器无法缩小的区域会故障关闭地拒绝,与上游 instant 引擎的 shrink 保证完全一致。

## 开发

```bash
pnpm install
pnpm run typecheck   # tsc --noEmit(针对 rc.6 包)
pnpm run build       # esbuild → lib/index.js
node tests/smoke-load.mjs      # loader 组合挂载引擎
node tests/protocol-smoke.mjs  # 转换/SSE/回环(本地 fake endpoint)
node tests/hybrid-smoke.mjs    # 编译器单元 + 路由(remote/instant/llm/compat)
node tests/recall.mjs          # 会话/文件 recall + 可选命令/工具接缝
node tests/equivalence/build-algal.mjs && node tests/equivalence/differential.mjs
                               # 与真实上游 bundle 的协议等价
node tests/equivalence/build-blackhole.mjs && node tests/equivalence/differential-brief.mjs
                               # 与真实 pi-blackhole brief 编译器的内容级差分
                               # (BRIEF-DIFF.md: 11/12 向量对齐)
node tests/instant-blackhole-align.mjs
                               # 钉齐 brief 规则的回归套件
node tests/equivalence/differential-real-session.mjs
                               # 在真实 pi 会话记录上的内容差分
                               # (直播转录,非合成向量)
node tests/equivalence/entity-fidelity.mjs
                               # 实体级保留审计(路径/符号/错误)
DSH_EVAL_KEY=... DSH_EVAL_BASE=... node tests/equivalence/eval-fidelity-llm.mjs
                               # LLM A/B:完整 vs brief 上下文的回答准确性
                               # (见 FIDELITY.md;key/base/model/session 走环境变量)
```

## 与上游移植的等价性

`tests/equivalence/` 在固定 commit 快照上游源码(`algal/SOURCE.json`),并 stub pi 依赖后打包(只替换计算辅助函数;协议代码原样运行)。随后差分测试向两个实现喂相同向量:请求体、替换历史(保留、20K 截断、图片豁免、空消息过滤)、SSE 解析(成功 + 每条错误路径)、消息转换(pi↔DSH 语义投影)、身份头,以及一次完整的本地 endpoint 回环。**15/15 向量通过。**

剩余差异属于平台适配,而非协议漂移:

- **资格检测**:上游从 pi-ai 注册表自动检测直连 OpenAI / Codex 模型(host 必须是 `api.openai.com`);本移植匹配声明的 `endpoints`(provider + model glob),因此也能指向你自己的网关。上游的 host 门禁恰会拒绝本插件面向的部署。
- **Checkpoint 文本来源**:上游并行运行本地摘要并把远程 artifact 存进 `details.remoteCompaction`(pi 有该槽位);DSH 的 `summarize()` 只返回一个文本,因此本移植把服务器侧摘要文本作为 checkpoint,并按 `fallbackMode` 回退。至多一次 LLM 调用 — 默认零次。
- **图片**:pi 携带图片字节(→ `input_image`);DSH 只有 attachment id,因此图片访问变成显式占位文本。
- **暴露的旋钮**:`retainedMessageTokenBudget`(上游固定 20K)、`timeoutMs`、`sendIdentityHeaders`、`installationId` 是额外选项;默认值精确复现上游行为。

## 许可

MIT。部分衍生自
[algal/pi-openai-server-compaction](https://github.com/algal/pi-openai-server-compaction)
(MIT)与
[`dsh-compaction-instant`](https://github.com/KitDoesIt/dsh-compaction-instant)
的编译器规则(MIT,VCC 会话压缩编译器移植)— 见 LICENSE。
