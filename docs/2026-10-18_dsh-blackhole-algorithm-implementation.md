# dsh-blackhole 算法实施文档

> 状态：设计与实施合同。本文记录当前源码审计结果、可执行的修补方案、完全零 LLM 重构方案和可选的 LLM 增强方案。本文创建时没有修改 `src/`，因此文中的“完成”只表示验收条件，不表示功能已经实现。

## 目标、范围和决策

本项目的主体必须在关闭网络和关闭 LLM 的情况下工作。LLM 只能作为可插拔的增强器，不能成为事实来源，也不能成为恢复原始事件的唯一通道。所有摘要、状态、指针和召回结果都必须由 DSH 持久会话事件或可校验的结构化索引导出。

当前包是 `dsh-blackhole@0.4.1`，入口由 `RoutingCompactionEngine.summarize()` 提供。当前树的基线提交为 `f93aa88d304dbd31f93360a43a504b8fd373f890`；工作树有大量预先存在的修改，实施时不得 `git reset`、`git clean`、覆盖无关文件或把生成物误加入本任务。

### 是否值得重构

值得，但不应直接丢弃现有编译器。现有 `instant.ts` 已经有可复用的确定性清洗、工具调用压缩、真实 `seq` 指针、双窗口文本裁剪和媒体标签；`ledger.ts` 已经能保留路径、失败、命令和用户要求；`recall.ts` 已经提供精确序号展开和文件操作恢复。问题集中在数据边界和选择顺序：旧 checkpoint 被当作普通 transcript 再编译，结构化摘要又被第二次裁剪，台账按最老顺序装入，工具结果没有强制可导航路径，召回索引每次重建。这些问题会随补丁数量增加而互相放大。

因此实施顺序固定为：

1. 先做方案 A，修复现有路径上的数据丢失和预算错误，并建立回归夹具。
2. 方案 A 的硬门槛通过后，再按方案 B 把“不可变事件、状态折叠、分层段、上下文组装”拆成独立模块。方案 B 是长期主线，不是给方案 A 继续叠补丁。
3. 方案 C 的 LLM 观察器和反思器只能在方案 B 的零 LLM 路径稳定后接入，并且默认关闭。

## 术语和不变量

| 术语 | 定义 | 必须满足的条件 |
|---|---|---|
| source log | DSH 的 append-only 会话事件及其 durable `seq` | 不改写、不删除；事件可按 `seq` 精确读取 |
| checkpoint | 发回 DSH 的压缩文本 | 可独立解析；预算内；省略处有 `seq` 或段指针 |
| state fold | 按序把 source log 折叠为当前任务状态 | 相同输入和顺序得到相同字节结果 |
| segment | 一段连续或分层的历史视图 | 有 `startSeq`、`endSeq`、源序号集合和 token 成本 |
| pointer | `(seq N)`、`seqs A-B`、`segment S` 等回读地址 | 每个地址都能解析到真实事件或真实段 |
| recall | 从 source log 或 sidecar 展开原文 | 精确 `#N` 不依赖全文搜索；搜索结果可继续展开 |
| fresh tail | 最近一段未压缩或少压缩的消息 | 除非单条消息超过总预算，否则最新用户消息和最新决定都保留 |
| active context | 发送给模型的当前 checkpoint | 不是 source log；是可重建的 materialized view |

所有实现都必须保留以下不变量：

* `seq` 只能来自 DSH durable 事件，不能用数组下标伪造。
* 任何省略、截断、合并或重复消除都必须留下可验证的来源范围。
* 用户约束、当前目标、最新 blocker、最新验证结果和最新写入属于状态字段，不能只作为普通摘要句子。
* 工具调用与工具结果不能出现“调用行被删、结果也没有独立指针”的 blind result。
* 预算选择只能执行一次。渲染器不能先生成超预算 Markdown，再对 Markdown 做无语义的尾部截断。
* 关闭远程路径和 LLM 路径时，网络调用次数必须为零。

## 当前实现和证据

当前的主要流程是：`instant.ts` 把消息投影成带 `seq` 的条目，隐藏 reasoning、压缩工具调用、对长文本保留 head/tail，再按条目类型淘汰；`blackhole-summary.ts` 在其外面生成固定段落并合并旧摘要；`ledger.ts` 用 F/P/C/U/W 原子记录事实；`hybrid.ts` 在远程 Responses、instant、本地 ledger 和可选原生 LLM 之间路由；`recall.ts` 读取会话并重新构造全文索引。

### Evidence → Finding → Path

| Evidence（复现命令或数据） | Finding（现象） | Path（代码/数据边界） |
|---|---|---|
| `node tests/blackhole-summary.mjs` 的多轮变体：把第一次 checkpoint 同时放进 `messages` 和 `previousSummary` | 第二轮出现多个 `[Files And Changes]`、`[User Preferences]`，新一轮内容可能消失 | `src/blackhole-summary.ts`：`compileBlackholeSummary()`、`previousCheckpointSummary()` |
| instant cap `8192`，输出约 `8178` tokens，再进入 structured summary | 外层再次裁剪，可能丢失底层刚保住的最新 marker | `src/instant.ts` 的 `compileInstantRegion()` 与 `src/blackhole-summary.ts` 的二次渲染 |
| 40 次写入夹具，默认 timeline 预算 | 保留 `seq 1–29`，最新写入不在 checkpoint，虽 header 声称是最后一条 | `src/ledger.ts`：`collectTimeline()`、`renderLedger()` |
| 中文长约束，禁止事项位于末句；英文 `\\b` 规则参与抽取 | 任务描述或禁止事项被裁掉，`User Preferences` 主要依赖英文正则 | `src/ledger.ts`：`collectRequirements()`；`src/blackhole-summary.ts` 的用户偏好提取 |
| `node tests/eval-quality.mjs` 的 `long-session-cap` finding | 部分 tool-result 没有结果指针，也没有存活的调用行，无法导航 | `src/instant.ts` 工具调用/结果合并与淘汰分支 |
| 对同一 `RecallSession` 连续执行 `recallSession()` | 每次读取、渲染、分词并重新计算 document frequency | `src/recall.ts`：`indexRecallSession()`、`rankRecallEntries()`、`recallSession()` |
| `node tests/eval-quality.mjs` 当前基线 | `coding-session`、`long-session-cap`、`real-session` 可通过，但只断言压缩比例、部分实体和指针范围 | `tests/eval-quality.mjs`；它目前不覆盖上述多轮、最新写入和 sidecar 场景 |

当前已通过的基线命令如下；实施任何改动后都必须重新运行：

```powershell
Set-Location -LiteralPath 'D:\AI\云服务器\dsh-compaction-responses'
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node tests/blackhole-summary.mjs
node tests/ledger-requirements.mjs
node tests/eval-quality.mjs
```

预期四条命令的 exit code 都是 `0`。`eval-quality` 当前已观测到的基线为：`coding-session` shadow `3823`、checkpoint `798`；`long-session-cap` shadow `13114`、checkpoint `1181`；`real-session` shadow `246870`、checkpoint `11302`。这些数字只用于回归基线，不能替代任务完成率或独立质量评测。

## 方案 A：在现有实现上修补优化

方案 A 的原则是保留现有公共入口和输出格式，在内部建立单一选择层。每个步骤都可以单独提交、单独回滚；完成一个步骤后必须运行本节对应的测试。

### A1. 把旧 checkpoint 解析成 AST，禁止递归拼接 Markdown

修改 `src/blackhole-summary.ts`，新增内部类型和纯函数：

```ts
type SummarySectionName =
  | 'session-goal'
  | 'files-and-changes'
  | 'commits'
  | 'outstanding-context'
  | 'user-preferences'

type SummaryAst = {
  version: 1
  sections: Map<SummarySectionName, SummaryItem[]>
  pointers: Pointer[]
  footer?: RecallFooter
}

type SummaryItem = {
  id: string
  text: string
  sourceSeqs: number[]
  priority: number
  cost: number
}

type Pointer = { kind: 'seq' | 'span'; start: number; end?: number }
type RecallFooter = { text: string; cost: number }
```

实现 `parseSummaryAst(text: string): SummaryAst` 时只接受已知 section 标题。未知段落进入 `outstanding-context`，而不是再次当作新的普通消息。实现 `mergeSummaryAst(previous, fresh)` 时按 item id 或来源序号去重，后来的状态更新覆盖同一状态键，历史证据追加为新 item。实现 `renderSummaryAst(ast, budget): string` 时直接从候选 item 选择并渲染；不能调用 `slice()` 截断已经渲染出的 Markdown。

`compileBlackholeSummary()` 保持公共签名兼容，但内部流程改为：

```ts
const previous = input.previousSummary === undefined
  ? emptySummaryAst()
  : parseSummaryAst(input.previousSummary)
const freshMessages = input.messages.filter(message => !isCheckpointMessage(message))
const freshAst = deriveSummaryAst(freshMessages, input.seqs)
const merged = mergeSummaryAst(previous, freshAst)
return renderSummaryAst(merged, input.maxTokens)
```

调用方只能选择一种输入方式：

* 如果 `messages` 已含 checkpoint，则先用 `previousCheckpointSummary()` 取出它并从 transcript 中移除，再传给 `previousSummary`。
* 如果调用方已经传了 `previousSummary`，则 `messages` 中的 checkpoint 必须被过滤。
* 两者同时出现时不得把 checkpoint 当作普通 user message 再编译。

验收：五轮连续压缩后只出现一份每个 section；新目标、最新文件、最新失败和最新约束都能找到；相同输入重复运行字节相同。新增 `tests/blackhole-multiround.mjs`，至少用 5 轮输入，每轮都包含一个新 marker，并断言所有 marker 和最新 section 存在。

### A2. 用一次候选选择替代两层预算

新增 `src/budget.ts`，或把等价类型放在 `src/instant.ts` 并由 summary 复用。不要让两个模块各自估算一次后再互相裁剪。

```ts
type BudgetCandidate = {
  id: string
  kind: 'state' | 'constraint' | 'history' | 'timeline' | 'footer' | 'pointer'
  text: string
  cost: number
  priority: number
  mandatory: boolean
  dependsOn: string[]
  sourceSeqs: number[]
  coverage: string[]
}

type BudgetPlan = {
  limit: number
  selected: BudgetCandidate[]
  omitted: BudgetCandidate[]
  used: number
}
```

`selectBudget(candidates, limit)` 的固定顺序：

1. 先加入所有 `mandatory` 候选；发现成本超过上限时按 `kind` 报错，不能静默删掉约束。
2. 对剩余候选按 `gain / cost` 降序选取；相同分数按 `priority`、最新 `sourceSeq`、`id` 字典序打破平局。
3. 每次加入候选都递归加入 `dependsOn`；依赖无法放入时放弃该候选并记录原因。
4. 把未选候选按连续 `seq` 合并成 `omitted` span，生成 `segment` 或 `seqs A-B` 指针。
5. 最后把 footer 当作有成本的候选；footer 超预算时保留最短的精确 recall 语句，而不是截断状态正文。

`compileInstantRegion()` 只负责生成候选条目和每条成本，不再对最终结构化摘要做第二次淘汰。`compileBlackholeSummary()` 将 section header、状态、历史条目和 footer 一起交给同一个 selector。若保留旧 API，旧的 `maxTokens` 必须在入口处转换成统一 `BudgetPlan.limit`。

验收：对上限 `8192` 的夹具，最终输出成本始终 `<= 8192`；输出中最新 marker、最新状态和 footer 不会因为外层渲染被删除；重复运行结果的文本和省略 span 完全一致。新增 `tests/budget-single-pass.mjs`，对同一输入分别走 instant、structured 和 hybrid 三种入口，检查三者都调用同一个选择器。

### A3. 修复 W timeline：从最新向旧记录装入

修改 `src/ledger.ts` 的 `collectTimeline()` / `renderLedger()`。当前实现的风险是从最老记录开始填充，导致 40 次写入时最新写入丢失。新算法必须先反向遍历，再按序号升序输出：

```ts
function selectTimelineNewestFirst(
  entries: readonly LedgerTimelineEntry[],
  budget: number,
): LedgerTimelineEntry[] {
  const selected: LedgerTimelineEntry[] = []
  let used = 0
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]
    const cost = estimateLedgerEntry(entry)
    if (selected.length === 0 && cost > budget) {
      selected.push(shortenToBudget(entry, budget))
      break
    }
    if (used + cost > budget) break
    selected.push(entry)
    used += cost
  }
  return selected.sort((a, b) => a.seq - b.seq)
}
```

必须保留硬位给最后一条 `W`，除非该条本身大于整个 ledger 预算。输出增加 `W omitted: seqs A-B`，且 header 的“最后写入”只能读取选中集合的最大序号，不能读取输入集合的最大序号。

验收夹具：输入 40 条 `W`，断言最大保留 seq 是 40；预算再减半时仍保留 seq 40；单条超预算时断言有可见截断和原始 seq；输出按 seq 升序，不能出现反向时间线。运行：

```powershell
node tests/ledger-requirements.mjs
node tests/ledger-timeline-newest.mjs
```

两条命令都必须 exit `0`。`tests/ledger-timeline-newest.mjs` 是本方案新增文件。

### A4. 把用户要求从普通文本升级为有状态约束

新增 `src/requirements.ts`，不要继续把中文约束交给英文 `\\b` 正则。建议类型：

```ts
type RequirementStatus = 'active' | 'superseded' | 'revoked'
type RequirementKind = 'goal' | 'constraint' | 'preference' | 'revocation'

type Requirement = {
  id: string
  kind: RequirementKind
  text: string
  sourceSeq: number
  status: RequirementStatus
  supersededBy?: number
  evidence: number[]
}
```

实现步骤：

1. 先按中文标点、换行、英文句号和连续空白切句；保留原文，不做同义改写。
2. 用显式词典识别 `不要`、`禁止`、`不得`、`只能`、`必须`、`先别`、`保持`、`用中文`、`不改` 等规则词。英文规则词另建列表；不要依赖 `\\b` 覆盖中文。
3. `撤销`、`改为`、`现在可以`、`不再要求`、`允许` 等句式生成 revocation，并按来源序号关闭匹配的旧约束。
4. 同一个用户消息可以生成多个 Requirement；每条保留原句、来源 seq、状态和匹配依据。
5. 渲染时先输出所有 active constraint，再输出 preference 和 goal。superseded/revoked 只在审计模式输出，不占默认预算。

最低硬门槛是“最新 active 用户约束保留率 100%”。如果 active 约束总成本超过预算，压缩必须返回可识别的 `CONSTRAINT_BUDGET_EXCEEDED`，让上层降低历史内容，而不是删除约束。

### A5. 强制 tool-result 可导航

在 `src/instant.ts` 生成工具调用行时建立 `resultSeqByCallId` 和 `callSeqByResultSeq` 两张表。每个 tool-result 至少满足以下一个条件：

* 存活的调用行包含 `-> result M`；
* 单独输出 `* result M ...` 条目；
* 落入可展开的 `segment S`，且 segment 的来源范围包含结果 seq。

当淘汰调用行时，把其结果指针转移到同一批次的 note；当合并重复调用时，保留最后一次成功结果和所有错误结果的指针。不得使用“原始日志仍存在”作为可导航证明，因为模型没有隐式的全文索引。

在 `tests/eval-quality.mjs` 中把当前只打印的 blind-result finding 改为断言失败。新增夹具覆盖：调用和结果相隔 100 条消息、调用行被淘汰、重复调用一次成功一次失败、结果本身超过工具错误上限。验收要求所有 tool-result 都有真实 seq 路径，`refs` 指向的事件角色必须是 tool 或合法的旧版 tool-result 消息。

### A6. 让 recall 使用增量索引

修改 `src/recall.ts`，增加按 session identity、branch lineage 和 latest seq 缓存的索引：

```ts
type RecallIndexKey = {
  sessionId: string
  lineageId?: string
  latestSeq: number
}

type RecallIndex = {
  key: RecallIndexKey
  entriesBySeq: Map<number, RecallEntry>
  termsBySeq: Map<number, string[]>
  documentFrequency: Map<string, number>
  filePathToSeqs: Map<string, number[]>
  toolCallIdToResultSeq: Map<string, number>
}
```

`#N` 查询先查 `entriesBySeq`，不触发全文索引。新事件追加时只 tokenize 新 seq 并更新 document frequency；session fork 复用父索引的只读前缀，分支新增 seq 使用 copy-on-write。索引 key 不含“当前查询文本”，避免每次查询产生新缓存。

新增 `tests/recall-incremental.mjs`：同一 session 执行 100 次搜索，断言渲染旧 seq 次数为 1；追加 3 个 seq 后只渲染这 3 个；`#N` 查询在没有全文索引时仍能成功；损坏缓存会被丢弃并从 source log 重建。

### A7. 方案 A 的回归顺序

每个小步完成后依次运行 typecheck、原有测试和对应新测试。所有小步完成后运行完整矩阵：

```powershell
Set-Location -LiteralPath 'D:\AI\云服务器\dsh-compaction-responses'
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node tests/blackhole-summary.mjs
node tests/ledger-requirements.mjs
node tests/eval-quality.mjs
node tests/blackhole-multiround.mjs
node tests/budget-single-pass.mjs
node tests/ledger-timeline-newest.mjs
node tests/tool-result-reachability.mjs
node tests/recall-incremental.mjs
```

预期全部 exit `0`。任何一个新测试失败时，不能以“压缩比例变好”作为通过理由；先修复状态、指针或预算不变量。

## 方案 B：完全零 LLM 的重构算法

方案 B 把当前的“消息先变 Markdown，再从 Markdown 推断状态”改成“事件永不修改，状态和历史视图都是可重建索引”。它借鉴 LCM 的 immutable store、active context 和 summary DAG，但不复制其数据库或宿主依赖；所有语义状态由确定性规则产生。

### B1. 模块边界

新模块建议如下；每个模块只能依赖它左侧的层：

```text
src/source-store.ts        DSH 事件投影、seq/id 映射、只读读取
src/state-fold.ts          目标、约束、文件、验证、决策、阻塞状态
src/segment-dag.ts         叶段、折叠段、来源范围、父子关系
src/context-assembler.ts   强制项、fresh tail、证据选择、预算计划
src/checkpoint-format.ts   AST 编解码、版本和回读指针
src/recall-index.ts        seq、路径、工具、全文增量索引
src/sidecar-store.ts       原子落盘、校验、重建、fork 隔离
```

`src/hybrid.ts` 只负责路由；`src/instant.ts` 可以作为 `source-store` 到 `segment-dag` 的兼容适配器保留一段时间，但新引擎不再依赖其最终 Markdown。

### B2. 核心数据结构

```ts
type SourceRef = {
  seq: number
  kind: 'user' | 'assistant' | 'tool' | 'system'
  id?: string
}

type Constraint = {
  id: string
  text: string
  source: SourceRef
  status: 'active' | 'superseded' | 'revoked'
  supersededBy?: SourceRef
}

type FileState = {
  path: string
  reads: SourceRef[]
  writes: SourceRef[]
  latestWrite?: SourceRef
  verification?: {
    command: string
    exitCode: number
    source: SourceRef
    validUntilSeq: number
  }
}

type Decision = {
  id: string
  statement: string
  reason?: string
  evidence: SourceRef[]
  status: 'active' | 'rejected' | 'superseded'
}

type TaskState = {
  version: 1
  goal?: { text: string; source: SourceRef }
  constraints: Constraint[]
  files: Map<string, FileState>
  decisions: Decision[]
  blockers: { text: string; source: SourceRef; resolvedBy?: SourceRef }[]
  latestVerification?: { command: string; exitCode: number; source: SourceRef }
  foldedThroughSeq: number
}

type HistorySegment = {
  id: string
  level: number
  startSeq: number
  endSeq: number
  text: string
  sourceSeqs: number[]
  parentIds: string[]
  tokenCost: number
  tags: string[]
}
```

所有 Map 在序列化前按 key 排序；`sourceSeqs` 去重并升序；`id` 用 `sha256(version + level + startSeq + endSeq + sourceSeqs + text)` 的前 16 个十六进制字符生成。这样不同进程和重启得到相同 id。哈希是完整性标识，不是安全认证。

### B3. source-store：只读且可重建

`source-store.ts` 接收 DSH 已投影的 `{ seq, id, role, content, source }`，构建：

* `bySeq: Map<number, SourceEvent>`；
* `seqByMessageId: Map<string, number>`；
* `toolCallToResult: Map<string, number>`；
* `branchLineage` 和 `coverageEndSeq`。

它不写自定义 DSH event。宿主是否接受外部 `session/event` 必须先通过独立小夹具验证；在未确认 `ignorable: true` 可重放前，状态只写 sidecar。source-store 对乱序、重复 seq 和缺失 seq 直接返回结构化错误；不能用“最后一条输入”覆盖冲突事件。

### B4. state-fold：确定性状态折叠

每类事件有明确规则，按 seq 升序执行：

* user text：切句并更新 goal、constraint、preference；后续 revocation 只关闭匹配约束。
* assistant text：提取明确的完成、决定、阻塞和验证句；没有规则命中时只进入历史 segment，不伪造状态。
* tool call：登记工具名、参数中的路径、call id 和调用 seq。
* tool result：登记 exit code、错误类型、结果 seq；失败优先级高于普通日志。
* Write/Edit：更新 `FileState.latestWrite`，同时保留所有写入来源。
* 测试或构建输出：只有出现命令、退出码和来源 seq 才更新 `latestVerification`；验证只对 `validUntilSeq` 范围有效。

伪代码：

```ts
function foldEvent(state: TaskState, event: SourceEvent): TaskState {
  const next = cloneState(state)
  if (event.role === 'user') applyUserSentences(next, event)
  if (event.role === 'assistant') applyAssistantFacts(next, event)
  if (event.role === 'tool') applyToolResult(next, event)
  applyFileOperation(next, event)
  applyVerification(next, event)
  next.foldedThroughSeq = Math.max(next.foldedThroughSeq, event.seq)
  return normalizeState(next)
}

function foldRange(events: readonly SourceEvent[], previous?: TaskState): TaskState {
  let state = previous ?? emptyTaskState()
  for (const event of events.toSorted((a, b) => a.seq - b.seq)) {
    state = foldEvent(state, event)
  }
  return state
}
```

`normalizeState()` 必须排序数组、去重来源、清理已撤销约束的重复项，并确保相同输入得到相同 JSON。任何无法确定的自然语言句子进入历史，不进入 state。

### B5. segment DAG：保留层次和证据

将连续事件按固定大小（例如 32 个 source seq 或 2,048 个估算 token，先达到者切段）形成 level-0 leaf segment。leaf 只做确定性投影：角色、工具名、路径、错误首行、原文窗口和指针，不改写事实。

当同一层连续 4 段后，生成 level+1 段。父段只包含：

* 由 state-fold 产生的状态增量；
* 每个父段的 id、seq 范围和标签；
* 必须保留的错误、写入和验证指针；
* 可检索的原词项集合。

父段可以省略正文，但绝不能省略 `parentIds` 和 `sourceSeqs`。任何 segment 都可以通过 DAG 递归展开到 leaf，再通过 source-store 取原文。段合并使用固定分组和固定排序，避免基于当前 prompt 的随机分段。

### B6. context-assembler：一次选择，带依赖闭包

输入为 `TaskState`、fresh tail、segment DAG、当前 prompt 词项和 token 上限。输出为版本化 checkpoint AST。选择顺序：

1. 强制加入 active constraints、当前 goal、最新未解决 blocker、最新 verification、最新文件写入摘要。
2. 强制加入 fresh tail；若 fresh tail 单条超预算，只对该条使用 head/tail 双窗口并保留其 seq。
3. 为每个历史 segment 计算固定点数：

   `gain = 5*queryOverlap + 4*error + 3*file + 3*decision + 2*freshness + 2*coverage - 1*alreadyCovered`

   所有项均为整数；`freshness` 按 seq 距离分桶，不使用浮点数。

4. 按 `gain / max(1, tokenCost)`、priority、最新 seq、id 依次选择；选中父段时把需要的指针依赖加入计划，选中 leaf 时不重复加入其已覆盖的父段。
5. 对被省略的连续范围生成 `segment` 指针；对无法归入 segment 的单条生成 `seq` 指针。
6. 最后加入 recall footer 和版本信息。若预算不足，依次减少普通历史、旧媒体、旧工具文本；不得减少第 1 步的强制项。

伪代码：

```ts
function assemble(input: AssembleInput): CheckpointAst {
  const candidates = buildCandidates(input)
  const selected = new Map<string, Candidate>()
  let used = 0

  for (const item of mandatoryCandidates(candidates)) {
    if (used + item.cost > input.limit) throw new ConstraintBudgetError(item.id)
    selected.set(item.id, item)
    used += item.cost
  }

  for (const item of rankedOptionalCandidates(candidates, input.query)) {
    const closure = dependencyClosure(item, candidates)
    const cost = sumNewCost(closure, selected)
    if (used + cost <= input.limit) {
      for (const dependency of closure) selected.set(dependency.id, dependency)
      used += cost
    }
  }
  return renderCheckpointAst(addOmissionPointers(input, selected), input.limit)
}
```

渲染格式固定为：版本行、状态段、约束段、验证段、fresh tail、历史段、省略索引、recall footer。每一行都可独立解析；不要再从最终文本反推状态。

### B7. sidecar、重启和 fork

sidecar key 必须至少包含 `sessionId`、`branchId`、`coverageEndSeq`、算法版本和 source-log fingerprint。文件内容包括 state、segment DAG、recall index 元数据和 SHA-256。

写入顺序：

1. 从 DSH session 读取并校验新的 seq 连续性。
2. 在内存中增量 fold 和建段。
3. 写入同目录临时文件，flush 后计算 SHA-256。
4. 使用原子 rename 替换 sidecar；Windows 下目标文件已存在时采用唯一临时名和重试。
5. 读取时先验证哈希、版本、session identity 和 `coverageEndSeq`；任一不符就删除内存缓存并从 source log 重建。

fork 默认继承父 branch 的只读 segment 前缀，但新分支独立维护 `TaskState`、最新约束和 coverage。不能把父分支的“active constraint”直接当作子分支仍然生效；需要从 fork seq 重新 fold，或保存 `forkBaseSeq` 并在其后应用增量。

### B8. 迁移旧 checkpoint

迁移只允许一次且可审计：

1. 读取旧 checkpoint，解析已知 section；无法解析的文本保存为 `legacy` segment，来源标记为 `checkpoint`，不伪装成原始 seq。
2. 若旧 checkpoint 中有 `(seq N)`，校验 N 是否存在；不存在则保留原文本但标记 `unresolved-pointer`。
3. 用当前 source log 从 `coverageEndSeq` 之后重新 fold，生成新的 state 和 segment。
4. 新 checkpoint 同时保留 `[legacy migration]` 计数和迁移时间，便于发现状态变化。
5. 迁移完成后只使用新 AST；不能每轮再次把 legacy 文本作为 transcript 输入。

验收是迁移后 5 轮压缩不重复 section，新事件不会被旧 checkpoint 覆盖，所有可解析指针仍指向真实 seq。

## 方案 C：可选 LLM 增强

方案 C 不是主路径。配置必须有明确的 `llmEnabled: false` 默认值；无 key、超时、schema 错误、输出不收缩或 source seq 不存在时，静默回退到方案 B 的确定性结果。不得发送合成、health-check、minimal 或 probe 请求；若没有未经改写的真实生产工作负载，不能声称已验证 LLM 质量。

### C1. LLM Observer

Observer 只处理新增完成片段，不重新读取全会话。输入是结构化 state、最近新增 leaf segment 和允许的来源 seq。输出必须通过 JSON Schema：

```ts
type ObserverOutput = {
  sourceSeqs: number[]
  goalUpdates: { text: string; sourceSeq: number }[]
  constraints: { text: string; sourceSeq: number; action: 'add' | 'revoke' }[]
  decisions: { text: string; sourceSeq: number; evidenceSeqs: number[] }[]
  blockers: { text: string; sourceSeq: number; resolved: boolean }[]
  verification: { command: string; exitCode: number; sourceSeq: number }[]
}
```

校验顺序：JSON 解析、schema、所有 seq 存在、所有 sourceSeqs 属于输入范围、字符串长度上限、命令和 exitCode 类型。校验失败整批丢弃；不得部分应用。应用时只能生成候选 observation，确定性 state-fold 事实优先，LLM 不能覆盖真实 exit code、文件路径和 durable seq。

### C2. LLM Reflector

Reflector 只合并已有 observation，不读完整 source log。每条 reflection 带 `observationIds`、创建时间、算法版本和状态。更新采用追加新记录并把旧记录标为 `superseded`，不原地改写。Reflector 输出不直接进入 checkpoint，必须经同一个 `context-assembler` 竞争预算。

### C3. LLM 摘要和三层回退

只有确定性 state + selected evidence 仍不足以满足上下文协议时，才允许调用摘要模型。输入不能包含未经选择的完整历史。回退链固定为：

```text
normal structured observer/summary
  -> 超时、schema 错误、无效 seq、未收缩
aggressive structured observer/summary
  -> 仍失败
deterministic zero-LLM state + segment pointers
```

每次调用记录 provider、model、请求 hash、响应 hash、耗时、输入 source seq 范围和回退原因，但不要记录密钥。测试时通过注入的 `fetch` 计数；LLM 关闭时计数必须为零。

## 实施任务清单

### 阶段 0：基线冻结

* 保留当前工作树，记录 `git status --short --branch`、Node 版本、包版本和四条基线命令的 exit code。
* 把真实 session fixture 的路径、文件 SHA-256 和可用性写入测试输出；缺少真实 session 时报告 `SKIP`，不能伪造数据。
* 新增 `tests/fixtures/` 下的合成夹具，覆盖多轮、写入、中文约束、fork、工具结果分离和过预算单条。

### 阶段 1：方案 A

| 顺序 | 文件 | 新增/修改 | 完成判定 |
|---:|---|---|---|
| 1 | `src/blackhole-summary.ts`、`src/checkpoint-ast.ts` | AST 解析、合并、一次渲染 | 五轮无重复 section，新内容不丢 |
| 2 | `src/budget.ts`、`src/instant.ts` | 统一候选和预算选择 | 最终成本不超过 limit，选择可重复 |
| 3 | `src/ledger.ts` | 最新 W 优先和 omitted span | 最新写入保留率 100% |
| 4 | `src/requirements.ts`、`src/ledger.ts` | active/revoked 约束 | 最新 active 约束保留率 100% |
| 5 | `src/instant.ts`、`tests/eval-quality.mjs` | tool-result reachability | blind result 为 0 |
| 6 | `src/recall.ts` | 增量索引和 seq 快路径 | 旧 seq 不重复渲染，损坏缓存可重建 |

阶段 1 不改变远程 Responses 协议，也不把 LLM 分支改为默认；任何公共导出变化都要同步 `lib/` 生成物并运行 `node build.mjs`，但不要覆盖与本任务无关的已有 dirty 文件。

### 阶段 2：方案 B

按 `source-store` → `state-fold` → `segment-dag` → `checkpoint-format` → `context-assembler` → `sidecar-store` → `recall-index` 的顺序实现。每一层先用纯 TypeScript 单元夹具验证，再接入 `RoutingCompactionEngine.summarize()`。接入时保留 feature flag：

```ts
type AlgorithmMode = 'legacy-instant' | 'patched-instant' | 'zero-llm-dag'
```

默认仍是已通过方案 A 的路径；只有全部 B 阶段门槛通过后，才把 `zero-llm-dag` 设为新默认。失败时按 session 记录算法模式和回退原因，便于重放。

### 阶段 3：方案 C

先实现 schema、fake provider、失败回退和零网络测试，再接真实 provider。真实 provider 评估只能使用用户授权的正常工作负载；不发送额外探针，不把公开论文分数写成本项目分数。LLM 路径永远可以被配置完全关闭。

## 测试矩阵和硬验收门槛

| 类别 | 最小夹具 | 断言 |
|---|---|---|
| 单轮 | 用户、助手、工具调用/结果、错误、图片 | 角色和来源 seq 正确，结果可回读 |
| 多轮 | 5 轮旧 checkpoint + 新消息 | section 不重复，最新 marker、目标、决策存在 |
| 预算 | 8192、2000、极小预算 | 单次选择，强制项不被删除，省略有 span |
| 用户约束 | 中文规则、英文规则、撤销 | active 100%，撤销后不再作为 active |
| 时间线 | 40+ 次 W | 最大保留 seq 是最新写入，输出仍升序 |
| 工具 | 重复调用、远距离结果、错误结果 | blind result 为 0，所有 pointer 真实 |
| recall | `#N`、路径搜索、正则、分页 | 精确 seq 不建全文索引，搜索可展开 |
| fork | 父分支和子分支不同约束 | 父状态只读继承，子状态独立 fold |
| 重启 | sidecar 损坏、版本不符、coverage 落后 | 自动重建，不丢 source event |
| Unicode | 中文、emoji、中文路径、代理对 | 不拆 surrogate，不改原文来源 |
| fallback | 远程失败、LLM 超时、schema 错误 | 进入确定性路径，输出仍在预算内 |
| 零网络 | 注入 fetch 计数器 | LLM/远程关闭时调用次数为 0 |

合并前必须满足：

* `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` exit `0`。
* 所有现有测试和新增测试 exit `0`。
* 相同输入、算法版本和预算产生字节相同 checkpoint。
* 所有 emitted `seq`、`segment`、`result` 指针都能在对应 source/sidecar 找到。
* 最新 active 用户约束和最新写入保留率为 `100%`。
* tool-result blind count 为 `0`。
* 五轮压缩后最新状态、新决策和最新 blocker 仍存在。
* LLM 关闭时网络调用为 `0`；远程失败不改变确定性结果。
* sidecar 损坏、覆盖落后和 fork 都能重建或隔离。
* fallback 输出严格不超过传入预算；不能用“模型上下文可能更大”解释超预算。

## 失败处理、日志和可观测性

每次压缩输出结构化诊断对象，至少包含：算法版本、输入 seq 范围、source fingerprint、selected/omitted token 数、强制项 id、pointer 校验结果、fallback 层级、sidecar coverage 和耗时。日志正文默认只记录 hash、seq 和长度；原始用户内容继续留在 DSH source log。

错误分为四类：

* `SOURCE_GAP`：seq 缺失或冲突；停止增量更新并从 source log 重建。
* `CONSTRAINT_BUDGET_EXCEEDED`：强制约束自身超预算；返回短错误和约束 seq，要求上层增大预算或缩短单条原文。
* `POINTER_INVALID`：候选指针不在 source/segment；拒绝该 checkpoint，走 deterministic fallback。
* `SIDECAR_CORRUPT`：哈希、版本或 coverage 不符；保留坏文件为带时间戳的诊断副本，然后重建临时 sidecar。

不要在失败时静默删除 source event，不要自动把失败转成 LLM 调用；LLM 是显式配置项。所有重建都要打印重建起点、终点、原因和结果 hash。

## 公开参考和取舍

* [LCM: Lossless Context Management](https://papers.voltropy.com/LCM)：采用 immutable store、active context、summary DAG、fresh tail 和分层回读。这里只借鉴数据模型，不声称本项目已经等价或无损完成。
* [lossless-claw](https://github.com/Martian-Engineering/lossless-claw)：MIT 实现，可参考 source pointer 和分层历史组织；不能整包移植其数据库和宿主耦合。
* [The Complexity Trap](https://arxiv.org/html/2508.21433v3)：观察遮蔽在 SWE 场景可接近 LLM 摘要，支持先做零 LLM masking；该论文结果不能直接代替本地任务评测。
* [Factory context compression evaluation](https://factory.com/news/evaluating-compression)：说明 artifact tracking 应独立评测，不能只看摘要 token 数。
* [Mastra Observational Memory](https://mastra.ai/docs/memory/observational-memory)：提供 Observer/Reflector 增量思路；在本项目中只能作为可选 LLM 层。
* [ACE](https://arxiv.org/abs/2510.04618)：结构化增量更新可减少 context collapse；不能替代 source log、确定性 state-fold 和回读指针。

## 已知限制和不得宣称的内容

* 当前文档不是实现完成证明；只有代码和测试通过后，才能把某个阶段标为完成。
* “原文可通过 recall 找回”不等于“模型一定会正确恢复原意”；两者必须分别评测。
* 公共论文、Factory 分数和第三方实现行为不能写成本项目的本地质量结果。
* 没有完整独立数据集、固定夹具、退出码、指针审计和网络计数时，不得宣称无损、等价、生产就绪或 LCM/OM 等价。
* 远程 Responses 路径和可选 LLM 路径仍受 provider、凭据、协议和许可约束；零 LLM 主路径必须能独立运行。
* DSH 是否允许自定义 `session/event` 仍需运行时验证。验证完成前，状态索引只放 sidecar；不能凭猜测向 session 写未知事件。

最后一次验证仍使用仓库当前实际文件和命令，不以本文件的旧数字取代现场结果。
